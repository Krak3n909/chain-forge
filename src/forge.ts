import type { ForgedBlock, ForgeProgress } from './types';

/**
 * Forge performs genuine SHA-256 proof-of-work in the browser.
 *
 * Each block's preimage is `${previousHash}:${message}:${nonce}` (UTF-8).
 * Nonces are tried in ascending order until the digest has three leading
 * hexadecimal zeros (12 leading zero bits), then the found hash becomes the
 * previous hash for the next block, forming a real hash chain.
 *
 * Work is chunked into small batches, one batch per animation frame, so the
 * main thread stays responsive and the HUD can report a live hash rate.
 */

const DIFFICULTY_HEX_ZEROS = 3;
const BATCH_SIZE = 256;
const REPORT_INTERVAL_MS = 120;

/** Expected number of hashes for 3 leading hex zeros: 16^3 = 4096. */
export const EXPECTED_ATTEMPTS = 16 ** DIFFICULTY_HEX_ZEROS;

export interface ForgeCallbacks {
  onProgress: (progress: ForgeProgress) => void;
  onSealed: (block: ForgedBlock) => void;
  onError: (message: string) => void;
}

const HEX = '0123456789abcdef';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    out += HEX[byte >> 4] + HEX[byte & 0x0f];
  }
  return out;
}

/** Three leading hex zeros means byte 0 is 0x00 and the high nibble of byte 1 is 0. */
function meetsDifficulty(bytes: Uint8Array): boolean {
  return bytes[0] === 0 && (bytes[1] & 0xf0) === 0;
}

function nextFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

export class Forge {
  private readonly callbacks: ForgeCallbacks;
  private prevHash = '0'.repeat(64);
  private index = 0;
  private mining = false;

  constructor(callbacks: ForgeCallbacks) {
    this.callbacks = callbacks;
  }

  isBusy(): boolean {
    return this.mining;
  }

  start(rawMessage: string): void {
    if (this.mining) return;
    if (!globalThis.crypto || !globalThis.crypto.subtle) {
      this.callbacks.onError('Web Crypto is unavailable. Open the app over HTTPS or localhost.');
      return;
    }

    const message = rawMessage.trim().slice(0, 80) || 'chain forge';
    this.mining = true;

    const prevHash = this.prevHash;
    const index = this.index + 1;

    void this.mine(prevHash, index, message).catch((error: unknown) => {
      this.mining = false;
      const detail = error instanceof Error ? error.message : 'unknown error';
      this.callbacks.onError(`Forge failed: ${detail}`);
    });
  }

  private async mine(prevHash: string, index: number, message: string): Promise<void> {
    const encoder = new TextEncoder();
    const started = performance.now();
    let nonce = 0;
    let attempts = 0;
    let lastReport = started;

    for (;;) {
      const pending: Promise<ArrayBuffer>[] = [];
      for (let i = 0; i < BATCH_SIZE; i++) {
        const preimage = encoder.encode(`${prevHash}:${message}:${nonce + i}`);
        pending.push(crypto.subtle.digest('SHA-256', preimage));
      }
      const digests = await Promise.all(pending);

      for (let i = 0; i < digests.length; i++) {
        attempts++;
        const bytes = new Uint8Array(digests[i]);
        if (!meetsDifficulty(bytes)) continue;

        const hash = toHex(bytes);
        const durationMs = Math.max(0.001, performance.now() - started);
        const hashRate = attempts / (durationMs / 1000);
        const foundNonce = nonce + i;
        const block: ForgedBlock = {
          kind: 'forged',
          index,
          hash,
          prevHash,
          message,
          nonce: foundNonce,
          attempts,
          durationMs,
          timestamp: Date.now(),
          hashRate,
        };

        this.index = index;
        this.prevHash = hash;
        this.mining = false;
        this.callbacks.onSealed(block);
        return;
      }

      nonce += BATCH_SIZE;
      const now = performance.now();
      if (now - lastReport >= REPORT_INTERVAL_MS) {
        lastReport = now;
        const elapsedMs = now - started;
        this.callbacks.onProgress({
          attempts,
          nonce,
          hashRate: attempts / Math.max(0.001, elapsedMs / 1000),
          elapsedMs,
        });
      }

      // Yield to the browser so the scene, HUD and input stay responsive.
      await nextFrame();
    }
  }
}
