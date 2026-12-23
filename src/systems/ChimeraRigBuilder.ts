import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';
import type { SocketName } from '../core/AssetFactory';
import { TextureFactory, type PbrSurfaceKind } from '../core/TextureFactory';

export interface ChimeraAnimHandles {
  wings: Array<[THREE.Group, THREE.Group]>;
  arms: Array<[THREE.Group, THREE.Group]>;
  scorpionTail?: THREE.Group;
  swayTails: THREE.Group[];
  shellGuardAura?: THREE.Mesh;
}

const ALL_SOCKETS: readonly SocketName[] = [
  'socket_head',
  'socket_back',
  'socket_arms',
  'socket_tail',
  'socket_body',
];

function makeCurveTube(
  points: Array<[number, number, number]>,
  radius: number,
  tubularSegments = 12,
  radialSegments = 8,
): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  return new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
}

/**
 * Builds and cleanly disposes organic, smooth-shaded PBR Chimera attachments
 * across the Player's 5 mutation sockets for all 20 playable species,
 * enforcing anti-clipping offsets whenever multiple species share a socket.
 */
export class ChimeraRigBuilder {
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.MeshStandardMaterial[] = [];

  rebuild(
    sockets: Record<SocketName, THREE.Group>,
    activeDNA: readonly AnimalData[],
  ): ChimeraAnimHandles {
    this.clearSockets(sockets);

    const activeSet = new Set<AnimalId>(activeDNA.map((d) => d.id));
    const handles: ChimeraAnimHandles = {
      wings: [],
      arms: [],
      swayTails: [],
    };

    const hasRabbit = activeSet.has('rabbit');
    const hasFrog = activeSet.has('frog');
    const hasPanther = activeSet.has('panther');
    const hasRhino = activeSet.has('rhino');

    const hasDeer = activeSet.has('deer');
    const hasWolf = activeSet.has('wolf');
    const hasSnowWolf = activeSet.has('snow_wolf');
    const hasBoar = activeSet.has('boar');
    const hasHippo = activeSet.has('hippo');
    const hasLion = activeSet.has('lion');

    const hasTurtle = activeSet.has('turtle');
    const hasEagle = activeSet.has('eagle');
    const hasOwl = activeSet.has('owl');
    const hasIceEagle = activeSet.has('ice_eagle');

    const hasBear = activeSet.has('bear');
    const hasPolarBear = activeSet.has('polar_bear');
    const hasTiger = activeSet.has('tiger');
    const hasGorilla = activeSet.has('gorilla');

    const hasScorpion = activeSet.has('scorpion');
    const hasCobra = activeSet.has('cobra');
    const hasFox = activeSet.has('fox');
    const hasArcticFox = activeSet.has('arctic_fox');
    const hasCrocodile = activeSet.has('crocodile');
    const hasKomodo = activeSet.has('komodo');

    const hasAnyTail = hasScorpion || hasCobra || hasFox || hasArcticFox || hasCrocodile || hasKomodo;
    const hasAnyHead = hasDeer || hasWolf || hasSnowWolf || hasBoar || hasHippo || hasLion;
    const hasSnout = hasWolf || hasSnowWolf || hasHippo;

    // --- socket_body ---
    if (hasRabbit) {
      this.attachRabbitBody(sockets.socket_body, hasAnyTail, hasAnyHead, hasRhino || hasPanther);
    }
    if (hasFrog) {
      this.attachFrogBody(sockets.socket_body, hasRhino || hasPanther, hasRabbit);
    }
    if (hasPanther) {
      this.attachPantherBody(sockets.socket_body, hasRhino);
    }
    if (hasRhino) {
      this.attachRhinoBody(sockets.socket_body, hasRabbit || hasFrog);
    }

    // --- socket_head ---
    if (hasLion) {
      this.attachLionManeHead(sockets.socket_head, hasWolf || hasSnowWolf || hasHippo);
    }
    if (hasWolf) {
      this.attachWolfHead(sockets.socket_head, false);
    }
    if (hasSnowWolf) {
      this.attachWolfHead(sockets.socket_head, true);
    }
    if (hasHippo) {
      this.attachHippoJaws(sockets.socket_head, hasWolf || hasSnowWolf);
    }
    if (hasDeer) {
      this.attachDeerAntlers(sockets.socket_head, hasWolf || hasSnowWolf || hasLion);
    }
    if (hasBoar) {
      this.attachBoarTusks(sockets.socket_head, hasSnout);
    }

    // --- socket_back ---
    if (hasTurtle) {
      this.attachTurtleShell(sockets.socket_back);
      handles.shellGuardAura = this.attachShellGuardAura(sockets.socket_body);
    }
    if (hasEagle) {
      handles.wings.push(this.attachEagleWings(sockets.socket_back, hasTurtle, false, false));
    }
    if (hasIceEagle) {
      handles.wings.push(this.attachEagleWings(sockets.socket_back, hasTurtle, hasEagle, true));
    }
    if (hasOwl) {
      handles.wings.push(this.attachOwlWings(sockets.socket_back, hasTurtle, hasEagle || hasIceEagle));
    }

    // --- socket_arms (priority order: Gorilla/PolarBear/Bear/Tiger cleanly offset if combined) ---
    if (hasGorilla) {
      handles.arms.push(this.attachGorillaArms(sockets.socket_arms));
    }
    if (hasPolarBear) {
      handles.arms.push(this.attachBearArms(sockets.socket_arms, hasGorilla, true));
    }
    if (hasBear) {
      handles.arms.push(this.attachBearArms(sockets.socket_arms, hasGorilla || hasPolarBear, false));
    }
    if (hasTiger) {
      handles.arms.push(this.attachTigerArms(sockets.socket_arms, hasBear || hasPolarBear || hasGorilla));
    }

    // --- socket_tail ---
    if (hasScorpion) {
      handles.scorpionTail = this.attachScorpionTail(sockets.socket_tail, hasTurtle);
    }
    let tailSlotIndex = 0;
    if (hasCrocodile) {
      handles.swayTails.push(this.attachCrocodileTail(sockets.socket_tail, hasScorpion, tailSlotIndex++));
    }
    if (hasKomodo) {
      handles.swayTails.push(this.attachKomodoTail(sockets.socket_tail, hasScorpion, tailSlotIndex++));
    }
    if (hasCobra) {
      handles.swayTails.push(this.attachCobraTail(sockets.socket_tail, hasScorpion, tailSlotIndex++));
    }
    if (hasFox) {
      handles.swayTails.push(this.attachFoxTail(sockets.socket_tail, hasScorpion, tailSlotIndex++, false));
    }
    if (hasArcticFox) {
      handles.swayTails.push(this.attachFoxTail(sockets.socket_tail, hasScorpion, tailSlotIndex++, true));
    }

    return handles;
  }

