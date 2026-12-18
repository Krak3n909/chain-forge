import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { BlockKind, SceneBlockItem } from './types';

/**
 * ChainScene owns everything WebGL: the helix of hex-prism blocks, the
 * mempool particle field, the glowing floor, camera drift / OrbitControls,
 * bloom post-processing, hover picking and resize handling.
 */

export interface SceneCallbacks {
  onHover: (item: SceneBlockItem | null, clientX: number, clientY: number) => void;
  onSelect: (id: string | null) => void;
}

interface Palette {
  body: number;
  emissive: number;
  edge: number;
  halo: number;
}

const PALETTES: Record<BlockKind, Palette> = {
  live: { body: 0x03141d, emissive: 0x1aa6e0, edge: 0xb8f8ff, halo: 0x2fd4ff },
  simulated: { body: 0x04181c, emissive: 0x14808f, edge: 0x8ae2ea, halo: 0x27a9bd },
  forged: { body: 0x170b02, emissive: 0xe8790f, edge: 0xffd08a, halo: 0xff9d2e },
};

const CHAIN_RADIUS = 3.5;
const CHAIN_TOP_Y = 10.1;
const CHAIN_STEP_Y = 0.69;
const CHAIN_STEP_ANGLE = 0.58;
const CHAIN_START_ANGLE = 0.45;

const FORGED_RADIUS = 2.25;
const FORGED_TOP_Y = 9.3;
const FORGED_STEP_Y = 1.02;
const FORGED_STEP_ANGLE = -0.95;
const FORGED_START_ANGLE = 2.3;

const BLOCK_RADIUS = 0.44;
const BLOCK_HEIGHT = 0.46;
const MAX_PIXEL_RATIO = 2;
const MAX_FORGED_DISPLAY = 7;

interface BlockNode {
  id: string;
  item: SceneBlockItem;
  group: THREE.Group;
  spinner: THREE.Group;
  body: THREE.Mesh;
  halo: THREE.Sprite;
  material: THREE.MeshStandardMaterial;
  edgeMaterial: THREE.LineBasicMaterial;
  target: THREE.Vector3;
  phase: number;
  spinSpeed: number;
  bornAt: number;
  dyingSince: number;
  hover: number;
  baseEmissive: number;
  baseScale: number;
  removing: boolean;
}

function makeBackgroundTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(256, 216, 20, 256, 256, 380);
    gradient.addColorStop(0, '#0d2138');
    gradient.addColorStop(0.42, '#071120');
    gradient.addColorStop(0.78, '#04070d');
    gradient.addColorStop(1, '#030409');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 512, 512);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function makeGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, 'rgba(255,255,255,0.5)');
    gradient.addColorStop(0.28, 'rgba(255,255,255,0.2)');
    gradient.addColorStop(0.62, 'rgba(255,255,255,0.05)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const PARTICLE_VERTEX = /* glsl */ `
  attribute float aSeed;
  attribute float aSize;
  uniform float uTime;
  uniform float uPixelRatio;
  varying float vFade;
  varying vec3 vColor;

  void main() {
    vec3 p = position;
    float rise = mod(uTime * (0.10 + aSeed * 0.16) + aSeed * 17.0, 17.0);
    p.y = mod(position.y + 1.0 + rise, 17.0) - 1.0;
    p.x += sin(uTime * 0.21 + aSeed * 40.0) * 0.45;
    p.z += cos(uTime * 0.18 + aSeed * 36.0) * 0.45;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    float dist = max(1.0, -mv.z);
    gl_PointSize = aSize * uPixelRatio * (40.0 / dist);

    vFade = smoothstep(1.5, 5.0, dist) * (1.0 - smoothstep(18.0, 42.0, dist));
    vColor = mix(vec3(0.16, 0.70, 0.95), vec3(0.34, 0.46, 0.95), aSeed);
  }
`;

const PARTICLE_FRAGMENT = /* glsl */ `
  varying float vFade;
  varying vec3 vColor;

  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float alpha = smoothstep(0.5, 0.05, d);
    alpha *= alpha;
    gl_FragColor = vec4(vColor, alpha * vFade * 0.42);
  }
