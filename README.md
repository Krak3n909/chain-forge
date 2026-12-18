# Chain Forge

A live 3D Ethereum block explorer with a real SHA-256 proof-of-work forge running entirely in your browser.

**Live demo:** https://krak3n909.github.io/chain-forge/

> Best experienced in a recent desktop Chrome, Edge, Firefox or Safari with WebGL 2 and hardware acceleration enabled.

---

## What it does

Chain Forge renders two helices of glowing block prisms in a WebGL scene:

- **Cyan blocks** are the newest Ethereum mainnet blocks, fetched over public JSON-RPC every slot.
- **Amber blocks** are blocks you mine yourself. Each one is sealed with genuine SHA-256 proof-of-work computed on your CPU, and every new forged block links to the hash of the previous one.

Hover a block for a quick caption, click it for the full detail panel, and orbit / zoom the camera to inspect the chain.

## Features

- **Live Ethereum feed** — reads the latest 12 blocks from public JSON-RPC endpoints (`ethereum-rpc.publicnode.com`, with `cloudflare-eth.com` as automatic failover). Each request has a timeout, and the last working endpoint is reused first.
- **Local forged chain** — a real hash chain mined in your browser with the Web Crypto API. Nothing is faked: the HUD shows the nonce, attempts, duration, hash rate, preimage and resulting digest for every block.
- **Graceful `SIMULATED` fallback** — the scene is seeded instantly with a coherent synthetic chain so it is never empty, and if every RPC endpoint is unreachable (offline, CORS, rate limited) the feed keeps producing plausible blocks on a timer while retrying live endpoints in the background. The status readout next to the title always tells you which source you are looking at.
- **Polished 3D presentation** — three.js with bloom post-processing, a mempool particle field, hover picking, orbit controls and a camera that drifts when idle. Live blocks are cyan hexagonal prisms, simulated blocks are a quieter steel-teal, and forged blocks are amber octagonal prisms on the inner helix, so kind reads by shape as well as colour.
- **Responsive HUD** — live stats (latest block, transactions, gas usage, forge target, hashes/sec), a forge console with progress meter, tooltips and a block detail panel.
- **Power-friendly and motion-aware** — rendering and polling pause while the tab is hidden, device pixel ratio is capped at 2, and `prefers-reduced-motion` stops camera drift, prism spin, particles, arrival glow and chain pulses while blocks keep arriving and mining keeps reporting progress.

## How the forged chain works

Each forged block is mined with SHA-256 over a UTF-8 preimage built from three parts:

```text
preimage = `${prevHash}:${message}:${nonce}`
digest   = SHA-256(preimage)   // lowercase hex
```

- `prevHash` is 64 zeros for the first block, then the digest of the previously sealed block.
- `message` is whatever you type in the forge console (trimmed, capped at 80 characters, default `chain forge`).
- `nonce` starts at `0` and increases by one per attempt.

A block is **sealed** as soon as its digest starts with three hexadecimal zeros (`000…`), i.e. the first 12 bits are zero. That is a difficulty of `16^3 = 4096` expected hashes per block — quick enough to feel instant, expensive enough that finding a nonce is real work rather than a lookup. The found digest becomes the next block's `prevHash`, so every block commits to the entire history before it: change any earlier message and every later hash breaks.

Hashes are computed in batches of 256 via `crypto.subtle.digest`, yielding to the browser with `requestAnimationFrame` between batches so the HUD, scene and input stay responsive while the hash rate is reported live.

## Architecture

The app is a static Vite + TypeScript site with no backend and no framework. Modules are deliberately small and single-purpose:

