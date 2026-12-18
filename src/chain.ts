import type { ChainBlock, DataMode } from './types';

/**
 * ChainFeed keeps the newest blocks of the chain flowing.
 *
 * Primary path: read-only JSON-RPC against public Ethereum endpoints, with
 * automatic failover and a per-request timeout. Fallback path: if every
 * endpoint is unreachable (offline, CORS, rate limited) it synthesises a
 * plausible chain on a timer and keeps retrying the RPC in the background.
 */

const ENDPOINTS = ['https://ethereum-rpc.publicnode.com', 'https://cloudflare-eth.com'];
const BLOCK_COUNT = 12;
const RPC_TIMEOUT_MS = 5000;
const LIVE_INTERVAL_MS = 12_000;
const LIVE_JITTER_MS = 3000;
const SIM_INTERVAL_MS = 5000;
const SIM_JITTER_MS = 1500;
const GAS_LIMIT = 30_000_000;

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code: number; message: string };
}

interface RawBlock {
  number?: string;
  hash?: string;
  parentHash?: string;
  timestamp?: string;
  gasUsed?: string;
  gasLimit?: string;
  transactions?: string[] | null;
}

export type ChainUpdateHandler = (
  blocks: ChainBlock[],
  mode: DataMode,
  endpoint: string | null,
) => void;

async function rpc<T>(endpoint: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as JsonRpcResponse<T>;
    if (payload.error) {
      throw new Error(payload.error.message || 'RPC error');
    }
    if (payload.result === undefined) {
      throw new Error('RPC returned no result');
    }
    return payload.result;
  } finally {
    window.clearTimeout(timeout);
  }
}

function parseHex(value: string | undefined): number {
  if (!value) return Number.NaN;
  return Number.parseInt(value, 16);
}

function toChainBlock(raw: RawBlock): ChainBlock | null {
  if (!raw.hash || !raw.parentHash) return null;
  const number = parseHex(raw.number);
  const timestamp = parseHex(raw.timestamp);
  const gasUsed = parseHex(raw.gasUsed);
  const gasLimit = parseHex(raw.gasLimit);
  if (!Number.isFinite(number) || !Number.isFinite(timestamp)) return null;
  return {
    kind: 'live',
    number,
    hash: raw.hash,
    parentHash: raw.parentHash,
    timestamp,
    txCount: Array.isArray(raw.transactions) ? raw.transactions.length : 0,
    gasUsed: Number.isFinite(gasUsed) ? gasUsed : 0,
    gasLimit: Number.isFinite(gasLimit) ? gasLimit : GAS_LIMIT,
  };
}

