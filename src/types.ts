/** Shared data contracts between the feed, forge, 3D scene and HUD. */

export type DataMode = 'live' | 'simulated';

export type BlockKind = 'live' | 'simulated' | 'forged';

/** A block fetched from Ethereum (or synthesised when the RPC is unreachable). */
export interface ChainBlock {
  kind: 'live' | 'simulated';
  number: number;
  hash: string;
  parentHash: string;
  /** Unix timestamp in seconds. */
  timestamp: number;
  txCount: number;
  gasUsed: number;
  gasLimit: number;
}

/** A block genuinely mined in the browser with SHA-256 proof-of-work. */
export interface ForgedBlock {
  kind: 'forged';
  index: number;
  hash: string;
  prevHash: string;
  message: string;
  nonce: number;
  attempts: number;
  durationMs: number;
  /** Unix timestamp in milliseconds. */
  timestamp: number;
  hashRate: number;
}

/** What the 3D scene needs to know about a block. */
export interface SceneBlockItem {
  id: string;
  kind: BlockKind;
  title: string;
  caption: string;
  /** 0..1 visual energy derived from transaction count (forged: fixed). */
  energy: number;
}

/** Live mining telemetry from the forge. */
export interface ForgeProgress {
  attempts: number;
  nonce: number;
  hashRate: number;
  elapsedMs: number;
}

/** A row in the HUD detail panel. */
export interface DetailRow {
  label: string;
  value: string;
  mono?: boolean;
}

/** Full payload for the HUD detail panel. */
export interface BlockDetail {
  kicker: string;
  title: string;
  accent: 'cyan' | 'simulated' | 'amber';
  rows: DetailRow[];
}
