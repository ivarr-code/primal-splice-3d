import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';
import type { SocketName } from '../core/AssetFactory';

export interface ChimeraAnimHandles {
  eagleWings?: [THREE.Group, THREE.Group];
  bearArms?: [THREE.Group, THREE.Group];
  scorpionTail?: THREE.Group;
  cobraTail?: THREE.Group;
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
 * across the Player's 5 mutation sockets, enforcing anti-clipping offsets
 * whenever two species share socket_head or socket_back.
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
    const handles: ChimeraAnimHandles = {};

    const hasRabbit = activeSet.has('rabbit');
    const hasDeer = activeSet.has('deer');
    const hasWolf = activeSet.has('wolf');
    const hasBoar = activeSet.has('boar');
    const hasTurtle = activeSet.has('turtle');
    const hasEagle = activeSet.has('eagle');
    const hasBear = activeSet.has('bear');
    const hasCobra = activeSet.has('cobra');
    const hasRhino = activeSet.has('rhino');
    const hasScorpion = activeSet.has('scorpion');

    if (hasRabbit) {
      this.attachRabbitBody(
        sockets.socket_body,
        hasScorpion || hasCobra,
        hasDeer || hasWolf || hasBoar,
        hasRhino,
      );
    }

    if (hasRhino) {
      this.attachRhinoBody(sockets.socket_body, hasRabbit);
    }

    if (hasWolf) {
      this.attachWolfHead(sockets.socket_head);
    }

    if (hasDeer) {
      this.attachDeerAntlers(sockets.socket_head, hasWolf);
    }

    if (hasBoar) {
      this.attachBoarTusks(sockets.socket_head, hasWolf);
    }

    if (hasTurtle) {
      this.attachTurtleShell(sockets.socket_back);
      handles.shellGuardAura = this.attachShellGuardAura(sockets.socket_body);
    }

    if (hasEagle) {
      handles.eagleWings = this.attachEagleWings(sockets.socket_back, hasTurtle);
    }

    if (hasBear) {
      handles.bearArms = this.attachBearArms(sockets.socket_arms);
    }

    if (hasScorpion) {
      handles.scorpionTail = this.attachScorpionTail(sockets.socket_tail, hasTurtle);
    }