function randomHash(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let out = '0x';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function makeSimulatedBlock(
  number: number,
  parentHash: string,
  hash: string,
  timestamp: number,
): ChainBlock {
  const txCount = 48 + Math.floor(Math.random() * 190);
  const utilisation = 0.52 + Math.random() * 0.44;
  return {
    kind: 'simulated',
    number,
    hash,
    parentHash,
    timestamp,
    txCount,
    gasUsed: Math.round(GAS_LIMIT * utilisation),
    gasLimit: GAS_LIMIT,
  };
}

export class ChainFeed {
  private readonly onUpdate: ChainUpdateHandler;
  private blocks: ChainBlock[] = [];
  private endpointIndex = 0;
  private timer: number | null = null;
  private polling = false;
  private hidden = false;
  private stopped = true;

  private simNumber = 23_100_000 + Math.floor(Math.random() * 400_000);
  private simTimestamp = Math.floor(Date.now() / 1000);

  constructor(onUpdate: ChainUpdateHandler) {
    this.onUpdate = onUpdate;
  }

  /** Seed with synthetic blocks instantly so the scene is never empty, then go live. */
  start(): void {
    this.stopped = false;
    this.blocks = this.buildSimulatedSeed();
    this.onUpdate(this.blocks, 'simulated', null);
    this.schedule(250);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Pause polling while the tab is hidden and resume promptly when it returns. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) {
      if (this.timer !== null) {
        window.clearTimeout(this.timer);
        this.timer = null;
      }
    } else if (!this.stopped && this.timer === null) {
      this.schedule(250);
    }
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.tick().catch(() => {
        // Defensive: tick handles all network failures itself. Never leave a
        // rejected promise behind if a consumer callback throws.
      });
    }, delay);
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.hidden || this.polling) return;
    this.polling = true;
    let nextDelay = SIM_INTERVAL_MS + Math.random() * SIM_JITTER_MS;

    try {
      const liveBlocks = await this.pollLive();
      this.blocks = liveBlocks;
      // Keep the synthetic fallback at the live tip so a dropped connection
      // never makes the displayed block height jump backwards.
      if (liveBlocks[0]) {
        this.simNumber = Math.max(this.simNumber, liveBlocks[0].number + 1);
      }
      this.onUpdate(this.blocks, 'live', ENDPOINTS[this.endpointIndex]);
      nextDelay = LIVE_INTERVAL_MS + Math.random() * LIVE_JITTER_MS;
    } catch {
      // Every endpoint failed: fall back to a synthetic feed and keep retrying.
      this.blocks = this.advanceSimulation();
      this.onUpdate(this.blocks, 'simulated', null);
    } finally {
      this.polling = false;
      if (!this.stopped && !this.hidden) {
        this.schedule(nextDelay);
      }
    }
  }

  /** Try each endpoint in order, starting from the one that last worked. */
  private async pollLive(): Promise<ChainBlock[]> {
    for (let offset = 0; offset < ENDPOINTS.length; offset++) {
      const index = (this.endpointIndex + offset) % ENDPOINTS.length;
      const endpoint = ENDPOINTS[index];
      try {
        const blocks = await this.fetchLatestBlocks(endpoint);
        this.endpointIndex = index;
        return blocks;
      } catch {
        // Try the next endpoint.
      }
    }
    throw new Error('All Ethereum RPC endpoints are unreachable');
  }

  private async fetchLatestBlocks(endpoint: string): Promise<ChainBlock[]> {
    const latestHex = await rpc<string>(endpoint, 'eth_blockNumber', []);
    const latest = Number.parseInt(latestHex, 16);
    if (!Number.isFinite(latest) || latest <= 0) {
      throw new Error('Invalid block number');
    }

    const numbers: number[] = [];
    for (let i = 0; i < BLOCK_COUNT; i++) {
      numbers.push(latest - i);
    }

    const rawBlocks = await Promise.all(
      numbers.map((blockNumber) =>
        rpc<RawBlock | null>(endpoint, 'eth_getBlockByNumber', [
          `0x${blockNumber.toString(16)}`,
          false,
        ]),
      ),
    );

    const blocks: ChainBlock[] = [];
    for (const raw of rawBlocks) {
      if (!raw) continue;
      const block = toChainBlock(raw);
      if (block) blocks.push(block);
    }
    if (blocks.length === 0) {
      throw new Error('RPC returned no usable blocks');
    }
    blocks.sort((a, b) => b.number - a.number);
    return blocks.slice(0, BLOCK_COUNT);
  }

  /** Build a coherent 12-block synthetic history, newest first. */
  private buildSimulatedSeed(): ChainBlock[] {
    const seed: ChainBlock[] = [];
    let parentHash = randomHash();
    const now = Math.floor(Date.now() / 1000);
    const latestNumber = this.simNumber;

    for (let i = BLOCK_COUNT - 1; i >= 0; i--) {
      const hash = randomHash();
      seed.push(
        makeSimulatedBlock(latestNumber - i, parentHash, hash, now - i * 12 - Math.floor(Math.random() * 3)),
      );
      parentHash = hash;
    }
    seed.reverse();
    this.simTimestamp = now;
    return seed;
  }

  /** Advance the synthetic chain by a single block and cap the window. */
  private advanceSimulation(): ChainBlock[] {
    const current = this.blocks[0];
    if (!current || current.kind !== 'simulated') {
      return this.buildSimulatedSeed();
    }
    this.simNumber = current.number + 1;
    this.simTimestamp = Math.max(current.timestamp + 1, Math.floor(Date.now() / 1000));
    const block = makeSimulatedBlock(
      this.simNumber,
      current.hash,
      randomHash(),
      this.simTimestamp,
    );
    this.blocks = [block, ...this.blocks].slice(0, BLOCK_COUNT);
    return this.blocks;
  }
}