`;

const FLOOR_VERTEX = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FLOOR_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float fade = smoothstep(1.0, 0.22, r);

    vec2 grid = abs(fract(vUv * 44.0) - 0.5);
    float line = smoothstep(0.455, 0.5, max(grid.x, grid.y));

    float breathe = 0.9 + 0.1 * sin(uTime * 0.6);
    float glow = pow(max(0.0, 1.0 - r), 5.0) * breathe;

    vec3 col = vec3(0.14, 0.52, 0.78) * (line * 0.2 + glow * 0.36);
    col += vec3(0.85, 0.48, 0.16) * pow(max(0.0, 1.0 - r * 2.5), 4.0) * 0.14;

    float alpha = (line * 0.15 + glow * 0.34) * fade;
    gl_FragColor = vec4(col, alpha);
  }
`;

export class ChainScene {
  private readonly container: HTMLElement;
  private readonly callbacks: SceneCallbacks;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly composer: EffectComposer;
  private readonly forgedLight: THREE.PointLight;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly nodes = new Map<string, BlockNode>();
  private readonly blockGeometry: THREE.CylinderGeometry;
  private readonly edgesGeometry: THREE.EdgesGeometry;
  private readonly haloMaterials: Record<BlockKind, THREE.SpriteMaterial>;
  private readonly particleMaterial: THREE.ShaderMaterial;
  private readonly floorMaterial: THREE.ShaderMaterial;
  private readonly chainLine: THREE.Line;
  private readonly forgedLine: THREE.Line;
  private readonly pulsePoints: THREE.Points;
  private readonly chainPositions = new Float32Array(16 * 3);
  private readonly forgedPositions = new Float32Array(8 * 3);
  private readonly pulsePositions = new Float32Array(3 * 3);
  private chainOrder: BlockNode[] = [];
  private forgedOrder: BlockNode[] = [];

  private pickMeshes: THREE.Object3D[] = [];
  private elapsed = 0;
  private lastFrameTime = performance.now();
  private paused = false;
  private hoveredId: string | null = null;
  private selectedId: string | null = null;
  private latestChainId: string | null = null;
  private latestForgedId: string | null = null;

  private pointerInside = false;
  private pointerMoved = false;
  private dragging = false;
  private pointerClientX = 0;
  private pointerClientY = 0;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerDownAt = 0;
  private autoRotateTimer: number | null = null;
  private readonly resizeObserver: ResizeObserver;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.setAttribute('aria-label', '3D helix of live and forged blocks');
    this.renderer.domElement.style.cursor = 'grab';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = makeBackgroundTexture();
    this.scene.fog = new THREE.FogExp2(0x05070c, 0.015);