  clearSockets(sockets: Record<SocketName, THREE.Group>): void {
    for (const key of ALL_SOCKETS) {
      sockets[key].clear();
    }
    this.disposeOwnedResources();
  }

  dispose(): void {
    this.disposeOwnedResources();
  }

  private disposeOwnedResources(): void {
    const texFactory = TextureFactory.getInstance();
    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      texFactory.unregisterMaterial(this.ownedMaterials[i]);
      this.ownedMaterials[i].dispose();
    }
    this.ownedGeometries = [];
    this.ownedMaterials = [];
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private createMat(
    color: number,
    options: {
      surface?: PbrSurfaceKind | null;
      bumpScale?: number;
      roughness?: number;
      metalness?: number;
      emissive?: number;
      emissiveIntensity?: number;
      transparent?: boolean;
      opacity?: number;
      side?: THREE.Side;
    } = {},
  ): THREE.MeshStandardMaterial {
    const texFactory = TextureFactory.getInstance();
    const surface = options.surface ?? null;
    const set = surface ? texFactory.getSurfaceSet(surface) : null;
    const bumpScale = options.bumpScale ?? 0.08;

    const mat = new THREE.MeshStandardMaterial({
      color,
      flatShading: false,
      map: set?.map ?? null,
      bumpMap: set?.bumpMap ?? null,
      bumpScale,
      roughnessMap: set?.roughnessMap ?? null,
      roughness: options.roughness ?? 0.78,
      metalness: options.metalness ?? 0.05,
      emissive: options.emissive ?? 0x000000,
      emissiveIntensity: options.emissiveIntensity ?? 0,
      transparent: options.transparent ?? false,
      opacity: options.opacity ?? 1,
      side: options.side ?? THREE.FrontSide,
    });

    if (set) {
      texFactory.registerMaterial(mat, set.bumpMap, bumpScale);
    }
    this.ownedMaterials.push(mat);
    return mat;
  }

