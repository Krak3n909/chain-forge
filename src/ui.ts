import type {
  BlockDetail,
  ChainBlock,
  DataMode,
  ForgedBlock,
  ForgeProgress,
  SceneBlockItem,
} from './types';
import { EXPECTED_ATTEMPTS } from './forge';

/**
 * Hud wires the DOM overlay: status badge, stats strip, forge console,
 * tooltip and the block detail panel. All dynamic text is written with
 * textContent so chain/RPC data can never inject markup.
 */

export interface HudHandlers {
  onForge: (message: string) => void;
  onDismiss: () => void;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Chain Forge HUD is missing #${id}`);
  }
  return element as T;
}

function formatRate(rate: number): string {
  return Math.round(rate).toLocaleString('en-US');
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

export class Hud {
  private readonly handlers: HudHandlers;

  private readonly modeBadge: HTMLElement;
  private readonly modeLabel: HTMLElement;
  private readonly statBlock: HTMLElement;
  private readonly statTxs: HTMLElement;
  private readonly statGas: HTMLElement;
  private readonly gasFill: HTMLElement;
  private readonly statHashrate: HTMLElement;
  private readonly sourceNote: HTMLElement;

  private readonly forgePanel: HTMLElement;
  private readonly forgeInput: HTMLInputElement;
  private readonly forgeButton: HTMLButtonElement;
  private readonly forgeLabel: HTMLElement;
  private readonly forgeMeterFill: HTMLElement;
  private readonly forgeStatus: HTMLElement;

  private readonly detailPanel: HTMLElement;
  private readonly detailKicker: HTMLElement;
  private readonly detailTitle: HTMLElement;
  private readonly detailRows: HTMLElement;

  private readonly tooltip: HTMLElement;
  private readonly tooltipTitle: HTMLElement;
  private readonly tooltipCaption: HTMLElement;

  constructor(handlers: HudHandlers) {
    this.handlers = handlers;

    this.modeBadge = byId('mode-badge');
    this.modeLabel = byId('mode-label');
    this.statBlock = byId('stat-block');
    this.statTxs = byId('stat-txs');
    this.statGas = byId('stat-gas');
    this.gasFill = byId('gas-fill');
    this.statHashrate = byId('stat-hashrate');
    this.sourceNote = byId('source-note');

    this.forgePanel = byId('forge-panel');
    this.forgeInput = byId<HTMLInputElement>('forge-message');
    this.forgeButton = byId<HTMLButtonElement>('forge-button');
    this.forgeLabel = byId('forge-label');
    this.forgeMeterFill = byId('forge-meter-fill');
    this.forgeStatus = byId('forge-status');

    this.detailPanel = byId('detail-panel');
    this.detailKicker = byId('detail-kicker');
    this.detailTitle = byId('detail-title');
    this.detailRows = byId('detail-rows');

    this.tooltip = byId('tooltip');
    this.tooltipTitle = byId('tooltip-title');
    this.tooltipCaption = byId('tooltip-caption');

    this.forgeButton.addEventListener('click', () => {
      if (this.forgeButton.disabled) return;
      this.handlers.onForge(this.forgeInput.value);
    });

    this.forgeInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (!this.forgeButton.disabled) {
        this.handlers.onForge(this.forgeInput.value);
      }
    });

    byId('detail-close').addEventListener('click', () => this.handlers.onDismiss());

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !this.detailPanel.hidden) {
        this.handlers.onDismiss();
      }
    });
  }

  // ------------------------------------------------------------------
  // Chain status + stats
  // ------------------------------------------------------------------

  setChain(mode: DataMode, endpoint: string | null, latest: ChainBlock | null): void {
    this.modeBadge.dataset.mode = mode;
    this.modeLabel.textContent = mode === 'live' ? 'LIVE' : 'SIMULATED';

    if (!latest) {
      this.statBlock.textContent = '—';
      this.statTxs.textContent = '—';
      this.statGas.textContent = '—';
      this.gasFill.style.width = '0%';
    } else {
      const gasPct =
        latest.gasLimit > 0 ? Math.min(100, (latest.gasUsed / latest.gasLimit) * 100) : 0;
      this.statBlock.textContent = `#${latest.number.toLocaleString('en-US')}`;
      this.statTxs.textContent = latest.txCount.toLocaleString('en-US');
      this.statGas.textContent = `${gasPct.toFixed(1)}%`;
      this.gasFill.style.width = `${gasPct.toFixed(1)}%`;
    }

    this.sourceNote.dataset.mode = mode;
    if (mode === 'live' && endpoint) {
      this.sourceNote.textContent = `RPC · ${endpointHost(endpoint)} · slot ≈ 12s`;
    } else if (mode === 'live') {
      this.sourceNote.textContent = 'RPC · Ethereum mainnet · slot ≈ 12s';
    } else {
      this.sourceNote.textContent = 'RPC unreachable — synthetic feed active, retrying quietly';
    }
  }

  setHashRate(rate: number | null): void {
    this.statHashrate.textContent = rate === null ? '—' : formatRate(rate);
  }

  // ------------------------------------------------------------------
  // Forge console
  // ------------------------------------------------------------------

  setMining(mining: boolean): void {
    this.forgeButton.disabled = mining;
    this.forgeInput.disabled = mining;
    this.forgePanel.classList.toggle('is-mining', mining);
    this.forgeLabel.textContent = mining ? 'Forging…' : 'Forge block';

    if (mining) {
      this.forgeStatus.classList.remove('is-error');
      this.forgeStatus.textContent = 'Hashing previous hash + message + nonce…';
      this.forgeMeterFill.style.width = '0%';
    }
  }

  setForgeProgress(progress: ForgeProgress): void {
    // Probability that a block would already have been found by now (16^3 expected attempts).
    const solved = 1 - Math.exp(-progress.attempts / EXPECTED_ATTEMPTS);
    this.forgeMeterFill.style.width = `${Math.min(99.5, solved * 100).toFixed(1)}%`;
    this.setHashRate(progress.hashRate);
    this.forgeStatus.textContent = `Nonce ${progress.nonce.toLocaleString('en-US')} · ${formatRate(progress.hashRate)} h/s · ${(progress.elapsedMs / 1000).toFixed(1)}s elapsed`;
  }

  setForgeResult(block: ForgedBlock): void {
    this.setMining(false);
    this.forgeMeterFill.style.width = '100%';
    this.setHashRate(block.hashRate);
    this.forgeStatus.classList.remove('is-error');
    this.forgeStatus.textContent = `Block #${block.index} sealed · nonce ${block.nonce.toLocaleString('en-US')} · ${(block.durationMs / 1000).toFixed(2)}s · ${formatRate(block.hashRate)} h/s`;
  }

  setForgeError(message: string): void {
    this.setMining(false);
    this.forgeStatus.textContent = message;
    this.forgeStatus.classList.add('is-error');
  }

  // ------------------------------------------------------------------
  // Tooltip
  // ------------------------------------------------------------------

  showTooltip(item: SceneBlockItem, clientX: number, clientY: number): void {
    this.tooltip.hidden = false;
    this.tooltip.dataset.kind = item.kind;
    this.tooltipTitle.textContent = item.title;
    this.tooltipCaption.textContent = item.caption;

    const width = this.tooltip.offsetWidth;
    const height = this.tooltip.offsetHeight;
    const margin = 16;
    let left = clientX + margin;
    let top = clientY + margin;
    if (left + width > window.innerWidth - 10) left = clientX - width - margin;
    if (top + height > window.innerHeight - 10) top = clientY - height - margin;

    this.tooltip.style.left = `${Math.max(8, left)}px`;
    this.tooltip.style.top = `${Math.max(8, top)}px`;
  }

  hideTooltip(): void {
    this.tooltip.hidden = true;
  }

  // ------------------------------------------------------------------
  // Detail panel
  // ------------------------------------------------------------------

  showDetail(detail: BlockDetail): void {
    this.detailPanel.dataset.accent = detail.accent;
    this.detailKicker.textContent = detail.kicker;
    this.detailTitle.textContent = detail.title;

    const rows = detail.rows.map((row) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'detail-row';
      const term = document.createElement('dt');
      term.textContent = row.label;
      const value = document.createElement('dd');
      value.textContent = row.value;
      if (row.mono) value.classList.add('is-mono');
      wrapper.append(term, value);
      return wrapper;
    });
    this.detailRows.replaceChildren(...rows);

    this.detailPanel.hidden = false;
    this.detailPanel.classList.remove('is-open');
    void this.detailPanel.offsetWidth;
    this.detailPanel.classList.add('is-open');
  }

  hideDetail(): void {
    this.detailPanel.classList.remove('is-open');
    this.detailPanel.hidden = true;
  }
}