| Module | Responsibility |
| --- | --- |
| `src/types.ts` | Shared data contracts: `ChainBlock`, `ForgedBlock`, `SceneBlockItem`, `ForgeProgress`, `BlockDetail`. |
| `src/chain.ts` | `ChainFeed` — JSON-RPC polling with endpoint failover, timeout handling, and the synthetic `SIMULATED` fallback chain. |
| `src/forge.ts` | `Forge` — browser SHA-256 proof-of-work miner with batched nonce search and progress callbacks. |
| `src/scene.ts` | `ChainScene` — all WebGL/three.js: block helices, particles, bloom, OrbitControls, raycast hover/select, resize and visibility pausing. |
| `src/ui.ts` | `Hud` — DOM overlay: mode badge, stats strip, forge console, tooltip and detail panel. All dynamic text is written with `textContent`. |
| `src/main.ts` | Bootstrap — wires feed, forge, scene and HUD together and maps block data to detail views. |
| `src/style.css` | HUD tokens, layout, typography, instrument panels, states and responsive / reduced-motion rules. |
| `index.html` | Static shell and HUD markup; loads `src/main.ts` as a module. |
| `vite.config.ts` | Vite config with `base: './'` so assets resolve from a GitHub Pages subpath. |
| `public/favicon.svg` | Site icon. |
| `.github/workflows/deploy.yml` | CI that builds the site and deploys `dist/` to GitHub Pages on every push to `main`. |

Data flow:

```text
ChainFeed ──(live | simulated blocks)──┐
                                       ├──▶ main.ts ──▶ ChainScene (WebGL)
Forge ─────(forged blocks, progress)───┘         └──▶ Hud (DOM overlay)
```

## Local development

Requires Node.js 20+ (CI uses Node 24) and npm.

```bash
npm install       # install dependencies
npm run dev       # start the Vite dev server (http://localhost:5173)
npm run build     # type-check with tsc and build to dist/
npm run preview   # serve the production build locally
```

Because the build uses `base: './'`, `npm run preview` serves `dist/` correctly from any path.

## Deployment

Pushes to `main` trigger `.github/workflows/deploy.yml`, which installs with `npm ci`, runs `npm run build`, uploads `dist/` as a Pages artifact and deploys it with `actions/deploy-pages`. The workflow can also be run manually from the Actions tab (`workflow_dispatch`).

To enable Pages on a fork, go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.

## Tech stack

- [Vite](https://vite.dev/) 8 (vanilla TypeScript template)
- [TypeScript](https://www.typescriptlang.org/) 7 (`tsc --noEmit` via the build script)
- [three.js](https://threejs.org/) 0.187 — WebGL renderer, `OrbitControls`, `EffectComposer` with `UnrealBloomPass`
- Web Crypto API (`crypto.subtle.digest`) for SHA-256
- Public Ethereum JSON-RPC (no API key required)
- GitHub Actions + GitHub Pages for hosting

## Design direction

The interface follows the "unslop" method: the WebGL scene is the one bright element and the HUD is quiet chrome around it.

- **Product.** A live 3D Ethereum block explorer with a browser-run SHA-256 proof-of-work forge, for people who want to see how blocks link and how mining seals one.
- **Character.** Exact, instrumented, quietly alive.
- **World.** A graphite-steel ledger instrument: a dark proof-of-work rig where cyan marks the live chain and amber marks the forge.
- **Moments.** The helix itself — live hexagonal prisms climbing the spine with bloom-lit edges, and an octagonal amber block settling into the inner ring when the CPU seals it.
- **Signature.** The proof prefix: the leading zeros a sealed digest had to earn are set in amber, and the same `000` is the forge target.

The HUD uses one graphite-neutral ramp, three text roles (primary, secondary, muted), IBM Plex Sans with IBM Plex Mono for figures, and one accent — forge amber — reserved for the Forge action, the forge target and the proof prefix. Live, simulated and error states use toned chain colours plus a text label, never colour alone. Motion is limited to what explains chain state: a block arriving, a pulse travelling the live chain, mining progress and a brief arrival glow.

### Credits

Design pass follows [**unslop**](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The WebGL adaptation of the method (scene as the one bright element, quiet HUD, state-carrying colour and motion) was written for this project and is not part of the original skill.

## License

[MIT](./LICENSE) © 2026 Nayeemul Islam Nayeem