    this.camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 140);
    this.camera.position.set(11.9, 10.6, 15.9);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 5.05, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.055;
    this.controls.enablePan = false;
    this.controls.minDistance = 9;
    this.controls.maxDistance = 32;
    this.controls.minPolarAngle = 0.35;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.rotateSpeed = 0.62;
    this.controls.zoomSpeed = 0.7;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.4;
    this.controls.update();

    this.forgedLight = new THREE.PointLight(0xff9a2e, 0, 9, 2);
    this.scene.add(this.forgedLight);

    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(width, height), 0.92, 0.58, 0.58));
    this.composer.addPass(new OutputPass());

    this.blockGeometry = new THREE.CylinderGeometry(BLOCK_RADIUS, BLOCK_RADIUS, BLOCK_HEIGHT, 6, 1);
    this.edgesGeometry = new THREE.EdgesGeometry(this.blockGeometry, 10);

    const glowTexture = makeGlowTexture();
    const haloOptions = {
      map: glowTexture,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    };
    this.haloMaterials = {
      live: new THREE.SpriteMaterial({ ...haloOptions, color: PALETTES.live.halo, opacity: 0.55 }),
      simulated: new THREE.SpriteMaterial({
        ...haloOptions,
        color: PALETTES.simulated.halo,
        opacity: 0.46,
      }),
      forged: new THREE.SpriteMaterial({ ...haloOptions, color: PALETTES.forged.halo, opacity: 0.34 }),
    };

    this.addLights();
    this.floorMaterial = this.addFloor();
    this.addStructures();
    this.particleMaterial = this.addParticles();

    const chainGeometry = new THREE.BufferGeometry();
    chainGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.chainPositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    this.chainLine = new THREE.Line(
      chainGeometry,
      new THREE.LineBasicMaterial({
        color: 0x49d9ff,
        transparent: true,
        opacity: 0.32,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.chainLine.frustumCulled = false;
    this.scene.add(this.chainLine);

    const forgedGeometry = new THREE.BufferGeometry();
    forgedGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.forgedPositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    this.forgedLine = new THREE.Line(
      forgedGeometry,
      new THREE.LineBasicMaterial({
        color: 0xffa63a,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.forgedLine.frustumCulled = false;
    this.scene.add(this.forgedLine);

    const pulseGeometry = new THREE.BufferGeometry();
    pulseGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.pulsePositions, 3).setUsage(THREE.DynamicDrawUsage),
    );
    this.pulsePoints = new THREE.Points(
      pulseGeometry,
      new THREE.PointsMaterial({
        color: 0xd6fbff,
        size: 0.13,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        sizeAttenuation: true,
        toneMapped: false,
      }),
    );
    this.pulsePoints.frustumCulled = false;
    this.scene.add(this.pulsePoints);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    this.controls.addEventListener('start', this.handleControlStart);
    this.controls.addEventListener('end', this.handleControlEnd);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    window.addEventListener('resize', this.resize);

    this.resize();
    this.renderer.setAnimationLoop(this.animate);
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------

  /** Reconcile the scene with the current list of blocks (order = newest first per kind). */
  syncBlocks(items: SceneBlockItem[]): void {
    const incoming = new Set<string>();
    for (const item of items) incoming.add(item.id);

    for (const [id, node] of this.nodes) {
      if (!incoming.has(id) && !node.removing) {
        node.removing = true;
        node.dyingSince = this.elapsed;
      }
    }

    let chainIndex = 0;
    let forgedIndex = 0;
    let newestChain: string | null = null;
    let newestForged: string | null = null;
    const chainItems = items.filter((item) => item.kind !== 'forged');
    const forgedItems = items
      .filter((item) => item.kind === 'forged')
      .slice(0, MAX_FORGED_DISPLAY);

    for (const item of chainItems) {
      this.placeNode(item, chainIndex++);
      if (!newestChain) newestChain = item.id;
    }
    for (const item of forgedItems) {
      this.placeNode(item, forgedIndex++);
      if (!newestForged) newestForged = item.id;
    }

    this.latestChainId = newestChain;
    this.latestForgedId = newestForged;
    this.chainOrder = chainItems
      .map((item) => this.nodes.get(item.id))
      .filter((node): node is BlockNode => Boolean(node));
    this.forgedOrder = forgedItems
      .map((item) => this.nodes.get(item.id))
      .filter((node): node is BlockNode => Boolean(node));
    this.rebuildPickList();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      this.lastFrameTime = performance.now();
    }
  }

  // ------------------------------------------------------------------
  // Scene construction
  // ------------------------------------------------------------------

  private addLights(): void {
    this.scene.add(new THREE.HemisphereLight(0x9fd4ff, 0x080b14, 0.62));

    const key = new THREE.DirectionalLight(0xcfe9ff, 0.95);
    key.position.set(7, 14, 9);
    this.scene.add(key);

    const cyanRim = new THREE.PointLight(0x35c9ff, 70, 32, 1.8);
    cyanRim.position.set(-5.5, 8.5, 4.5);
    this.scene.add(cyanRim);

    const violetBack = new THREE.PointLight(0x6f5cff, 55, 36, 1.8);
    violetBack.position.set(2, 11, -9);
    this.scene.add(violetBack);
  }

  private addFloor(): THREE.ShaderMaterial {
    const material = new THREE.ShaderMaterial({
      vertexShader: FLOOR_VERTEX,
      fragmentShader: FLOOR_FRAGMENT,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(78, 78), material);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.75;
    floor.renderOrder = -2;
    this.scene.add(floor);
    return material;
  }

  private addStructures(): void {
    // Thin central beam: a visual spine that the two helices wind around.
    const beamMaterial = new THREE.MeshBasicMaterial({
      color: 0x2c8fd0,
      transparent: true,
      opacity: 0.12,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.16, 15, 10, 1, true), beamMaterial);
    beam.position.y = 6.6;
    this.scene.add(beam);

    const ringSpecs: Array<{ y: number; inner: number; outer: number; color: number; opacity: number }> = [
      { y: 0.1, inner: 4.5, outer: 4.54, color: 0x38c8ff, opacity: 0.22 },
      { y: 4.0, inner: 4.05, outer: 4.08, color: 0x38c8ff, opacity: 0.1 },
      { y: 7.9, inner: 3.5, outer: 3.53, color: 0x38c8ff, opacity: 0.08 },
      { y: 9.95, inner: 2.75, outer: 2.78, color: 0xffa63a, opacity: 0.16 },
      { y: 1.2, inner: 2.15, outer: 2.18, color: 0xffa63a, opacity: 0.1 },
    ];
    for (const spec of ringSpecs) {
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: spec.color,
        transparent: true,
        opacity: spec.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(spec.inner, spec.outer, 128), ringMaterial);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = spec.y;
      this.scene.add(ring);
    }

    // A faint outer halo ring on the floor suggests the base of the reactor.
    const discTexture = makeGlowTexture();
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(10, 64),
      new THREE.MeshBasicMaterial({
        map: discTexture,
        color: 0x1a7fb8,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -0.7;
    disc.renderOrder = -1;
    this.scene.add(disc);
  }

  private addParticles(): THREE.ShaderMaterial {
    const count = 2400;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const radius = 2.6 + Math.pow(Math.random(), 0.7) * 6.2;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = Math.random() * 17 - 1;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
      seeds[i] = Math.random();
      sizes[i] = 0.45 + Math.random() * 1.25;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.renderer.getPixelRatio() },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    this.scene.add(points);
    return material;
  }

  // ------------------------------------------------------------------
  // Block nodes
  // ------------------------------------------------------------------

  private placeNode(item: SceneBlockItem, orderIndex: number): void {
    let node = this.nodes.get(item.id);
    const isNew = !node;

    if (!node) {
      node = this.createNode(item, orderIndex);
      this.nodes.set(item.id, node);
    } else {
      node.item = item;
      if (node.removing) {
        node.removing = false;
        node.dyingSince = 0;
        this.rebuildPickList();
      }
    }

    const energyScale = 0.92 + item.energy * 0.16;
    node.baseScale = (item.kind === 'forged' ? 1.08 : 1) * energyScale;
    node.halo.scale.set(1.62 + item.energy * 0.72, 1.62 + item.energy * 0.72, 1);

    const forged = item.kind === 'forged';
    const angle = forged
      ? FORGED_START_ANGLE + orderIndex * FORGED_STEP_ANGLE
      : CHAIN_START_ANGLE + orderIndex * CHAIN_STEP_ANGLE;
    const radius = forged
      ? FORGED_RADIUS + Math.sin(orderIndex * 1.9) * 0.08
      : CHAIN_RADIUS + Math.sin(orderIndex * 1.35) * 0.16;
    const y = forged
      ? FORGED_TOP_Y - orderIndex * FORGED_STEP_Y
      : CHAIN_TOP_Y - orderIndex * CHAIN_STEP_Y;

    node.target.set(Math.cos(angle) * radius, y, Math.sin(angle) * radius);

    if (isNew) {
      node.group.position.set(node.target.x, node.target.y - 1.7, node.target.z);
    }
  }

  private createNode(item: SceneBlockItem, orderIndex: number): BlockNode {
    const palette = PALETTES[item.kind];
    const forged = item.kind === 'forged';
    const group = new THREE.Group();
    const spinner = new THREE.Group();

    const material = new THREE.MeshStandardMaterial({
      color: palette.body,
      emissive: palette.emissive,
      emissiveIntensity: 0.36,
      metalness: forged ? 0.35 : 0.65,
      roughness: forged ? 0.34 : 0.22,
      flatShading: true,
    });
    const body = new THREE.Mesh(this.blockGeometry, material);
    body.userData.blockId = item.id;
    spinner.add(body);

    const edgeMaterial = new THREE.LineBasicMaterial({
      color: palette.edge,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
    });
    const edges = new THREE.LineSegments(this.edgesGeometry, edgeMaterial);
    spinner.add(edges);
    group.add(spinner);

    const halo = new THREE.Sprite(this.haloMaterials[item.kind]);
    halo.scale.setScalar(1.62 + item.energy * 0.72);
    group.add(halo);

    group.scale.setScalar(0.0001);
    this.scene.add(group);

    return {
      id: item.id,
      item,
      group,
      spinner,
      body,
      halo,
      material,
      edgeMaterial,
      target: new THREE.Vector3(),
      phase: orderIndex * 0.72 + (forged ? 1.7 : 0),
      spinSpeed: (forged ? 0.26 : 0.12) + ((orderIndex * 37) % 10) * 0.008,
      bornAt: this.elapsed + orderIndex * 0.035,
      dyingSince: 0,
      hover: 0,
      baseEmissive: forged ? 0.22 : 0.28 + item.energy * 0.22,
      baseScale: (forged ? 1.08 : 1) * (0.92 + item.energy * 0.16),
      removing: false,
    };
  }

  private removeNode(id: string, node: BlockNode): void {
    this.nodes.delete(id);
    this.scene.remove(node.group);
    node.material.dispose();
    node.edgeMaterial.dispose();
    this.pickMeshes = this.pickMeshes.filter((mesh) => mesh !== node.body);
    if (this.hoveredId === id) {
      this.hoveredId = null;
      this.callbacks.onHover(null, this.pointerClientX, this.pointerClientY);
    }
  }

  private rebuildPickList(): void {
    const meshes: THREE.Object3D[] = [];
    for (const node of this.nodes.values()) {
      if (!node.removing) meshes.push(node.body);
    }
    this.pickMeshes = meshes;
  }

  // ------------------------------------------------------------------
  // Pointer interaction
  // ------------------------------------------------------------------

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.pointerClientX = event.clientX;
    this.pointerClientY = event.clientY;
    this.pointerInside = true;
    this.pointerMoved = true;
    if (event.buttons !== 0) {
      const dx = event.clientX - this.pointerDownX;
      const dy = event.clientY - this.pointerDownY;
      if (dx * dx + dy * dy > 16) this.dragging = true;
    }
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerInside = false;
    this.dragging = false;
    if (this.hoveredId !== null) {
      this.hoveredId = null;
      this.callbacks.onHover(null, this.pointerClientX, this.pointerClientY);
    }
    this.renderer.domElement.style.cursor = 'grab';
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.pointerDownX = event.clientX;
    this.pointerDownY = event.clientY;
    this.pointerDownAt = performance.now();
    this.dragging = false;
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const dx = event.clientX - this.pointerDownX;
    const dy = event.clientY - this.pointerDownY;
    const wasDragging = this.dragging || dx * dx + dy * dy > 36;
    this.dragging = false;
    if (wasDragging || performance.now() - this.pointerDownAt > 700) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    const id = this.raycastBlock();
    this.selectedId = id;
    this.callbacks.onSelect(id);
  };

  private readonly handleControlStart = (): void => {
    this.controls.autoRotate = false;
    if (this.autoRotateTimer !== null) {
      window.clearTimeout(this.autoRotateTimer);
      this.autoRotateTimer = null;
    }
  };

  private readonly handleControlEnd = (): void => {
    if (this.autoRotateTimer !== null) {
      window.clearTimeout(this.autoRotateTimer);
    }
    this.autoRotateTimer = window.setTimeout(() => {
      this.autoRotateTimer = null;
      this.controls.autoRotate = true;
    }, 3500);
  };

  private raycastBlock(): string | null {
    if (this.pickMeshes.length === 0) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickMeshes, false);
    if (hits.length === 0) return null;
    const id = hits[0].object.userData.blockId;
    return typeof id === 'string' ? id : null;
  }

  private updateHover(): void {
    if (!this.pointerInside || this.dragging) {
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.callbacks.onHover(null, this.pointerClientX, this.pointerClientY);
        this.renderer.domElement.style.cursor = 'grab';
      }
      return;
    }

    const id = this.raycastBlock();
    const changed = id !== this.hoveredId;
    if (changed) {
      this.hoveredId = id;
      this.renderer.domElement.style.cursor = id ? 'pointer' : 'grab';
    }

    if (id === null) {
      if (changed) this.callbacks.onHover(null, this.pointerClientX, this.pointerClientY);
      this.pointerMoved = false;
      return;
    }

    if (changed || this.pointerMoved) {
      const node = this.nodes.get(id);
      if (node) {
        this.callbacks.onHover(node.item, this.pointerClientX, this.pointerClientY);
      }
    }
    this.pointerMoved = false;
  }

  // ------------------------------------------------------------------
  // Frame loop
  // ------------------------------------------------------------------

  private readonly animate = (): void => {
    if (this.paused) return;
    const frameNow = performance.now();
    const dt = Math.min(Math.max(0.0001, (frameNow - this.lastFrameTime) / 1000), 0.05);
    this.lastFrameTime = frameNow;
    this.elapsed += dt;
    const time = this.elapsed;

    this.controls.update();
    this.updateHover();

    for (const [id, node] of this.nodes) {
      const damping = 1 - Math.exp(-dt * 4.6);
      node.group.position.lerp(node.target, damping);

      const age = time - node.bornAt;
      const spawn = Math.max(0, Math.min(1, age / 0.55));
      const ease = 1 - Math.pow(1 - spawn, 3);

      const hoverTarget = this.hoveredId === id || this.selectedId === id ? 1 : 0;
      node.hover += (hoverTarget - node.hover) * Math.min(1, dt * 11);

      let dying = 1;
      if (node.removing) {
        dying = Math.max(0, 1 - (time - node.dyingSince) / 0.42);
        if (dying <= 0.01) {
          this.removeNode(id, node);
          continue;
        }
      }

      const scale = Math.max(0.0001, ease * node.baseScale * (1 + node.hover * 0.16) * dying);
      node.group.scale.setScalar(scale);

      node.spinner.rotation.y = node.phase + time * node.spinSpeed;
      node.spinner.rotation.x = Math.sin(time * 0.45 + node.phase) * 0.12;
      node.spinner.position.y = Math.sin(time * 0.9 + node.phase) * 0.04;

      const newest = id === this.latestChainId || id === this.latestForgedId;
      const pulse = newest ? 0.15 + Math.sin(time * 2.1) * 0.11 : 0;
      node.material.emissiveIntensity = node.baseEmissive + node.hover * 0.85 + pulse;
      node.edgeMaterial.opacity = 0.82 + node.hover * 0.18;
    }

    // A warm light rides the newest forged block so amber blocks read clearly.
    const forgedNode = this.latestForgedId ? this.nodes.get(this.latestForgedId) : undefined;
    if (forgedNode) {
      this.forgedLight.position.lerp(forgedNode.group.position, 1 - Math.exp(-dt * 4.6));
      this.forgedLight.intensity = 14;
    } else {
      this.forgedLight.intensity = 0;
    }

    this.updateChainLinks(time);

    this.particleMaterial.uniforms.uTime.value = time;
    this.floorMaterial.uniforms.uTime.value = time;

    this.composer.render();
  };

  /** Draw luminous threads through the live and forged helices, plus rising pulses. */
  private updateChainLinks(time: number): void {
    const chainCount = this.writeLinePositions(this.chainLine, this.chainPositions, this.chainOrder);
    this.writeLinePositions(this.forgedLine, this.forgedPositions, this.forgedOrder);

    if (chainCount < 2) {
      this.pulsePoints.visible = false;
      return;
    }
    this.pulsePoints.visible = true;
    const travel = (time * 0.42) % chainCount;
    for (let pulse = 0; pulse < 3; pulse++) {
      const along = (travel + (pulse * chainCount) / 3) % chainCount;
      const indexA = (chainCount - 1 - Math.floor(along)) % chainCount;
      const indexB = (indexA - 1 + chainCount) % chainCount;
      const frac = along - Math.floor(along);
      const a = this.chainOrder[indexA].group.position;
      const b = this.chainOrder[indexB].group.position;
      this.pulsePositions[pulse * 3] = a.x + (b.x - a.x) * frac;
      this.pulsePositions[pulse * 3 + 1] = a.y + (b.y - a.y) * frac;
      this.pulsePositions[pulse * 3 + 2] = a.z + (b.z - a.z) * frac;
    }
    this.pulsePoints.geometry.attributes.position.needsUpdate = true;
  }

  private writeLinePositions(
    line: THREE.Line,
    positions: Float32Array,
    order: BlockNode[],
  ): number {
    const count = Math.min(order.length, Math.floor(positions.length / 3));
    for (let i = 0; i < count; i++) {
      const point = order[i].group.position;
      positions[i * 3] = point.x;
      positions[i * 3 + 1] = point.y;
      positions[i * 3 + 2] = point.z;
    }
    line.visible = count > 1;
    line.geometry.setDrawRange(0, count);
    const attribute = line.geometry.attributes.position;
    if (attribute) attribute.needsUpdate = true;
    return count;
  }

  // ------------------------------------------------------------------
  // Resize
  // ------------------------------------------------------------------

  private readonly resize = (): void => {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.particleMaterial.uniforms.uPixelRatio.value = dpr;
  };
}
