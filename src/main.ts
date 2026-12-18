import './style.css';
import { ChainFeed } from './chain';
import { Forge } from './forge';
import { ChainScene } from './scene';
import { Hud } from './ui';
import type { BlockDetail, ChainBlock, ForgedBlock, SceneBlockItem } from './types';

/**
 * Bootstrap: connect the RPC/simulated feed and the SHA-256 forge to the 3D
 * scene, and route hover/click/forge events into the HUD.
 */

const sceneRoot = document.getElementById('scene-root');
if (!sceneRoot) {
  throw new Error('Missing #scene-root container in index.html');
}

let chainBlocks: ChainBlock[] = [];
let forgedBlocks: ForgedBlock[] = [];
const chainIndex = new Map<string, ChainBlock>();
const forgedIndex = new Map<string, ForgedBlock>();

let scene: ChainScene | null = null;
try {
  scene = new ChainScene(sceneRoot, {
    onHover: handleHover,
    onSelect: handleSelect,
  });
} catch {
  const fatal = document.getElementById('fatal');
  if (fatal) fatal.hidden = false;
}

const hud = new Hud({
  onForge: (message) => {
    if (forge.isBusy()) return;
    hud.setMining(true);
    forge.start(message);
  },
  onDismiss: () => {
    hud.hideDetail();
    scene?.setSelected(null);
  },
});

// ------------------------------------------------------------------
// Forge
// ------------------------------------------------------------------

const forge = new Forge({
  onProgress: (progress) => hud.setForgeProgress(progress),
  onSealed: (block) => {
    forgedBlocks.unshift(block);
    if (forgedBlocks.length > 8) forgedBlocks.length = 8;
    forgedIndex.set(block.hash, block);
    syncScene();
    hud.setForgeResult(block);
    showBlockDetail(`forged:${block.hash}`);
    scene?.setSelected(`forged:${block.hash}`);
  },
  onError: (message) => hud.setForgeError(message),
});

// ------------------------------------------------------------------
// Chain feed (live RPC with simulated fallback)
// ------------------------------------------------------------------

const feed = new ChainFeed((blocks, mode, endpoint) => {
  chainBlocks = blocks;
  chainIndex.clear();
  for (const block of blocks) {
    chainIndex.set(block.hash, block);
  }
  hud.setChain(mode, endpoint, blocks[0] ?? null);
  syncScene();
});
feed.start();

document.addEventListener('visibilitychange', () => {
  const hidden = document.hidden;
  scene?.setPaused(hidden);
  feed.setHidden(hidden);
});

// Respect a tab that was backgrounded before the first frame.
if (document.hidden) {
  scene?.setPaused(true);
  feed.setHidden(true);
}

window.addEventListener('beforeunload', () => feed.stop());

// ------------------------------------------------------------------
// Wiring helpers
// ------------------------------------------------------------------

function syncScene(): void {
  if (!scene) return;
  const items: SceneBlockItem[] = [];
  for (const block of chainBlocks) {
    items.push({
      id: `chain:${block.hash}`,
      kind: block.kind,
      title: `Block #${block.number.toLocaleString('en-US')}`,
      caption: `${block.txCount} tx · ${block.kind === 'live' ? 'Ethereum' : 'simulated'}`,
      energy: Math.min(1, Math.max(0.12, block.txCount / 280)),
    });
  }
  for (const block of forgedBlocks) {
    items.push({
      id: `forged:${block.hash}`,
      kind: 'forged',
      title: `Forged block #${block.index}`,
      caption: `nonce ${block.nonce.toLocaleString('en-US')} · ${(block.durationMs / 1000).toFixed(2)}s`,
      energy: 0.72,
    });
  }
  scene.syncBlocks(items);
}

function handleHover(item: SceneBlockItem | null, clientX: number, clientY: number): void {
  if (item) {
    hud.showTooltip(item, clientX, clientY);
  } else {
    hud.hideTooltip();
  }
}

function handleSelect(id: string | null): void {
  if (!id) {
    hud.hideDetail();
    return;
  }
  showBlockDetail(id);
}

function showBlockDetail(id: string): void {
  hud.hideTooltip();
  if (id.startsWith('chain:')) {
    const block = chainIndex.get(id.slice('chain:'.length));
    if (block) {
      hud.showDetail(describeChainBlock(block));
      return;
    }
  } else if (id.startsWith('forged:')) {
    const block = forgedIndex.get(id.slice('forged:'.length));
    if (block) {
      hud.showDetail(describeForgedBlock(block));
      return;
    }
  }
  hud.hideDetail();
}

function describeChainBlock(block: ChainBlock): BlockDetail {
  const live = block.kind === 'live';
  const gasPct = block.gasLimit > 0 ? (block.gasUsed / block.gasLimit) * 100 : 0;
  return {
    kicker: live ? 'Ethereum mainnet · live' : 'Synthetic feed · simulated',
    title: `Block #${block.number.toLocaleString('en-US')}`,
    accent: live ? 'cyan' : 'simulated',
    rows: [
      { label: 'Observed at', value: new Date(block.timestamp * 1000).toLocaleString() },
      { label: 'Transactions', value: block.txCount.toLocaleString('en-US'), mono: true },
      {
        label: 'Gas used',
        value: `${(block.gasUsed / 1e6).toFixed(2)}M / ${(block.gasLimit / 1e6).toFixed(2)}M (${gasPct.toFixed(1)}%)`,
        mono: true,
      },
      { label: 'Block hash', value: block.hash, mono: true },
      { label: 'Parent hash', value: block.parentHash, mono: true },
    ],
  };
}

function describeForgedBlock(block: ForgedBlock): BlockDetail {
  return {
    kicker: 'Local SHA-256 proof-of-work',
    title: `Forged block #${block.index}`,
    accent: 'amber',
    rows: [
      { label: 'Message', value: block.message },
      { label: 'Nonce found', value: block.nonce.toLocaleString('en-US'), mono: true },
      { label: 'Hashes tried', value: block.attempts.toLocaleString('en-US'), mono: true },
      {
        label: 'Time / hash rate',
        value: `${(block.durationMs / 1000).toFixed(3)}s · ${Math.round(block.hashRate).toLocaleString('en-US')} h/s`,
        mono: true,
      },
      { label: 'SHA-256 digest (000…)', value: block.hash, mono: true },
      { label: 'Previous hash', value: block.prevHash, mono: true },
      {
        label: 'Preimage',
        value: `${block.prevHash}:${block.message}:${block.nonce}`,
        mono: true,
      },
      { label: 'Sealed at', value: new Date(block.timestamp).toLocaleString() },
    ],
  };
}