    if (hasCobra) {
      handles.cobraTail = this.attachCobraTail(sockets.socket_tail, hasScorpion);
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

  /**
   * Kelinci (socket_body): muscular agile hind-leg pads, bright pelage chest trim,
   * fluffy cotton tail puff, and sleek swept-back ear crest accents.
   */
  private attachRabbitBody(
    socket: THREE.Group,
    hasTailMutation: boolean,
    hasHeadMutation: boolean,
    hasRhinoArmor: boolean,
  ): void {
    const group = new THREE.Group();
    group.name = 'chimera_rabbit_body';

    const furMain = this.createMat(0xe7d6bd, { roughness: 0.85 });
    const furLight = this.createMat(0xfaf5ec, { roughness: 0.88 });
    const innerPink = this.createMat(0xe8a5ad, { roughness: 0.78 });

    // Skip chest fur tufts if Rhino stone armor plates occupy the upper chest/shoulders
    if (!hasRhinoArmor) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.46, 0.44, 0.39), furLight, [0, 0.04, 0.02]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.18, 0), furMain, [-0.26, 0.24, 0.02], [0, 0, 0.2], [1, 0.75, 0.9]),
        this.makeMesh(new THREE.DodecahedronGeometry(0.18, 0), furMain, [0.26, 0.24, 0.02], [0, 0, -0.2], [1, 0.75, 0.9]),
      );
    }

    // Muscular agile hind-leg haunches around lower hips (preserved even with Rhino armor!)
    group.add(
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furMain, [-0.25, -0.44, -0.05], [0.2, 0, 0.15], [0.85, 1.15, 1.1]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furMain, [0.25, -0.44, -0.05], [0.2, 0, -0.15], [0.85, 1.15, 1.1]),
    );

    // Fluffy cotton tail (tucked slightly lower if another tail mutation is active)
    const tailY = hasTailMutation ? -0.42 : -0.28;
    group.add(
      this.makeMesh(new THREE.IcosahedronGeometry(0.2, 0), furLight, [0, tailY, -0.27]),
    );

    // Swept-back tall rabbit ears rising cleanly from the upper nape/hood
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

  /**
   * Badak Batu (socket_body): heavy gray stone armor plates across chest & shoulders
   * with twin curved shoulder horns. Combines cleanly with Rabbit hind-legs when both active.
   */
  private attachRhinoBody(socket: THREE.Group, hasRabbit: boolean): void {
    const group = new THREE.Group();
    group.name = 'chimera_rhino_body';

    const stoneMain = this.createMat(0x6d747d, { roughness: 0.9 });
    const stonePlate = this.createMat(0x9ca3af, { roughness: 0.86 });
    const hornIvory = this.createMat(0xebe3d0, { roughness: 0.55 });

    // Thick layered stone chest breastplate & upper back collar
    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.68, 0.52, 0.44), stoneMain, [0, 0.06, 0.02]),
      this.makeMesh(new THREE.BoxGeometry(0.56, 0.36, 0.48), stonePlate, [0, 0.12, 0.04]),
      // Heavy stone shoulder pauldrons
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), stonePlate, [-0.34, 0.28, 0.02], [0, 0, 0.2], [1.15, 0.85, 1.0]),
      this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), stonePlate, [0.34, 0.28, 0.02], [0, 0, -0.2], [1.15, 0.85, 1.0]),
      // Twin rhino ridge horns sprouting from upper shoulders
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.36, 5), hornIvory, [-0.36, 0.48, 0.1], [0.42, 0, 0.34]),
      this.makeMesh(new THREE.ConeGeometry(0.09, 0.36, 5), hornIvory, [0.36, 0.48, 0.1], [0.42, 0, -0.34]),
    );

    // Lower hip belt plates (only if Rabbit hind-leg pads aren't occupying that space)
    if (!hasRabbit) {
      group.add(
        this.makeMesh(new THREE.BoxGeometry(0.66, 0.2, 0.4), stoneMain, [0, -0.22, 0]),
      );
    }

    socket.add(group);
  }

  /**
   * Babi Hutan (socket_head): twin sharp upward-curving lower tusks + shaggy brown jaw bristles.
   * Anti-clipping: mounted cleanly on the lower jaw flanks so they never collide with Wolf snout or Deer antlers.
   */
  private attachBoarTusks(socket: THREE.Group, hasWolf: boolean): void {
    const group = new THREE.Group();
    group.name = 'chimera_boar_tusks';

    const tuskIvory = this.createMat(0xf4ead5, { roughness: 0.4 });
    const jawFur = this.createMat(0x5c3e2c, { roughness: 0.88 });

    const sideX = hasWolf ? 0.19 : 0.14;
    const frontZ = hasWolf ? 0.34 : 0.22;
    const baseY = -0.3;

    group.add(
      // Lower jaw cheek bristles
      this.makeMesh(new THREE.BoxGeometry(0.32, 0.12, 0.18), jawFur, [0, baseY - 0.02, frontZ - 0.08]),
      // Left & right sharp upward-curving tusks
      this.makeMesh(
        new THREE.ConeGeometry(0.048, 0.32, 5),
        tuskIvory,
        [-sideX, baseY + 0.08, frontZ],
        [0.42, 0, 0.48],
      ),
      this.makeMesh(
        new THREE.ConeGeometry(0.048, 0.32, 5),
        tuskIvory,
        [sideX, baseY + 0.08, frontZ],
        [0.42, 0, -0.48],
      ),
    );

    socket.add(group);
  }

  /**
   * Serigala (socket_head): predator snout with fangs, amber eyes, upright ears, and nape mane.
   */
  private attachWolfHead(socket: THREE.Group): void {
    const group = new THREE.Group();
    group.name = 'chimera_wolf_head';

    const furGray = this.createMat(0x6d7682, { roughness: 0.85 });
    const furLight = this.createMat(0xcbd5e1, { roughness: 0.86 });
    const darkNose = this.createMat(0x1e242c, { roughness: 0.5 });
    const fangWhite = this.createMat(0xf8fafc, { roughness: 0.35 });
    const eyeAmber = this.createMat(0xf59e0b, { emissive: 0xf59e0b, emissiveIntensity: 0.65 });

    // Snout projecting forward on +Z face (relative to socket_head at top of head)
    group.add(
      this.makeMesh(new THREE.BoxGeometry(0.24, 0.18, 0.34), furGray, [0, -0.22, 0.26]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.08, 0.26), furLight, [0, -0.3, 0.23]),
      this.makeMesh(new THREE.BoxGeometry(0.09, 0.07, 0.08), darkNose, [0, -0.19, 0.43]),
      // Fangs
      this.makeMesh(new THREE.ConeGeometry(0.03, 0.1, 4), fangWhite, [-0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.03, 0.1, 4), fangWhite, [0.07, -0.32, 0.35], [Math.PI, 0, 0], [1, 1, 1], false),
      // Fierce amber eyes
      this.makeMesh(new THREE.BoxGeometry(0.06, 0.045, 0.05), eyeAmber, [-0.11, -0.14, 0.24], [0, 0, -0.15], [1, 1, 1], false),
      this.makeMesh(new THREE.BoxGeometry(0.06, 0.045, 0.05), eyeAmber, [0.11, -0.14, 0.24], [0, 0, 0.15], [1, 1, 1], false),
      // Pointed triangular wolf ears
      this.makeMesh(new THREE.ConeGeometry(0.095, 0.28, 4), furGray, [-0.15, 0.1, -0.02], [-0.1, 0, 0.22]),
      this.makeMesh(new THREE.ConeGeometry(0.095, 0.28, 4), furGray, [0.15, 0.1, -0.02], [-0.1, 0, -0.22]),
      // Shaggy nape mane ruff
      this.makeMesh(new THREE.DodecahedronGeometry(0.27, 0), furLight, [0, -0.34, -0.12], [0, 0, 0], [1.22, 0.72, 0.85]),
    );

    socket.add(group);
  }

  /**
   * Rusa (socket_head): bold branching antlers.
   * Anti-clipping: when paired with Wolf on socket_head, elevates & widens the antler crown
   * cleanly above the wolf ears.
   */
  private attachDeerAntlers(socket: THREE.Group, hasWolf: boolean): void {
    const group = new THREE.Group();
    group.name = 'chimera_deer_antlers';

    const antlerMat = this.createMat(0xe0cfa9, { roughness: 0.76 });
    const yLift = hasWolf ? 0.15 : 0.02;
    const xSpread = hasWolf ? 0.19 : 0.12;

    for (const side of [-1, 1] as const) {
      const branch = new THREE.Group();
      branch.position.set(side * xSpread, yLift, -0.02);

      branch.add(
        // Main beam
        this.makeMesh(
          new THREE.CylinderGeometry(0.032, 0.048, 0.62, 5),
          antlerMat,
          [side * 0.1, 0.24, 0],
          [-0.12, 0, -side * 0.42],
        ),
        // Upper sweep
        this.makeMesh(
          new THREE.CylinderGeometry(0.024, 0.034, 0.44, 5),
          antlerMat,
          [side * 0.28, 0.56, 0.04],
          [0.18, 0, -side * 0.18],
        ),
        // Forward brow tine
        this.makeMesh(
          new THREE.CylinderGeometry(0.02, 0.03, 0.3, 5),
          antlerMat,
          [side * 0.16, 0.32, 0.14],
          [0.72, 0, -side * 0.25],
        ),
        // Outer crown tine
        this.makeMesh(
          new THREE.CylinderGeometry(0.018, 0.028, 0.32, 5),
          antlerMat,
          [side * 0.38, 0.46, -0.04],
          [-0.22, 0, -side * 0.72],
        ),
      );

      group.add(branch);
    }

    socket.add(group);
  }

  /**
   * Kura-Kura Batu (socket_back): hexagonal domed stone carapace with ridge plates.
   */
  private attachTurtleShell(socket: THREE.Group): void {
    const group = new THREE.Group();
    group.name = 'chimera_turtle_shell';

    const shellRimMat = this.createMat(0xa59b7c, { roughness: 0.85 });
    const shellStoneMat = this.createMat(0x556b52, { roughness: 0.88 });
    const ridgeMat = this.createMat(0x7d8476, { roughness: 0.9 });

    // Hexagonal armored shell resting flush against back
    group.add(
      this.makeMesh(
        new THREE.CylinderGeometry(0.56, 0.6, 0.14, 6),
        shellRimMat,
        [0, -0.06, -0.14],
        [Math.PI / 2, 0, 0],
        [0.95, 1.0, 1.18],
      ),
      this.makeMesh(
        new THREE.CylinderGeometry(0.36, 0.55, 0.36, 6),
        shellStoneMat,
        [0, -0.06, -0.28],
        [Math.PI / 2, 0, 0],
        [0.92, 1.0, 1.14],
      ),
      // Rock spine ridges along shell crest
      this.makeMesh(new THREE.ConeGeometry(0.15, 0.28, 5), ridgeMat, [0, 0.16, -0.48], [-Math.PI / 2 + 0.15, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.16, 0.3, 5), ridgeMat, [0, -0.12, -0.5], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.13, 0.24, 5), ridgeMat, [0, -0.38, -0.45], [-Math.PI / 2 - 0.2, 0, 0]),
    );

    socket.add(group);
  }

  /** Translucent protective aura dome shown while Shell Guard skill is active. */
  private attachShellGuardAura(socket: THREE.Group): THREE.Mesh {
    const auraMat = this.createMat(0x4ade80, {
      emissive: 0x22c55e,
      emissiveIntensity: 0.6,
      transparent: true,
      opacity: 0.34,
      roughness: 0.2,
      side: THREE.DoubleSide,
    });
    const dome = this.makeMesh(
      new THREE.IcosahedronGeometry(1.18, 1),
      auraMat,
      [0, -0.02, 0],
      [0, 0, 0],
      [1, 1.05, 1],
      false,
    );
    dome.name = 'shell_guard_aura';
    dome.visible = false;
    socket.add(dome);
    return dome;
  }

  /**
   * Elang (socket_back): wide articulated low-poly wings.
   * Anti-clipping: when paired with Turtle on socket_back, mounts wing roots outward
   * past the left/right edges of the stone shell so they never intersect.
   */
  private attachEagleWings(
    socket: THREE.Group,
    hasTurtleShell: boolean,
  ): [THREE.Group, THREE.Group] {
    const wingDark = this.createMat(0x6c462b, { roughness: 0.82 });
    const wingTip = this.createMat(0x3f2616, { roughness: 0.86 });
    const wingCream = this.createMat(0xf0dfc2, { roughness: 0.8 });

    const rootX = hasTurtleShell ? 0.56 : 0.24;
    const rootZ = hasTurtleShell ? -0.2 : -0.08;
    const rootY = 0.08;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = side === -1 ? 'chimera_eagle_wing_l' : 'chimera_eagle_wing_r';
      pivot.position.set(side * rootX, rootY, rootZ);

      pivot.add(
        // Shoulder wing covert
        this.makeMesh(
          new THREE.BoxGeometry(0.76, 0.11, 0.42),
          wingDark,
          [side * 0.38, 0.04, -0.04],
          [0.08, -side * 0.16, side * 0.12],
        ),
        // Cream crest stripe
        this.makeMesh(
          new THREE.BoxGeometry(0.6, 0.08, 0.2),
          wingCream,
          [side * 0.34, 0.09, 0.06],
          [0.08, -side * 0.16, side * 0.12],
        ),
        // Primary feather fan
        this.makeMesh(
          new THREE.BoxGeometry(0.78, 0.08, 0.34),
          wingTip,
          [side * 1.04, 0.1, -0.14],
          [0.06, -side * 0.28, side * 0.05],
        ),
        // Secondary feathered tip blades
        this.makeMesh(
          new THREE.BoxGeometry(0.45, 0.06, 0.18),
          wingTip,
          [side * 1.48, 0.12, -0.24],
          [0.05, -side * 0.36, -side * 0.05],
        ),
      );

      socket.add(pivot);
      return pivot;
    };

    return [buildWing(-1), buildWing(1)];
  }

  /**
   * Beruang Grizzly (socket_arms): bulky muscular shoulders + clawed forelimb gauntlets
   * pivoted at the exact shoulder joints to mirror player walking and slash swings.
   */
  private attachBearArms(socket: THREE.Group): [THREE.Group, THREE.Group] {
    const furBrown = this.createMat(0x5d3d28, { roughness: 0.88 });
    const furTan = this.createMat(0x8c6244, { roughness: 0.86 });
    const clawBone = this.createMat(0xf1eadb, { roughness: 0.42 });

    const buildBearArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.name = side === -1 ? 'chimera_bear_arm_l' : 'chimera_bear_arm_r';
      // socket_arms is at torso (0, 0.52, 0); shoulders are at (±0.39, 0.56, 0)
      pivot.position.set(side * 0.42, 0.04, 0);

      pivot.add(
        // Heavy muscular shoulder pauldron
        this.makeMesh(new THREE.DodecahedronGeometry(0.24, 0), furBrown, [side * 0.04, -0.02, 0], [0, 0, 0], [1.1, 1.0, 1.1]),
        // Thick bear upper arm & forearm gauntlet
        this.makeMesh(new THREE.BoxGeometry(0.28, 0.36, 0.28), furBrown, [side * 0.04, -0.22, 0]),
        this.makeMesh(new THREE.BoxGeometry(0.32, 0.34, 0.32), furTan, [side * 0.05, -0.5, 0.04]),
        // 3 prominent grizzly claws
        this.makeMesh(new THREE.ConeGeometry(0.045, 0.28, 4), clawBone, [side * 0.05 - 0.09, -0.68, 0.16], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.048, 0.32, 4), clawBone, [side * 0.05, -0.7, 0.19], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.045, 0.28, 4), clawBone, [side * 0.05 + 0.09, -0.68, 0.16], [Math.PI * 0.72, 0, 0]),
      );

      socket.add(pivot);
      return pivot;
    };

    return [buildBearArm(-1), buildBearArm(1)];
  }

  /**
   * Kalajengking Apex (socket_tail): segmented chitinous tail curving up and forward
   * over the player's back with a glowing venomous stinger tip.
   */
  private attachScorpionTail(socket: THREE.Group, hasTurtleShell: boolean): THREE.Group {
    const pivot = new THREE.Group();
    pivot.name = 'chimera_scorpion_tail';
    // Shift tail anchor slightly rearward if turtle shell occupies the back
    pivot.position.set(0, 0.02, hasTurtleShell ? -0.22 : -0.04);

    const chitinMain = this.createMat(0x5c2224, { roughness: 0.72, metalness: 0.12 });
    const chitinDark = this.createMat(0x3b1418, { roughness: 0.76, metalness: 0.15 });
    const accentOrange = this.createMat(0xe6882e, { roughness: 0.6 });
    const venomGlow = this.createMat(0x84ff3d, {
      emissive: 0x65f527,
      emissiveIntensity: 0.95,
      roughness: 0.25,
    });

    pivot.add(
      this.makeMesh(new THREE.BoxGeometry(0.24, 0.22, 0.36), chitinMain, [0, 0.1, -0.18], [0.45, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.22, 0.42, 0.22), chitinDark, [0, 0.42, -0.36], [0.3, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.2, 0.44, 0.2), chitinMain, [0, 0.84, -0.44], [-0.08, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.18, 0.44, 0.18), chitinDark, [0, 1.24, -0.32], [-0.62, 0, 0]),
      this.makeMesh(new THREE.BoxGeometry(0.16, 0.38, 0.16), accentOrange, [0, 1.5, -0.02], [-1.22, 0, 0]),
      // Venom sac + glowing stinger poised above head
      this.makeMesh(new THREE.DodecahedronGeometry(0.15, 0), accentOrange, [0, 1.54, 0.26]),
      this.makeMesh(
        new THREE.ConeGeometry(0.075, 0.36, 5),
        venomGlow,
        [0, 1.48, 0.52],
        [Math.PI / 2 + 0.35, 0, 0],
      ),
    );

    socket.add(pivot);
    return pivot;
  }

  /**
   * Ular Kobra (socket_tail): long green-black scaled serpent tail undulating behind the hips.
   * Anti-clipping: when paired with Scorpion on socket_tail, trails lower & rearward so the
   * Scorpion tail arches cleanly above it.
   */
  private attachCobraTail(socket: THREE.Group, hasScorpionTail: boolean): THREE.Group {
    const pivot = new THREE.Group();
    pivot.name = 'chimera_cobra_tail';
    pivot.position.set(0, hasScorpionTail ? -0.22 : -0.1, hasScorpionTail ? -0.14 : -0.04);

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
}
