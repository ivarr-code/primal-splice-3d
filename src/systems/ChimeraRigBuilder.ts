import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';
import type { SocketName } from '../core/AssetFactory';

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

/**
 * Builds and cleanly disposes modular 3D low-poly Chimera attachments
 * across the Player's 5 mutation sockets for all 20 playable species,
 * enforcing anti-clipping offsets whenever multiple species share a socket.
 */
export class ChimeraRigBuilder {
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.Material[] = [];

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
    const hasBoar = activeSet.has('boar');
    const hasHippo = activeSet.has('hippo');
    const hasLion = activeSet.has('lion');

    const hasTurtle = activeSet.has('turtle');
    const hasEagle = activeSet.has('eagle');
    const hasOwl = activeSet.has('owl');

    const hasBear = activeSet.has('bear');
    const hasTiger = activeSet.has('tiger');
    const hasGorilla = activeSet.has('gorilla');

    const hasScorpion = activeSet.has('scorpion');
    const hasCobra = activeSet.has('cobra');
    const hasFox = activeSet.has('fox');
    const hasCrocodile = activeSet.has('crocodile');
    const hasKomodo = activeSet.has('komodo');

    const hasAnyTail = hasScorpion || hasCobra || hasFox || hasCrocodile || hasKomodo;
    const hasAnyHead = hasDeer || hasWolf || hasBoar || hasHippo || hasLion;
    const hasSnout = hasWolf || hasHippo;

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
      this.attachLionManeHead(sockets.socket_head, hasWolf || hasHippo);
    }
    if (hasWolf) {
      this.attachWolfHead(sockets.socket_head);
    }
    if (hasHippo) {
      this.attachHippoJaws(sockets.socket_head, hasWolf);
    }
    if (hasDeer) {
      this.attachDeerAntlers(sockets.socket_head, hasWolf || hasLion);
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
      handles.wings.push(this.attachEagleWings(sockets.socket_back, hasTurtle, false));
    }
    if (hasOwl) {
      handles.wings.push(this.attachOwlWings(sockets.socket_back, hasTurtle, hasEagle));
    }

    // --- socket_arms (priority order: Gorilla/Bear/Tiger cleanly offset if combined) ---
    if (hasGorilla) {
      handles.arms.push(this.attachGorillaArms(sockets.socket_arms));
    }
    if (hasBear) {
      handles.arms.push(this.attachBearArms(sockets.socket_arms, hasGorilla));
    }
    if (hasTiger) {
      handles.arms.push(this.attachTigerArms(sockets.socket_arms, hasBear || hasGorilla));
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
      handles.swayTails.push(this.attachFoxTail(sockets.socket_tail, hasScorpion, tailSlotIndex++));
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
    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    for (let i = 0; i < this.ownedMaterials.length; i++) {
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
      roughness?: number;
      metalness?: number;
      emissive?: number;
      emissiveIntensity?: number;
      transparent?: boolean;
      opacity?: number;
      side?: THREE.Side;
    } = {},
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color,
      flatShading: true,
      roughness: options.roughness ?? 0.82,
      metalness: options.metalness ?? 0.05,
      emissive: options.emissive ?? 0x000000,
      emissiveIntensity: options.emissiveIntensity ?? 0,
      transparent: options.transparent ?? false,
      opacity: options.opacity ?? 1,
      side: options.side ?? THREE.FrontSide,
    });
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
    const furMain = this.createMat(0xe7d6bd, { roughness: 0.85 });
    const furLight = this.createMat(0xfaf5ec, { roughness: 0.88 });
    const innerPink = this.createMat(0xe8a5ad, { roughness: 0.78 });

    if (!hasHeavyChest) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.46, 0.44, 0.39), furLight, [0, 0.04, 0.02]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.18, 0), furMain, [-0.26, 0.24, 0.02], [0, 0, 0.2], [1, 0.75, 0.9]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.18, 0), furMain, [0.26, 0.24, 0.02], [0, 0, -0.2], [1, 0.75, 0.9]),
      );
    }

    group.add(
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furMain, [-0.25, -0.44, -0.05], [0.2, 0, 0.15], [0.85, 1.15, 1.1]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furMain, [0.25, -0.44, -0.05], [0.2, 0, -0.15], [0.85, 1.15, 1.1]),
    );

    const tailY = hasTailMutation ? -0.42 : -0.28;
    group.add(this.makeMesh(new THREE.IcosahedronGeometry(0.2, 0), furLight, [0, tailY, -0.27]));

    const earZ = hasHeadMutation ? -0.18 : -0.06;
    const earTiltX = hasHeadMutation ? -0.52 : -0.26;
    const earSpread = hasHeadMutation ? 0.19 : 0.12;
    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.1, 0.56, 0.08), furMain, [-earSpread, 0.88, earZ], [earTiltX, 0, 0.22]),
      this.makeMesh(new THREE.BoxGeometry(0.05, 0.42, 0.04), innerPink, [-earSpread, 0.88, earZ + 0.03], [earTiltX, 0, 0.22], [1, 1, 1], false),
      this.makeMesh(new THREE.BoxGeometry(0.1, 0.56, 0.08), furMain, [earSpread, 0.88, earZ], [earTiltX, 0, -0.22]),
      this.makeMesh(new THREE.BoxGeometry(0.05, 0.42, 0.04), innerPink, [earSpread, 0.88, earZ + 0.03], [earTiltX, 0, -0.22], [1, 1, 1], false),
    );
    socket.add(group);
  }

  /** Katak Rawa (socket_body): sleek emerald amphibious chest trim + springy webbed hind-leg pads. */
  private attachFrogBody(socket: THREE.Group, hasHeavyChest: boolean, hasRabbit: boolean): void {
    const group = new THREE.Group();
    const greenMain = this.createMat(0x4ca64c, { roughness: 0.52 });
    const limeGlow = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.22, roughness: 0.45 });

    if (!hasHeavyChest) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.56, 0.48, 0.38), greenMain, [0, 0.04, 0.01]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.2, 0), limeGlow, [0, 0.24, 0.18], [0, 0, 0], [1.2, 0.72, 0.7]),
      );
    }

    const hipX = hasRabbit ? 0.32 : 0.24;
    group.add(
      this.makeMesh(new THREE.DodecahedronGeometry(0.22, 0), greenMain, [-hipX, -0.4, -0.02], [0.15, 0, 0.2], [0.95, 1.2, 1.1]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.22, 0), greenMain, [hipX, -0.4, -0.02], [0.15, 0, -0.2], [0.95, 1.2, 1.1]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.06, 0.26), limeGlow, [-hipX, -0.58, 0.08]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.06, 0.26), limeGlow, [hipX, -0.58, 0.08]),
    );
    socket.add(group);
  }

  /** Macan Kumbang (socket_body): sleek obsidian feline body armor + glowing violet shadow dorsal crests. */
  private attachPantherBody(socket: THREE.Group, hasRhino: boolean): void {
    const group = new THREE.Group();
    const obsidian = this.createMat(0x181a26, { roughness: 0.48, metalness: 0.18 });
    const violetSheen = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.38, roughness: 0.35 });

    if (!hasRhino) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.62, 0.56, 0.4), obsidian, [0, 0.05, 0.01]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.2, 0), obsidian, [-0.32, 0.26, 0.02], [0, 0, 0.2], [1.05, 0.8, 0.95]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.2, 0), obsidian, [0.32, 0.26, 0.02], [0, 0, -0.2], [1.05, 0.8, 0.95]),
      );
    }
    // Sleek shadow-stalker spine & shoulder chevrons
    group.add(
      this.makeMesh(new THREE.ConeGeometry(0.08, 0.24, 4), violetSheen, [0, 0.28, -0.22], [-0.55, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.07, 0.22, 4), violetSheen, [0, 0.04, -0.24], [-0.55, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.46, 0.06, 0.44), violetSheen, [0, -0.14, 0.02], [0, 0, 0], [1, 1, 1], false),
    );
    socket.add(group);
  }

  private attachRhinoBody(socket: THREE.Group, hasHindPads: boolean): void {
    const group = new THREE.Group();
    const stoneMain = this.createMat(0x6d747d, { roughness: 0.9 });
    const stonePlate = this.createMat(0x9ca3af, { roughness: 0.86 });
    const hornIvory = this.createMat(0xebe3d0, { roughness: 0.55 });

    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.68, 0.52, 0.44), stoneMain, [0, 0.06, 0.02]),
      this.makeMesh(new THREE.BoxGeometry(0.56, 0.36, 0.48), stonePlate, [0, 0.12, 0.04]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), stonePlate, [-0.34, 0.28, 0.02], [0, 0, 0.2], [1.15, 0.85, 1.0]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), stonePlate, [0.34, 0.28, 0.02], [0, 0, -0.2], [1.15, 0.85, 1.0]),
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.36, 5), hornIvory, [-0.36, 0.48, 0.1], [0.42, 0, 0.34]),
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.36, 5), hornIvory, [0.36, 0.48, 0.1], [0.42, 0, -0.34]),
    );

    if (!hasHindPads) {
      group.add(this.makeMesh(new THREE.BoxGeometry(0.66, 0.2, 0.4), stoneMain, [0, -0.22, 0]));
    }
    socket.add(group);
  }

  /** Singa Raja (socket_head): majestic layered golden-brown mane halo + feline ears. */
  private attachLionManeHead(socket: THREE.Group, hasSnout: boolean): void {
    const group = new THREE.Group();
    const maneGold = this.createMat(0x9a4b1f, { roughness: 0.86 });
    const maneDark = this.createMat(0x6b2f12, { roughness: 0.9 });
    const furTawny = this.createMat(0xd99b38, { roughness: 0.82 });

    // Layered majestic lion mane ringing the head/neck cleanly
    group.add(
      this.makeMesh(new THREE.DodecahedronGeometry(0.42, 0), maneGold, [0, -0.2, -0.06], [0, 0, 0], [1.22, 1.15, 0.78]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.38, 0), maneDark, [0, -0.24, -0.14], [0, 0.4, 0], [1.28, 1.18, 0.72]),
      // Rounded feline ears atop crown
      this.makeMesh(new THREE.BoxGeometry(0.12, 0.14, 0.08), furTawny, [-0.22, 0.08, 0.04]),
      this.makeMesh(new THREE.BoxGeometry(0.12, 0.14, 0.08), furTawny, [0.22, 0.08, 0.04]),
    );
    if (!hasSnout) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.24, 0.16, 0.24), furTawny, [0, -0.24, 0.24]),
      );
    }
    socket.add(group);
  }

  /** Kuda Nil (socket_head): wide slate-purple armored lower jaw & heavy ivory tusks. */
  private attachHippoJaws(socket: THREE.Group, hasWolf: boolean): void {
    const group = new THREE.Group();
    const skin = this.createMat(0x6e5f75, { roughness: 0.78 });
    const inner = this.createMat(0xd4b8c7, { roughness: 0.7 });
    const tusk = this.createMat(0xf5f0e1, { roughness: 0.4 });
    const zOff = hasWolf ? 0.26 : 0.18;

    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.46, 0.22, 0.34), skin, [0, -0.26, zOff]),
      this.makeMesh(new THREE.BoxGeometry(0.38, 0.08, 0.26), inner, [0, -0.32, zOff + 0.04]),
      this.makeMesh(new THREE.ConeGeometry(0.055, 0.24, 5), tusk, [-0.18, -0.18, zOff + 0.16], [0.22, 0, 0.25]),
      this.makeMesh(new THREE.ConeGeometry(0.055, 0.24, 5), tusk, [0.18, -0.18, zOff + 0.16], [0.22, 0, -0.25]),
    );
    socket.add(group);
  }

  private attachBoarTusks(socket: THREE.Group, hasSnout: boolean): void {
    const group = new THREE.Group();
    const tuskIvory = this.createMat(0xf4ead5, { roughness: 0.4 });
    const jawFur = this.createMat(0x5c3e2c, { roughness: 0.88 });

    const sideX = hasSnout ? 0.22 : 0.14;
    const frontZ = hasSnout ? 0.36 : 0.22;
    const baseY = -0.3;

    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.32, 0.12, 0.18), jawFur, [0, baseY - 0.02, frontZ - 0.08]),
      this.makeMesh(new THREE.ConeGeometry(0.048, 0.32, 5), tuskIvory, [-sideX, baseY + 0.08, frontZ], [0.42, 0, 0.48]),
      this.makeMesh(new THREE.ConeGeometry(0.048, 0.32, 5), tuskIvory, [sideX, baseY + 0.08, frontZ], [0.42, 0, -0.48]),
    );
    socket.add(group);
  }

  private attachWolfHead(socket: THREE.Group): void {
    const group = new THREE.Group();
    const furGray = this.createMat(0x6d7682, { roughness: 0.85 });
    const furLight = this.createMat(0xcbd5e1, { roughness: 0.86 });
    const darkNose = this.createMat(0x1e242c, { roughness: 0.5 });
    const fangWhite = this.createMat(0xf8fafc, { roughness: 0.35 });
    const eyeAmber = this.createMat(0xf59e0b, { emissive: 0xf59e0b, emissiveIntensity: 0.65 });

    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.24, 0.18, 0.34), furGray, [0, -0.22, 0.26]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.08, 0.26), furLight, [0, -0.3, 0.23]),
      this.makeMesh(new THREE.BoxGeometry(0.09, 0.07, 0.08), darkNose, [0, -0.19, 0.43]),
      this.makeMesh(new THREE.ConeGeometry(0.03, 0.1, 4), fangWhite, [-0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.03, 0.1, 4), fangWhite, [0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.BoxGeometry(0.06, 0.045, 0.05), eyeAmber, [-0.11, -0.14, 0.24], [0, 0, -0.15], [1, 1, 1], false),
      this.makeMesh(new THREE.BoxGeometry(0.06, 0.045, 0.05), eyeAmber, [0.11, -0.14, 0.24], [0, 0, 0.15], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.095, 0.28, 4), furGray, [-0.15, 0.1, -0.02], [-0.1, 0, 0.22]),
      this.makeMesh(new THREE.ConeGeometry(0.095, 0.28, 4), furGray, [0.15, 0.1, -0.02], [-0.1, 0, -0.22]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.27, 0), furLight, [0, -0.34, -0.12], [0, 0, 0], [1.22, 0.72, 0.85]),
    );
    socket.add(group);
  }

  private attachDeerAntlers(socket: THREE.Group, elevated: boolean): void {
    const group = new THREE.Group();
    const antlerMat = this.createMat(0xe0cfa9, { roughness: 0.76 });
    const yLift = elevated ? 0.16 : 0.02;
    const xSpread = elevated ? 0.2 : 0.12;

    for (const side of [-1, 1] as const) {
      const branch = new THREE.Group();
      branch.position.set(side * xSpread, yLift, -0.02);
      branch.add(
        this.makeMesh(new THREE.CylinderGeometry(0.032, 0.048, 0.62, 5), antlerMat, [side * 0.1, 0.24, 0], [-0.12, 0, -side * 0.42]),
        this.makeMesh(new THREE.CylinderGeometry(0.024, 0.034, 0.44, 5), antlerMat, [side * 0.28, 0.56, 0.04], [0.18, 0, -side * 0.18]),
        this.makeMesh(new THREE.CylinderGeometry(0.02, 0.03, 0.3, 5), antlerMat, [side * 0.16, 0.32, 0.14], [0.72, 0, -side * 0.25]),
        this.makeMesh(new THREE.CylinderGeometry(0.018, 0.028, 0.32, 5), antlerMat, [side * 0.38, 0.46, -0.04], [-0.22, 0, -side * 0.72]),
      );
      group.add(branch);
    }
    socket.add(group);
  }

  private attachTurtleShell(socket: THREE.Group): void {
    const group = new THREE.Group();
    const shellRimMat = this.createMat(0xa59b7c, { roughness: 0.85 });
    const shellStoneMat = this.createMat(0x556b52, { roughness: 0.88 });
    const ridgeMat = this.createMat(0x7d8476, { roughness: 0.9 });

    group.add(
      this.makeMesh(new THREE.CylinderGeometry(0.56, 0.6, 0.14, 6), shellRimMat, [0, -0.06, -0.14], [Math.PI / 2, 0, 0], [0.95, 1.0, 1.18]),
      this.makeMesh(new THREE.CylinderGeometry(0.36, 0.55, 0.36, 6), shellStoneMat, [0, -0.06, -0.28], [Math.PI / 2, 0, 0], [0.92, 1.0, 1.14]),
      this.makeMesh(new THREE.ConeGeometry(0.15, 0.28, 5), ridgeMat, [0, 0.16, -0.48], [-Math.PI / 2 + 0.15, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.16, 0.3, 5), ridgeMat, [0, -0.12, -0.5], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.13, 0.24, 5), ridgeMat, [0, -0.38, -0.45], [-Math.PI / 2 - 0.2, 0, 0]),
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
    const dome = this.makeMesh(new THREE.IcosahedronGeometry(1.18, 1), auraMat, [0, -0.02, 0], [0, 0, 0], [1, 1.05, 1], false);
    dome.visible = false;
    socket.add(dome);
    return dome;
  }

  private attachEagleWings(
    socket: THREE.Group,
    hasTurtleShell: boolean,
    lowerTier: boolean,
  ): [THREE.Group, THREE.Group] {
    const wingDark = this.createMat(0x6c462b, { roughness: 0.82 });
    const wingTip = this.createMat(0x3f2616, { roughness: 0.86 });
    const wingCream = this.createMat(0xf0dfc2, { roughness: 0.8 });

    const rootX = hasTurtleShell ? 0.56 : 0.24;
    const rootZ = hasTurtleShell ? -0.2 : -0.08;
    const rootY = lowerTier ? -0.12 : 0.08;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * rootX, rootY, rootZ);
      pivot.add(
        this.makeMesh(new THREE.BoxGeometry(0.76, 0.11, 0.42), wingDark, [side * 0.38, 0.04, -0.04], [0.08, -side * 0.16, side * 0.12]),
        this.makeMesh(new THREE.BoxGeometry(0.6, 0.08, 0.2), wingCream, [side * 0.34, 0.09, 0.06], [0.08, -side * 0.16, side * 0.12]),
        this.makeMesh(new THREE.BoxGeometry(0.78, 0.08, 0.34), wingTip, [side * 1.04, 0.1, -0.14], [0.06, -side * 0.28, side * 0.05]),
        this.makeMesh(new THREE.BoxGeometry(0.45, 0.06, 0.18), wingTip, [side * 1.48, 0.12, -0.24], [0.05, -side * 0.36, -side * 0.05]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildWing(-1), buildWing(1)];
  }

  /** Burung Hantu (socket_back): broad nocturnal mottled owl wings (layered cleanly below eagle wings if both active). */
  private attachOwlWings(
    socket: THREE.Group,
    hasTurtleShell: boolean,
    hasEagleWings: boolean,
  ): [THREE.Group, THREE.Group] {
    const featherMain = this.createMat(0x7d6552, { roughness: 0.86 });
    const featherCream = this.createMat(0xf4e3c1, { roughness: 0.82 });
    const featherDark = this.createMat(0x4b3b30, { roughness: 0.88 });

    const rootX = hasTurtleShell ? 0.56 : 0.24;
    const rootZ = hasTurtleShell ? -0.24 : -0.1;
    const rootY = hasEagleWings ? -0.18 : 0.06;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * rootX, rootY, rootZ);
      pivot.add(
        this.makeMesh(new THREE.BoxGeometry(0.7, 0.1, 0.46), featherMain, [side * 0.36, 0.02, -0.04], [0.06, -side * 0.14, side * 0.08]),
        this.makeMesh(new THREE.BoxGeometry(0.54, 0.08, 0.24), featherCream, [side * 0.34, 0.07, 0.06], [0.06, -side * 0.14, side * 0.08]),
        this.makeMesh(new THREE.BoxGeometry(0.68, 0.08, 0.38), featherDark, [side * 0.98, 0.06, -0.14], [0.04, -side * 0.24, side * 0.02]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildWing(-1), buildWing(1)];
  }

  /** Gorila Punggung Perak (socket_arms): massive charcoal knuckle-walker arms + silver shoulder mantle. */
  private attachGorillaArms(socket: THREE.Group): [THREE.Group, THREE.Group] {
    const furBlack = this.createMat(0x262930, { roughness: 0.88 });
    const silverBack = this.createMat(0xcfd6de, { roughness: 0.84 });
    const knuckleDark = this.createMat(0x16181e, { roughness: 0.72 });

    const buildArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.46, 0.06, 0.02);
      pivot.add(
        this.makeMesh(new THREE.DodecahedronGeometry(0.28, 0), silverBack, [side * 0.06, 0.02, -0.04], [0, 0, 0], [1.15, 1.05, 1.15]),
        this.makeMesh(new THREE.BoxGeometry(0.32, 0.42, 0.32), furBlack, [side * 0.08, -0.24, 0.02]),
        this.makeMesh(new THREE.BoxGeometry(0.36, 0.42, 0.36), knuckleDark, [side * 0.08, -0.58, 0.05]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildArm(-1), buildArm(1)];
  }

  private attachBearArms(socket: THREE.Group, hasGorilla: boolean): [THREE.Group, THREE.Group] {
    const furBrown = this.createMat(0x5d3d28, { roughness: 0.88 });
    const furTan = this.createMat(0x8c6244, { roughness: 0.86 });
    const clawBone = this.createMat(0xf1eadb, { roughness: 0.42 });

    const buildBearArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * (hasGorilla ? 0.48 : 0.42), 0.04, 0);
      if (!hasGorilla) {
        pivot.add(
          this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furBrown, [side * 0.04, -0.02, 0], [0, 0, 0], [1.1, 1.0, 1.1]),
          this.makeMesh(new THREE.BoxGeometry(0.28, 0.36, 0.28), furBrown, [side * 0.04, -0.22, 0]),
          this.makeMesh(new THREE.BoxGeometry(0.32, 0.34, 0.32), furTan, [side * 0.05, -0.5, 0.04]),
        );
      }
      // Always show prominent grizzly claws cleanly at wrist tip
      pivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.045, 0.28, 4), clawBone, [side * 0.06 - 0.09, -0.72, 0.16], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.048, 0.32, 4), clawBone, [side * 0.06, -0.74, 0.19], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.045, 0.28, 4), clawBone, [side * 0.06 + 0.09, -0.72, 0.16], [Math.PI * 0.72, 0, 0]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildBearArm(-1), buildBearArm(1)];
  }

  /** Harimau Rimba (socket_arms): sleek orange-and-black striped predatory feline forelimbs with razor claws. */
  private attachTigerArms(socket: THREE.Group, hasHeavierArms: boolean): [THREE.Group, THREE.Group] {
    const orange = this.createMat(0xe67a22, { roughness: 0.78 });
    const stripe = this.createMat(0x1e1b18, { roughness: 0.85 });
    const claw = this.createMat(0xf8fafc, { roughness: 0.35 });

    const buildTigerArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * (hasHeavierArms ? 0.46 : 0.4), 0.04, 0);
      if (!hasHeavierArms) {
        pivot.add(
          this.makeMesh(new THREE.BoxGeometry(0.24, 0.34, 0.24), orange, [side * 0.03, -0.18, 0]),
          this.makeMesh(new THREE.BoxGeometry(0.26, 0.08, 0.26), stripe, [side * 0.03, -0.18, 0]),
          this.makeMesh(new THREE.BoxGeometry(0.25, 0.32, 0.26), orange, [side * 0.04, -0.48, 0.03]),
          this.makeMesh(new THREE.BoxGeometry(0.27, 0.08, 0.28), stripe, [side * 0.04, -0.44, 0.03]),
        );
      }
      pivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.038, 0.24, 4), claw, [side * 0.05 - 0.07, -0.66, 0.14], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.04, 0.26, 4), claw, [side * 0.05 + 0.07, -0.66, 0.14], [Math.PI * 0.72, 0, 0]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildTigerArm(-1), buildTigerArm(1)];
  }

  private attachScorpionTail(socket: THREE.Group, hasTurtleShell: boolean): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.02, hasTurtleShell ? -0.22 : -0.04);

    const chitinMain = this.createMat(0x5c2224, { roughness: 0.72, metalness: 0.12 });
    const chitinDark = this.createMat(0x3b1418, { roughness: 0.76, metalness: 0.15 });
    const accentOrange = this.createMat(0xe6882e, { roughness: 0.6 });
    const venomGlow = this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.95, roughness: 0.25 });

    pivot.add(
      this.makeMesh(new THREE.BoxGeometry(0.24, 0.22, 0.36), chitinMain, [0, 0.1, -0.18], [0.45, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.22, 0.42, 0.22), chitinDark, [0, 0.42, -0.36], [0.3, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.2, 0.44, 0.2), chitinMain, [0, 0.84, -0.44], [-0.08, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.44, 0.18), chitinDark, [0, 1.24, -0.32], [-0.62, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.16, 0.38, 0.16), accentOrange, [0, 1.5, -0.02], [-1.22, 0, 0]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.15, 0), accentOrange, [0, 1.54, 0.26]),
      this.makeMesh(new THREE.ConeGeometry(0.075, 0.36, 5), venomGlow, [0, 1.48, 0.52], [Math.PI / 2 + 0.35, 0, 0]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachCrocodileTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.18 : -0.06) - idx * 0.08, -0.08);
    const olive = this.createMat(0x3b5c36, { roughness: 0.74 });
    const ridge = this.createMat(0x243b22, { roughness: 0.78 });

    pivot.add(
      this.makeMesh(new THREE.BoxGeometry(0.32, 0.24, 0.62), olive, [0, -0.04, -0.32]),
      this.makeMesh(new THREE.BoxGeometry(0.22, 0.18, 0.62), ridge, [0, -0.08, -0.88]),
      this.makeMesh(new THREE.ConeGeometry(0.12, 0.64, 4), olive, [0, -0.1, -1.46], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.07, 0.16, 4), ridge, [0, 0.12, -0.38]),
      this.makeMesh(new THREE.ConeGeometry(0.06, 0.15, 4), ridge, [0, 0.07, -0.84]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachKomodoTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.2 : -0.08) - idx * 0.08, -0.08);
    const scale = this.createMat(0x5d5743, { roughness: 0.8 });
    const crest = this.createMat(0xd97706, { roughness: 0.65 });

    pivot.add(
      this.makeMesh(new THREE.BoxGeometry(0.3, 0.24, 0.68), scale, [0, -0.04, -0.34]),
      this.makeMesh(new THREE.ConeGeometry(0.16, 1.05, 5), scale, [0, -0.1, -1.16], [-Math.PI / 2 + 0.06, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.07, 0.18, 4), crest, [0, 0.13, -0.34]),
      this.makeMesh(new THREE.ConeGeometry(0.06, 0.16, 4), crest, [0, 0.06, -0.78]),
    );
    socket.add(pivot);
    return pivot;
  }

  private attachCobraTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.22 : -0.1) - idx * 0.08, hasScorpion ? -0.14 : -0.04);

    const scaleGreen = this.createMat(0x265c3a, { roughness: 0.72 });
    const scaleDark = this.createMat(0x143322, { roughness: 0.76 });
    const stripeNeon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.35 });

    pivot.add(
      this.makeMesh(new THREE.CylinderGeometry(0.12, 0.17, 0.56, 6), scaleGreen, [0, -0.08, -0.26], [Math.PI / 2 - 0.22, 0, 0]),
      this.makeMesh(new THREE.CylinderGeometry(0.09, 0.12, 0.58, 6), scaleDark, [0.06, -0.2, -0.76], [Math.PI / 2 - 0.1, 0.18, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.14, 0.06, 0.4), stripeNeon, [0.06, -0.13, -0.76], [0, 0.18, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.72, 5), scaleGreen, [-0.04, -0.26, -1.32], [-Math.PI / 2 + 0.06, -0.22, 0]),
    );
    socket.add(pivot);
    return pivot;
  }

  /** Rubah Hutan (socket_tail): big fluffy russet-orange & white-tipped fox brush tail. */
  private attachFoxTail(socket: THREE.Group, hasScorpion: boolean, idx: number): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, (hasScorpion ? -0.16 : -0.04) - idx * 0.08, -0.06);
    const orange = this.createMat(0xd96827, { roughness: 0.85 });
    const whiteTip = this.createMat(0xfaf0e6, { roughness: 0.88 });

    pivot.add(
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), orange, [0, 0.02, -0.34], [0.1, 0, 0], [0.95, 0.9, 1.75]),
      this.makeMesh(new THREE.ConeGeometry(0.18, 0.46, 6), whiteTip, [0, 0.04, -0.82], [-Math.PI / 2 + 0.1, 0, 0]),
    );
    socket.add(pivot);
    return pivot;
  }
}