  private makeMesh(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] = [1, 1, 1],
    castShadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.trackGeo(geo), mat);
    mesh.position.set(...pos);
    mesh.rotation.set(...rot);
    mesh.scale.set(...scale);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    return mesh;
  }

  private attachRabbitBody(
    socket: THREE.Group,
    hasTailMutation: boolean,
    hasHeadMutation: boolean,
    hasHeavyChest: boolean,
  ): void {
    const group = new THREE.Group();
    const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
    const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
    const innerPink = this.createMat(0xe8a5ad, { roughness: 0.72 });

    if (!hasHeavyChest) {
      group.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.24, 0.24, 6, 12), furLight, [0, 0.04, 0.03], [0, 0, 0], [1.05, 1.0, 0.84]),
        this.makeMesh(new THREE.SphereGeometry(0.16, 12, 10), furMain, [-0.26, 0.24, 0.02], [0, 0, 0.2], [1, 0.78, 0.92]),
        this.makeMesh(new THREE.SphereGeometry(0.16, 12, 10), furMain, [0.26, 0.24, 0.02], [0, 0, -0.2], [1, 0.78, 0.92]),
      );
    }

    // Muscular springy rabbit haunches
    group.add(
      this.makeMesh(new THREE.SphereGeometry(0.22, 12, 10), furMain, [-0.24, -0.44, -0.05], [0.2, 0, 0.15], [0.85, 1.18, 1.12]),
      this.makeMesh(new THREE.SphereGeometry(0.22, 12, 10), furMain, [0.24, -0.44, -0.05], [0.2, 0, -0.15], [0.85, 1.18, 1.12]),
    );

    const tailY = hasTailMutation ? -0.42 : -0.28;
    group.add(this.makeMesh(new THREE.SphereGeometry(0.18, 12, 10), furLight, [0, tailY, -0.27]));

    const earZ = hasHeadMutation ? -0.18 : -0.06;
    const earTiltX = hasHeadMutation ? -0.52 : -0.26;
    const earSpread = hasHeadMutation ? 0.19 : 0.12;
    group.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.055, 0.44, 6, 10), furMain, [-earSpread, 0.88, earZ], [earTiltX, 0, 0.22], [1, 1, 0.6]),
      this.makeMesh(new THREE.CapsuleGeometry(0.03, 0.34, 4, 8), innerPink, [-earSpread, 0.88, earZ + 0.025], [earTiltX, 0, 0.22], [1, 1, 0.45], false),
      this.makeMesh(new THREE.CapsuleGeometry(0.055, 0.44, 6, 10), furMain, [earSpread, 0.88, earZ], [earTiltX, 0, -0.22], [1, 1, 0.6]),
      this.makeMesh(new THREE.CapsuleGeometry(0.03, 0.34, 4, 8), innerPink, [earSpread, 0.88, earZ + 0.025], [earTiltX, 0, -0.22], [1, 1, 0.45], false),
    );
    socket.add(group);
  }

  /** Katak Rawa (socket_body): sleek emerald amphibious chest trim + springy webbed hind-leg pads. */
  private attachFrogBody(socket: THREE.Group, hasHeavyChest: boolean, hasRabbit: boolean): void {
    const group = new THREE.Group();
    const greenMain = this.createMat(0x4ca64c, { surface: 'scales', roughness: 0.36, bumpScale: 0.05 });
    const limeGlow = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.22, roughness: 0.32 });

    if (!hasHeavyChest) {
      group.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.28, 0.22, 6, 12), greenMain, [0, 0.04, 0.01], [0, 0, 0], [1.04, 1.0, 0.72]),
        this.makeMesh(new THREE.SphereGeometry(0.18, 12, 10), limeGlow, [0, 0.24, 0.17], [0, 0, 0], [1.18, 0.72, 0.62]),
      );
    }

    const hipX = hasRabbit ? 0.32 : 0.24;
    group.add(
      this.makeMesh(new THREE.SphereGeometry(0.2, 12, 10), greenMain, [-hipX, -0.4, -0.02], [0.15, 0, 0.2], [0.95, 1.2, 1.1]),
      this.makeMesh(new THREE.SphereGeometry(0.2, 12, 10), greenMain, [hipX, -0.4, -0.02], [0.15, 0, -0.2], [0.95, 1.2, 1.1]),
      this.makeMesh(new THREE.SphereGeometry(0.12, 10, 8), limeGlow, [-hipX, -0.58, 0.08], [0, 0, 0], [1.0, 0.32, 1.3]),
      this.makeMesh(new THREE.SphereGeometry(0.12, 10, 8), limeGlow, [hipX, -0.58, 0.08], [0, 0, 0], [1.0, 0.32, 1.3]),
    );
    socket.add(group);
  }

  /** Macan Kumbang (socket_body): sleek obsidian feline body armor + glowing violet shadow dorsal crests. */
  private attachPantherBody(socket: THREE.Group, hasRhino: boolean): void {
    const group = new THREE.Group();
    const obsidian = this.createMat(0x181a26, { surface: 'panther', roughness: 0.46, metalness: 0.18 });
    const violetSheen = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.38, roughness: 0.32 });

    if (!hasRhino) {
      group.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.3, 0.26, 8, 14), obsidian, [0, 0.05, 0.01], [0, 0, 0], [1.06, 1.0, 0.72]),
        this.makeMesh(new THREE.SphereGeometry(0.19, 12, 10), obsidian, [-0.31, 0.26, 0.02], [0, 0, 0.2], [1.08, 0.82, 0.92]),
        this.makeMesh(new THREE.SphereGeometry(0.19, 12, 10), obsidian, [0.31, 0.26, 0.02], [0, 0, -0.2], [1.08, 0.82, 0.92]),
      );
    }
    group.add(
      this.makeMesh(new THREE.ConeGeometry(0.075, 0.24, 8), violetSheen, [0, 0.28, -0.22], [-0.55, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.065, 0.22, 8), violetSheen, [0, 0.04, -0.24], [-0.55, 0, 0]),
      this.makeMesh(new THREE.TorusGeometry(0.24, 0.032, 8, 16), violetSheen, [0, -0.14, 0.02], [Math.PI / 2, 0, 0], [1.08, 0.78, 1.0], false),
    );
    socket.add(group);
  }

  private attachRhinoBody(socket: THREE.Group, hasHindPads: boolean): void {
    const group = new THREE.Group();
    const stoneMain = this.createMat(0x6d747d, { surface: 'hide', roughness: 0.84, bumpScale: 0.16 });
    const stonePlate = this.createMat(0x9ca3af, { surface: 'stone', roughness: 0.82, bumpScale: 0.18 });
    const hornIvory = this.createMat(0xebe3d0, { roughness: 0.42 });

    group.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.34, 0.26, 8, 14), stoneMain, [0, 0.06, 0.02], [0, 0, 0], [1.06, 1.0, 0.74]),
      this.makeMesh(new THREE.SphereGeometry(0.32, 14, 10), stonePlate, [0, 0.12, 0.04], [0, 0, 0], [1.02, 0.85, 0.82]),
      this.makeMesh(new THREE.SphereGeometry(0.24, 12, 10), stonePlate, [-0.34, 0.28, 0.02], [0, 0, 0.2], [1.14, 0.86, 1.0]),
      this.makeMesh(new THREE.SphereGeometry(0.24, 12, 10), stonePlate, [0.34, 0.28, 0.02], [0, 0, -0.2], [1.14, 0.86, 1.0]),
      this.makeMesh(makeCurveTube([[-0.32, 0.36, 0.06], [-0.42, 0.54, 0.14], [-0.46, 0.7, 0.22]], 0.062, 8, 7), hornIvory, [0, 0, 0]),
      this.makeMesh(makeCurveTube([[0.32, 0.36, 0.06], [0.42, 0.54, 0.14], [0.46, 0.7, 0.22]], 0.062, 8, 7), hornIvory, [0, 0, 0]),
    );

    if (!hasHindPads) {
      group.add(this.makeMesh(new THREE.CapsuleGeometry(0.24, 0.22, 6, 10), stoneMain, [0, -0.22, 0], [0, 0, Math.PI / 2], [0.72, 1.0, 0.86]));
    }
    socket.add(group);
  }

  /** Singa Raja (socket_head): majestic layered organic golden-brown mane halo + feline ears. */
  private attachLionManeHead(socket: THREE.Group, hasSnout: boolean): void {
    const group = new THREE.Group();
    const maneGold = this.createMat(0x9a4b1f, { surface: 'fur', roughness: 0.86, bumpScale: 0.12 });
    const maneDark = this.createMat(0x6b2f12, { surface: 'fur', roughness: 0.9, bumpScale: 0.12 });
    const furTawny = this.createMat(0xd99b38, { surface: 'fur', roughness: 0.82 });

    group.add(
      this.makeMesh(new THREE.SphereGeometry(0.4, 16, 14), maneGold, [0, -0.2, -0.06], [0, 0, 0], [1.2, 1.14, 0.78]),
      this.makeMesh(new THREE.SphereGeometry(0.36, 14, 12), maneDark, [0, -0.24, -0.14], [0, 0.4, 0], [1.26, 1.18, 0.72]),
      this.makeMesh(new THREE.SphereGeometry(0.08, 10, 8), furTawny, [-0.21, 0.08, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
      this.makeMesh(new THREE.SphereGeometry(0.08, 10, 8), furTawny, [0.21, 0.08, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
    );
    if (!hasSnout) {
      group.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.1, 0.14, 6, 10), furTawny, [0, -0.24, 0.24], [Math.PI / 2, 0, 0]),
      );
    }
    socket.add(group);
  }

  /** Kuda Nil (socket_head): wide rounded slate-purple armored lower jaw & curved ivory tusks. */
  private attachHippoJaws(socket: THREE.Group, hasWolf: boolean): void {
    const group = new THREE.Group();
    const skin = this.createMat(0x6e5f75, { surface: 'hide', roughness: 0.74, bumpScale: 0.14 });
    const inner = this.createMat(0xd4b8c7, { roughness: 0.62 });
    const tusk = this.createMat(0xf5f0e1, { roughness: 0.32 });
    const zOff = hasWolf ? 0.26 : 0.18;

    group.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.15, 0.24, 6, 12), skin, [0, -0.26, zOff], [0, 0, Math.PI / 2], [0.85, 1.0, 1.15]),
      this.makeMesh(new THREE.SphereGeometry(0.14, 10, 8), inner, [0, -0.31, zOff + 0.04], [0, 0, 0], [1.35, 0.35, 0.95]),
      this.makeMesh(makeCurveTube([[-0.16, -0.28, zOff + 0.12], [-0.2, -0.18, zOff + 0.18], [-0.18, -0.06, zOff + 0.18]], 0.036, 8, 6), tusk, [0, 0, 0]),
      this.makeMesh(makeCurveTube([[0.16, -0.28, zOff + 0.12], [0.2, -0.18, zOff + 0.18], [0.18, -0.06, zOff + 0.18]], 0.036, 8, 6), tusk, [0, 0, 0]),
    );
    socket.add(group);
  }

  private attachBoarTusks(socket: THREE.Group, hasSnout: boolean): void {
    const group = new THREE.Group();
    const tuskIvory = this.createMat(0xf4ead5, { roughness: 0.34 });
    const jawFur = this.createMat(0x5c3e2c, { surface: 'hide', roughness: 0.86 });

    const sideX = hasSnout ? 0.21 : 0.14;
    const frontZ = hasSnout ? 0.36 : 0.22;
    const baseY = -0.3;

    group.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.08, 0.2, 6, 10), jawFur, [0, baseY - 0.02, frontZ - 0.08], [0, 0, Math.PI / 2]),
      this.makeMesh(makeCurveTube([[-sideX * 0.7, baseY, frontZ - 0.04], [-sideX * 1.15, baseY + 0.1, frontZ + 0.06], [-sideX * 1.0, baseY + 0.26, frontZ + 0.08]], 0.034, 8, 6), tuskIvory, [0, 0, 0]),
      this.makeMesh(makeCurveTube([[sideX * 0.7, baseY, frontZ - 0.04], [sideX * 1.15, baseY + 0.1, frontZ + 0.06], [sideX * 1.0, baseY + 0.26, frontZ + 0.08]], 0.034, 8, 6), tuskIvory, [0, 0, 0]),
    );
    socket.add(group);
  }

  private attachWolfHead(socket: THREE.Group, frosty = false): void {
    const group = new THREE.Group();
    const furGray = this.createMat(frosty ? 0xdbeafe : 0x6d7682, { surface: 'fur', roughness: 0.84 });
    const furLight = this.createMat(frosty ? 0xf8fafc : 0xcbd5e1, { surface: 'fur', roughness: 0.86 });
    const darkNose = this.createMat(0x1e242c, { roughness: 0.32 });
    const fangWhite = this.createMat(frosty ? 0xe0f2fe : 0xf8fafc, { roughness: 0.28 });
    const eyeCol = frosty ? 0x38bdf8 : 0xf59e0b;
    const eyeAmber = this.createMat(eyeCol, { emissive: eyeCol, emissiveIntensity: 0.75, roughness: 0.22 });

    group.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.2, 6, 10), furGray, [0, -0.22, 0.25], [Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.CapsuleGeometry(0.075, 0.18, 6, 10), furLight, [0, -0.29, 0.22], [Math.PI / 2, 0, 0], [1.0, 1.0, 0.65]),
      this.makeMesh(new THREE.SphereGeometry(0.052, 8, 8), darkNose, [0, -0.19, 0.42]),
      this.makeMesh(new THREE.ConeGeometry(0.028, 0.1, 6), fangWhite, [-0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.028, 0.1, 6), fangWhite, [0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.SphereGeometry(0.036, 8, 8), eyeAmber, [-0.11, -0.14, 0.24], [0, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.SphereGeometry(0.036, 8, 8), eyeAmber, [0.11, -0.14, 0.24], [0, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.088, 0.28, 8), furGray, [-0.15, 0.1, -0.02], [-0.1, 0, 0.22]),
      this.makeMesh(new THREE.ConeGeometry(0.088, 0.28, 8), furGray, [0.15, 0.1, -0.02], [-0.1, 0, -0.22]),
      this.makeMesh(new THREE.SphereGeometry(0.26, 12, 10), furLight, [0, -0.34, -0.12], [0, 0, 0], [1.22, 0.72, 0.85]),
    );
    socket.add(group);
  }

  private attachDeerAntlers(socket: THREE.Group, elevated: boolean): void {
    const group = new THREE.Group();
    const antlerMat = this.createMat(0xe0cfa9, { surface: 'bark', roughness: 0.72, bumpScale: 0.1 });
    const yLift = elevated ? 0.16 : 0.02;
    const xSpread = elevated ? 0.18 : 0.11;

    for (const side of [-1, 1] as const) {
      const branch = new THREE.Group();
      branch.position.set(side * xSpread, yLift, -0.02);
      branch.add(
        this.makeMesh(makeCurveTube([[0, 0, 0], [side * 0.16, 0.28, -0.02], [side * 0.3, 0.62, 0.04], [side * 0.36, 0.84, 0.08]], 0.034, 10, 7), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.14, 0.26, 0], [side * 0.22, 0.38, 0.22]], 0.024, 6, 6), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.26, 0.48, 0.02], [side * 0.48, 0.56, -0.08]], 0.022, 6, 6), antlerMat, [0, 0, 0]),
      );
      group.add(branch);
    }
    socket.add(group);
  }

  private attachTurtleShell(socket: THREE.Group): void {
    const group = new THREE.Group();
    const shellRimMat = this.createMat(0xa59b7c, { surface: 'stone', roughness: 0.82, bumpScale: 0.14 });
    const shellStoneMat = this.createMat(0x556b52, { surface: 'scales', roughness: 0.72, bumpScale: 0.18 });
    const ridgeMat = this.createMat(0x7d8476, { surface: 'stone', roughness: 0.86, bumpScale: 0.18 });

    group.add(
      this.makeMesh(new THREE.CylinderGeometry(0.56, 0.6, 0.14, 14), shellRimMat, [0, -0.06, -0.14], [Math.PI / 2, 0, 0], [0.95, 1.0, 1.18]),
      this.makeMesh(new THREE.SphereGeometry(0.54, 16, 12), shellStoneMat, [0, -0.06, -0.18], [0, 0, 0], [0.96, 1.16, 0.68]),
      this.makeMesh(new THREE.ConeGeometry(0.14, 0.26, 8), ridgeMat, [0, 0.16, -0.5], [-Math.PI / 2 + 0.15, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.15, 0.28, 8), ridgeMat, [0, -0.12, -0.53], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.12, 0.24, 8), ridgeMat, [0, -0.38, -0.47], [-Math.PI / 2 - 0.2, 0, 0]),
    );
    socket.add(group);
  }

  private attachShellGuardAura(socket: THREE.Group): THREE.Mesh {
    const auraMat = this.createMat(0x4ade80, {
      emissive: 0x22c55e,
      emissiveIntensity: 0.6,
      transparent: true,
      opacity: 0.34,
      roughness: 0.2,
      side: THREE.DoubleSide,
    });
    const dome = this.makeMesh(new THREE.SphereGeometry(1.18, 18, 14), auraMat, [0, -0.02, 0], [0, 0, 0], [1, 1.05, 1], false);
    dome.visible = false;
    socket.add(dome);
    return dome;
  }

  private attachEagleWings(
    socket: THREE.Group,
    hasTurtleShell: boolean,
    lowerTier: boolean,
    frosty = false,
  ): [THREE.Group, THREE.Group] {
    const wingDark = this.createMat(frosty ? 0xbce3f7 : 0x6c462b, { surface: 'feathers', roughness: frosty ? 0.48 : 0.76, bumpScale: 0.1 });
    const wingTip = this.createMat(frosty ? 0x0284c7 : 0x3f2616, { surface: 'feathers', roughness: frosty ? 0.36 : 0.8, emissive: frosty ? 0x0369a1 : 0x000000, emissiveIntensity: frosty ? 0.25 : 0, bumpScale: 0.1 });
    const wingCream = this.createMat(frosty ? 0xf8fafc : 0xf0dfc2, { surface: 'feathers', roughness: 0.72, bumpScale: 0.08 });

    const rootX = hasTurtleShell ? 0.56 : 0.24;
    const rootZ = hasTurtleShell ? -0.2 : -0.08;
    const rootY = lowerTier ? -0.12 : 0.08;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * rootX, rootY, rootZ);
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.42, 12, 8), wingDark, [side * 0.38, 0.04, -0.04], [0.08, -side * 0.16, side * 0.12], [1.05, 0.18, 0.56]),
        this.makeMesh(new THREE.SphereGeometry(0.32, 10, 8), wingCream, [side * 0.34, 0.08, 0.05], [0.08, -side * 0.16, side * 0.12], [1.0, 0.16, 0.34]),
        this.makeMesh(new THREE.SphereGeometry(0.44, 12, 8), wingTip, [side * 1.04, 0.1, -0.14], [0.06, -side * 0.28, side * 0.05], [1.02, 0.14, 0.44]),
        this.makeMesh(new THREE.CapsuleGeometry(0.06, 0.34, 4, 8), wingTip, [side * 1.48, 0.12, -0.24], [0.05, -side * 0.36, Math.PI / 2 - side * 0.08], [0.55, 1, 1]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildWing(-1), buildWing(1)];
  }

  /** Burung Hantu (socket_back): broad organic mottled owl wings (layered cleanly below eagle wings if both active). */
  private attachOwlWings(
    socket: THREE.Group,
    hasTurtleShell: boolean,
    hasEagleWings: boolean,
  ): [THREE.Group, THREE.Group] {
    const featherMain = this.createMat(0x7d6552, { surface: 'feathers', roughness: 0.8, bumpScale: 0.1 });
    const featherCream = this.createMat(0xf4e3c1, { surface: 'feathers', roughness: 0.78, bumpScale: 0.08 });
    const featherDark = this.createMat(0x4b3b30, { surface: 'feathers', roughness: 0.84, bumpScale: 0.1 });

    const rootX = hasTurtleShell ? 0.56 : 0.24;
    const rootZ = hasTurtleShell ? -0.24 : -0.1;
    const rootY = hasEagleWings ? -0.18 : 0.06;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * rootX, rootY, rootZ);
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.4, 12, 8), featherMain, [side * 0.36, 0.02, -0.04], [0.06, -side * 0.14, side * 0.08], [1.0, 0.17, 0.62]),
        this.makeMesh(new THREE.SphereGeometry(0.3, 10, 8), featherCream, [side * 0.34, 0.06, 0.05], [0.06, -side * 0.14, side * 0.08], [0.95, 0.15, 0.42]),
        this.makeMesh(new THREE.SphereGeometry(0.38, 12, 8), featherDark, [side * 0.96, 0.06, -0.14], [0.04, -side * 0.24, side * 0.02], [1.0, 0.13, 0.5]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildWing(-1), buildWing(1)];
  }

  /** Gorila Punggung Perak (socket_arms): massive organic silverback knuckle-walker arms. */
  private attachGorillaArms(socket: THREE.Group): [THREE.Group, THREE.Group] {
    const furBlack = this.createMat(0x262930, { surface: 'fur', roughness: 0.86, bumpScale: 0.1 });
    const silverBack = this.createMat(0xcfd6de, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
    const knuckleDark = this.createMat(0x16181e, { surface: 'hide', roughness: 0.68, bumpScale: 0.1 });

    const buildArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.46, 0.06, 0.02);
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.26, 12, 10), silverBack, [side * 0.06, 0.02, -0.04], [0, 0, 0], [1.14, 1.04, 1.14]),
        this.makeMesh(new THREE.CapsuleGeometry(0.16, 0.28, 6, 12), furBlack, [side * 0.08, -0.24, 0.02]),
        this.makeMesh(new THREE.CapsuleGeometry(0.18, 0.28, 6, 12), knuckleDark, [side * 0.08, -0.58, 0.05]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildArm(-1), buildArm(1)];
  }

  private attachBearArms(socket: THREE.Group, hasHeavier: boolean, frosty = false): [THREE.Group, THREE.Group] {
    const furBrown = this.createMat(frosty ? 0xeef6fc : 0x5d3d28, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
    const furTan = this.createMat(frosty ? 0xbae6fd : 0x8c6244, { surface: 'fur', roughness: 0.76, bumpScale: 0.1 });
    const clawBone = this.createMat(frosty ? 0x38bdf8 : 0xf1eadb, { roughness: 0.24, emissive: frosty ? 0x0284c7 : 0x000000, emissiveIntensity: frosty ? 0.35 : 0 });

    const buildBearArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * (hasHeavier ? 0.48 : 0.42), 0.04, 0);
      if (!hasHeavier) {
        pivot.add(
          this.makeMesh(new THREE.SphereGeometry(0.22, 12, 10), furBrown, [side * 0.04, -0.02, 0], [0, 0, 0], [1.1, 1.0, 1.1]),
          this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.24, 6, 12), furBrown, [side * 0.04, -0.22, 0]),
          this.makeMesh(new THREE.CapsuleGeometry(0.155, 0.22, 6, 12), furTan, [side * 0.05, -0.5, 0.04]),
        );
      }
      pivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.042, 0.28, 7), clawBone, [side * 0.06 - 0.09, -0.72, 0.16], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.046, 0.32, 7), clawBone, [side * 0.06, -0.74, 0.19], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.042, 0.28, 7), clawBone, [side * 0.06 + 0.09, -0.72, 0.16], [Math.PI * 0.72, 0, 0]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildBearArm(-1), buildBearArm(1)];
  }

  /** Harimau Rimba (socket_arms): sleek organic striped feline forelimbs with razor claws. */
  private attachTigerArms(socket: THREE.Group, hasHeavierArms: boolean): [THREE.Group, THREE.Group] {
    const orange = this.createMat(0xe67a22, { surface: 'tiger', roughness: 0.78, bumpScale: 0.09 });
    const stripe = this.createMat(0x1e1b18, { surface: 'fur', roughness: 0.85 });
    const claw = this.createMat(0xf8fafc, { roughness: 0.26 });

    const buildTigerArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * (hasHeavierArms ? 0.46 : 0.4), 0.04, 0);
      if (!hasHeavierArms) {
        pivot.add(
          this.makeMesh(new THREE.CapsuleGeometry(0.12, 0.22, 6, 12), orange, [side * 0.03, -0.18, 0]),
          this.makeMesh(new THREE.TorusGeometry(0.122, 0.025, 6, 12), stripe, [side * 0.03, -0.18, 0], [Math.PI / 2, 0, 0]),
          this.makeMesh(new THREE.CapsuleGeometry(0.125, 0.22, 6, 12), orange, [side * 0.04, -0.48, 0.03]),
          this.makeMesh(new THREE.TorusGeometry(0.128, 0.025, 6, 12), stripe, [side * 0.04, -0.44, 0.03], [Math.PI / 2, 0, 0]),
        );
      }
      pivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.036, 0.24, 7), claw, [side * 0.05 - 0.07, -0.66, 0.14], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.038, 0.26, 7), claw, [side * 0.05 + 0.07, -0.66, 0.14], [Math.PI * 0.72, 0, 0]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildTigerArm(-1), buildTigerArm(1)];
  }

  private attachScorpionTail(socket: THREE.Group, hasTurtleShell: boolean): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.02, hasTurtleShell ? -0.22 : -0.04);

    const chitinMain = this.createMat(0x5c2224, { surface: 'chitin', roughness: 0.34, metalness: 0.18, bumpScale: 0.12 });
    const chitinDark = this.createMat(0x3b1418, { surface: 'chitin', roughness: 0.3, metalness: 0.2, bumpScale: 0.12 });
    const accentOrange = this.createMat(0xe6882e, { surface: 'chitin', roughness: 0.32, metalness: 0.15 });
    const venomGlow = this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.95, roughness: 0.2 });

    pivot.add(
      this.makeMesh(
        makeCurveTube([[0, 0.04, 0], [0, 0.38, -0.36], [0, 0.92, -0.44], [0, 1.38, -0.2], [0, 1.54, 0.26]], 0.105, 18, 10),
        chitinMain,
        [0, 0, 0],
      ),
      this.makeMesh(new THREE.TorusGeometry(0.115, 0.025, 6, 12), chitinDark, [0, 0.42, -0.37], [Math.PI / 2 + 0.25, 0, 0]),
      this.makeMesh(new THREE.TorusGeometry(0.11, 0.025, 6, 12), chitinDark, [0, 0.88, -0.44], [Math.PI / 2 - 0.1, 0, 0]),
      this.makeMesh(new THREE.TorusGeometry(0.105, 0.025, 6, 12), accentOrange, [0, 1.32, -0.24], [Math.PI / 2 - 0.65, 0, 0]),
      this.makeMesh(new THREE.SphereGeometry(0.145, 12, 10), accentOrange, [0, 1.54, 0.26], [0, 0, 0], [0.95, 0.95, 1.18]),
      this.makeMesh(new THREE.ConeGeometry(0.072, 0.36, 8), venomGlow, [0, 1.48, 0.52], [Math.PI / 2 + 0.35, 0, 0]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachCrocodileTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.18 : -0.06) - idx * 0.08, -0.08);
    const olive = this.createMat(0x3b5c36, { surface: 'scales', roughness: 0.46, bumpScale: 0.14 });
    const ridge = this.createMat(0x243b22, { surface: 'scales', roughness: 0.52, bumpScale: 0.14 });

    pivot.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.15, 0.52, 6, 12), olive, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.1, 1.0, 0.72]),
      this.makeMesh(new THREE.ConeGeometry(0.14, 1.25, 10), ridge, [0, -0.09, -1.24], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.065, 0.16, 7), ridge, [0, 0.12, -0.38]),
      this.makeMesh(new THREE.ConeGeometry(0.055, 0.15, 7), ridge, [0, 0.06, -0.84]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachKomodoTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.2 : -0.08) - idx * 0.08, -0.08);
    const scale = this.createMat(0x5d5743, { surface: 'scales', roughness: 0.5, bumpScale: 0.15 });
    const crest = this.createMat(0xd97706, { roughness: 0.45 });

    pivot.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.145, 0.54, 6, 12), scale, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.05, 1.0, 0.82]),
      this.makeMesh(new THREE.ConeGeometry(0.15, 1.08, 10), scale, [0, -0.1, -1.16], [-Math.PI / 2 + 0.06, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.065, 0.18, 7), crest, [0, 0.13, -0.34]),
      this.makeMesh(new THREE.ConeGeometry(0.055, 0.16, 7), crest, [0, 0.06, -0.78]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachCobraTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.22 : -0.1) - idx * 0.08, hasScorpion ? -0.14 : -0.04);

    const scaleGreen = this.createMat(0x265c3a, { surface: 'scales', roughness: 0.4, bumpScale: 0.14 });
    const stripeNeon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.35, roughness: 0.35 });

    pivot.add(
      this.makeMesh(
        makeCurveTube([[0, -0.02, 0], [0.08, -0.14, -0.45], [-0.08, -0.22, -1.0], [0.06, -0.26, -1.55]], 0.11, 16, 10),
        scaleGreen,
        [0, 0, 0],
      ),
      this.makeMesh(new THREE.TorusGeometry(0.112, 0.02, 6, 12), stripeNeon, [0.06, -0.16, -0.58], [0, 0.2, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.42, 8), scaleGreen, [0.06, -0.27, -1.72], [-Math.PI / 2, 0.15, 0]),
    );
    socket.add(pivot);
    return pivot;
  }

  /** Rubah Hutan / Rubah Arktik (socket_tail): big fluffy russet-orange or icy-white brush tail. */
  private attachFoxTail(socket: THREE.Group, hasScorpion: boolean, idx: number, frosty = false): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.16 : -0.04) - idx * 0.08, -0.06);
    const orange = this.createMat(frosty ? 0xeef6fc : 0xd96827, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
    const whiteTip = this.createMat(frosty ? 0x7dd3fc : 0xfaf0e6, { surface: 'fur', roughness: 0.72, emissive: frosty ? 0x0284c7 : 0x000000, emissiveIntensity: frosty ? 0.25 : 0, bumpScale: 0.08 });

    pivot.add(
      this.makeMesh(new THREE.SphereGeometry(0.22, 14, 12), orange, [0, 0.02, -0.34], [0.1, 0, 0], [0.95, 0.9, 1.75]),
      this.makeMesh(new THREE.ConeGeometry(0.17, 0.46, 10), whiteTip, [0, 0.04, -0.82], [-Math.PI / 2 + 0.1, 0, 0]),
    );
    socket.add(pivot);
    return pivot;
  }
}
