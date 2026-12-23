import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';
import type { PlayerRigParts, SocketName } from '../core/AssetFactory';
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

const ARM_SPECIES: ReadonlySet<AnimalId> = new Set(['bear', 'gorilla', 'tiger', 'polar_bear']);
const HEAD_FACE_SPECIES: ReadonlySet<AnimalId> = new Set(['lion', 'wolf', 'snow_wolf', 'hippo']);
const WING_SPECIES: ReadonlySet<AnimalId> = new Set(['eagle', 'owl', 'ice_eagle']);
const LOW_TAIL_SPECIES: ReadonlySet<AnimalId> = new Set([
  'crocodile',
  'komodo',
  'cobra',
  'fox',
  'arctic_fox',
]);
const BODY_SPECIES: ReadonlySet<AnimalId> = new Set(['rabbit', 'frog', 'panther', 'rhino']);

interface IndexedDna {
  readonly data: AnimalData;
  readonly order: number;
}

/** Deterministic Primary selector: highest Tier first, then most recently absorbed DNA. */
function splitPrimaryAndSecondaries(list: readonly IndexedDna[]): {
  primary: AnimalData | null;
  secondaries: AnimalData[];
} {
  if (list.length === 0) return { primary: null, secondaries: [] };
  const sorted = [...list].sort((a, b) => {
    if (b.data.tier !== a.data.tier) return b.data.tier - a.data.tier;
    return b.order - a.order;
  });
  return {
    primary: sorted[0].data,
    secondaries: sorted.slice(1).map((x) => x.data),
  };
}

function makeCurveTube(
  points: Array<[number, number, number]>,
  radius: number,
  tubularSegments = 10,
  radialSegments = 6,
): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  return new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
}

/**
 * Universal 24-Species Anti-Clipping Chimera Rig Builder with True Limb Swapping:
 * - Replaces base human arms, legs, and full-face heads directly inside bone pivots (zero double limbs!)
 * - Deterministic 1 Primary + non-overlapping Secondary Accents across all 5 anatomy groups
 * - Shares global creature Rim Lighting shader uniforms (zero extra render passes / zero PointLights)
 */
export class ChimeraRigBuilder {
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.MeshStandardMaterial[] = [];

  rebuildRig(
    rig: PlayerRigParts,
    activeDNA: readonly AnimalData[],
    preserveTorsoColor = false,
  ): ChimeraAnimHandles {
    this.clearRig(rig, preserveTorsoColor);

    const handles: ChimeraAnimHandles = {
      wings: [],
      arms: [],
      swayTails: [],
    };

    const indexed: IndexedDna[] = activeDNA.map((data, order) => ({ data, order }));
    const activeSet = new Set<AnimalId>(activeDNA.map((d) => d.id));

    const armGroup = splitPrimaryAndSecondaries(indexed.filter((e) => ARM_SPECIES.has(e.data.id)));
    const faceGroup = splitPrimaryAndSecondaries(
      indexed.filter((e) => HEAD_FACE_SPECIES.has(e.data.id)),
    );
    const wingGroup = splitPrimaryAndSecondaries(indexed.filter((e) => WING_SPECIES.has(e.data.id)));
    const lowTailGroup = splitPrimaryAndSecondaries(
      indexed.filter((e) => LOW_TAIL_SPECIES.has(e.data.id)),
    );
    const bodyGroup = splitPrimaryAndSecondaries(indexed.filter((e) => BODY_SPECIES.has(e.data.id)));

    const hasTurtle = activeSet.has('turtle');
    const hasDeer = activeSet.has('deer');
    const hasBoar = activeSet.has('boar');
    const hasScorpion = activeSet.has('scorpion');
    const hasAnyTail = hasScorpion || lowTailGroup.primary !== null;
    const hasAnyHead = faceGroup.primary !== null || hasDeer || hasBoar;

    // -------------------------------------------------------------------------
    // 1. TRUE LIMB SWAPPING — ARMS (bear, gorilla, tiger, polar_bear)
    //    Hide human arms completely & mount 1 Primary beast arm directly into left/right pivots!
    // -------------------------------------------------------------------------
    if (armGroup.primary) {
      rig.baseLeftArmVisual.visible = false;
      rig.baseRightArmVisual.visible = false;

      this.buildPrimaryArm(rig.armMutateLeft, -1, armGroup.primary.id);
      this.buildPrimaryArm(rig.armMutateRight, 1, armGroup.primary.id);

      for (const sec of armGroup.secondaries) {
        this.attachSecondaryArmAccent(rig.armMutateLeft, -1, sec.id);
        this.attachSecondaryArmAccent(rig.armMutateRight, 1, sec.id);
      }
    }

    // -------------------------------------------------------------------------
    // 2. TRUE LIMB SWAPPING — BODY & LEGS (rabbit, frog, panther, rhino)
    //    Hide human legs completely, mount 1 Primary leg pair into left/right pivots,
    //    blend torso skin color, and add non-overlapping accents for any secondaries!
    // -------------------------------------------------------------------------
    if (bodyGroup.primary) {
      rig.baseLeftLegVisual.visible = false;
      rig.baseRightLegVisual.visible = false;

      this.buildPrimaryLeg(rig.legMutateLeft, -1, bodyGroup.primary.id);
      this.buildPrimaryLeg(rig.legMutateRight, 1, bodyGroup.primary.id);
      this.attachPrimaryTorsoSkin(
        rig.sockets.socket_body,
        rig.torsoMaterial,
        bodyGroup.primary.id,
        preserveTorsoColor,
        hasAnyTail,
        hasAnyHead,
      );

      for (const sec of bodyGroup.secondaries) {
        this.attachSecondaryBodyAccent(rig.sockets.socket_body, sec.id, hasAnyTail, hasAnyHead);
      }
    }

    // -------------------------------------------------------------------------
    // 3. HEAD SUB-ANCHORS (head_face | head_crown | head_lower_tusk)
    //    Max 1 full beast head replacing baseHeadVisual; crown & tusks cleanly separated!
    // -------------------------------------------------------------------------
    const hasBeastFace = faceGroup.primary !== null;
    if (faceGroup.primary) {
      rig.baseHeadVisual.visible = false;
      this.buildPrimaryBeastHead(rig.sockets.socket_head, faceGroup.primary.id);
      for (const sec of faceGroup.secondaries) {
        this.attachSecondaryFaceAccent(rig.sockets.socket_head, sec.id);
      }
    }
    if (hasDeer) {
      // head_crown sub-anchor: lifted cleanly above skull & mane
      this.attachDeerAntlers(rig.sockets.socket_head, hasBeastFace);
    }
    if (hasBoar) {
      // head_lower_tusk sub-anchor: outer lower jaw corners
      this.attachBoarTusks(rig.sockets.socket_head, hasBeastFace);
    }

    // -------------------------------------------------------------------------
    // 4. BACK SUB-ANCHORS (back_center: turtle | back_wings: eagle/owl/ice_eagle)
    //    Wide scapula mounts (±0.48) keep wings 100% free of the central turtle shell!
    // -------------------------------------------------------------------------
    if (hasTurtle) {
      this.attachTurtleShell(rig.sockets.socket_back);
      handles.shellGuardAura = this.attachShellGuardAura(rig.sockets.socket_body);
    }
    if (wingGroup.primary) {
      const wingPair = this.buildPrimaryWings(
        rig.sockets.socket_back,
        wingGroup.primary.id,
        hasTurtle,
        wingGroup.secondaries.map((s) => s.id),
      );
      handles.wings.push(wingPair);
    }

    // -------------------------------------------------------------------------
    // 5. TAIL SUB-ANCHORS (tail_high: scorpion | tail_low: max 1 primary + tip accents)
    // -------------------------------------------------------------------------
    if (hasScorpion) {
      handles.scorpionTail = this.attachScorpionTail(rig.sockets.socket_tail, hasTurtle);
    }
    if (lowTailGroup.primary) {
      const primaryTail = this.buildPrimaryLowTail(
        rig.sockets.socket_tail,
        lowTailGroup.primary.id,
        hasScorpion,
        lowTailGroup.secondaries.map((s) => s.id),
      );
      handles.swayTails.push(primaryTail);
    }

    return handles;
  }

  /** Resets all sockets & direct limb mounts cleanly and restores base human anatomy. */
  clearRig(rig: PlayerRigParts, preserveTorsoColor = false): void {
    for (const key of ALL_SOCKETS) {
      rig.sockets[key].clear();
    }
    rig.armMutateLeft.clear();
    rig.armMutateRight.clear();
    rig.legMutateLeft.clear();
    rig.legMutateRight.clear();

    rig.baseHeadVisual.visible = true;
    rig.baseTorsoVisual.visible = true;
    rig.baseLeftArmVisual.visible = true;
    rig.baseRightArmVisual.visible = true;
    rig.baseLeftLegVisual.visible = true;
    rig.baseRightLegVisual.visible = true;

    if (!preserveTorsoColor) {
      rig.torsoMaterial.color.setHex(rig.defaultTorsoColor);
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
      noRim?: boolean;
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
    if (!options.noRim && !options.transparent) {
      texFactory.applyCreatureRimLighting(mat);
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

  // ===========================================================================
  // 1. ARMS — PRIMARY REPLACEMENT & NON-OVERLAPPING SECONDARY ACCENTS
  // ===========================================================================
  private buildPrimaryArm(mount: THREE.Group, side: -1 | 1, id: AnimalId): void {
    if (id === 'gorilla') {
      const furBlack = this.createMat(0x262930, { surface: 'fur', roughness: 0.86, bumpScale: 0.1 });
      const silverBack = this.createMat(0xcfd6de, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
      const knuckleDark = this.createMat(0x16181e, { surface: 'hide', roughness: 0.68, bumpScale: 0.1 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.21, 8, 6), silverBack, [side * 0.04, 0.02, -0.02], [0, 0, 0], [1.14, 1.04, 1.1]),
        this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.28, 4, 8), furBlack, [side * 0.06, -0.22, 0.01]),
        this.makeMesh(new THREE.CapsuleGeometry(0.16, 0.28, 4, 8), knuckleDark, [side * 0.06, -0.54, 0.04]),
        this.makeMesh(new THREE.SphereGeometry(0.145, 7, 6), knuckleDark, [side * 0.06, -0.71, 0.07], [0, 0, 0], [1.1, 0.82, 1.18]),
      );
      return;
    }

    if (id === 'tiger') {
      const orange = this.createMat(0xe67a22, { surface: 'tiger', roughness: 0.78, bumpScale: 0.1 });
      const stripe = this.createMat(0x1e1b18, { surface: 'fur', roughness: 0.86 });
      const pawCream = this.createMat(0xf5e2c4, { surface: 'fur', roughness: 0.8 });
      const claw = this.createMat(0xf8fafc, { roughness: 0.24 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.145, 8, 6), orange, [side * 0.02, 0, 0], [0, 0, 0], [1.05, 1.0, 1.05]),
        this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.24, 4, 8), orange, [side * 0.03, -0.2, 0]),
        this.makeMesh(new THREE.TorusGeometry(0.112, 0.022, 5, 10), stripe, [side * 0.03, -0.2, 0], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.CapsuleGeometry(0.112, 0.24, 4, 8), orange, [side * 0.035, -0.48, 0.025]),
        this.makeMesh(new THREE.TorusGeometry(0.114, 0.022, 5, 10), stripe, [side * 0.035, -0.45, 0.025], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.SphereGeometry(0.115, 7, 6), pawCream, [side * 0.04, -0.63, 0.05], [0, 0, 0], [1.05, 0.78, 1.2]),
        this.makeMesh(new THREE.ConeGeometry(0.032, 0.22, 6), claw, [side * 0.04 - 0.06, -0.69, 0.15], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.034, 0.24, 6), claw, [side * 0.04, -0.7, 0.17], [Math.PI * 0.72, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.032, 0.22, 6), claw, [side * 0.04 + 0.06, -0.69, 0.15], [Math.PI * 0.72, 0, 0]),
      );
      return;
    }

    // Bear or Polar Bear
    const frosty = id === 'polar_bear';
    const furMain = this.createMat(frosty ? 0xeef6fc : 0x5d3d28, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
    const furFore = this.createMat(frosty ? 0xcce8fa : 0x8c6244, { surface: 'fur', roughness: 0.78, bumpScale: 0.1 });
    const clawMat = this.createMat(frosty ? 0x38bdf8 : 0xf1eadb, {
      roughness: 0.24,
      emissive: frosty ? 0x0284c7 : 0x000000,
      emissiveIntensity: frosty ? 0.35 : 0,
    });
    mount.add(
      this.makeMesh(new THREE.SphereGeometry(0.185, 8, 6), furMain, [side * 0.03, 0.0, 0], [0, 0, 0], [1.1, 1.0, 1.08]),
      this.makeMesh(new THREE.CapsuleGeometry(0.13, 0.24, 4, 8), furMain, [side * 0.04, -0.21, 0]),
      this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.24, 4, 8), furFore, [side * 0.045, -0.49, 0.03]),
      this.makeMesh(new THREE.SphereGeometry(0.135, 7, 6), furFore, [side * 0.05, -0.64, 0.06], [0, 0, 0], [1.08, 0.8, 1.18]),
      this.makeMesh(new THREE.ConeGeometry(0.038, 0.26, 6), clawMat, [side * 0.05 - 0.08, -0.71, 0.16], [Math.PI * 0.72, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.042, 0.3, 6), clawMat, [side * 0.05, -0.73, 0.19], [Math.PI * 0.72, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.038, 0.26, 6), clawMat, [side * 0.05 + 0.08, -0.71, 0.16], [Math.PI * 0.72, 0, 0]),
    );
  }

  private attachSecondaryArmAccent(mount: THREE.Group, side: -1 | 1, id: AnimalId): void {
    if (id === 'gorilla') {
      // Silverback layered shoulder ridge accent
      const silver = this.createMat(0xdbe2ea, { surface: 'fur', roughness: 0.82 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.14, 7, 5), silver, [side * 0.09, 0.11, -0.04], [0, 0, -side * 0.25], [1.15, 0.65, 1.05]),
      );
    } else if (id === 'tiger') {
      // Sleek dark-orange striped forearm cuff bands
      const stripe = this.createMat(0x231d19, { surface: 'fur', roughness: 0.85 });
      const orange = this.createMat(0xf59e0b, { surface: 'tiger', roughness: 0.74 });
      mount.add(
        this.makeMesh(new THREE.TorusGeometry(0.155, 0.024, 5, 10), orange, [side * 0.045, -0.38, 0.02], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.TorusGeometry(0.158, 0.022, 5, 10), stripe, [side * 0.045, -0.46, 0.025], [Math.PI / 2, 0, 0]),
      );
    } else if (id === 'polar_bear') {
      // Glacial frost shoulder crystal & glowing icy claw tips
      const iceMat = this.createMat(0x7dd3fc, { emissive: 0x0284c7, emissiveIntensity: 0.42, roughness: 0.22 });
      mount.add(
        this.makeMesh(new THREE.ConeGeometry(0.065, 0.24, 5), iceMat, [side * 0.14, 0.12, -0.02], [0.1, 0, -side * 0.55]),
        this.makeMesh(new THREE.ConeGeometry(0.036, 0.26, 5), iceMat, [side * 0.05, -0.76, 0.2], [Math.PI * 0.72, 0, 0]),
      );
    } else if (id === 'bear') {
      // Heavy bone claws & thick brown wrist guard
      const fur = this.createMat(0x6b442a, { surface: 'fur', roughness: 0.86 });
      const bone = this.createMat(0xf5eedc, { roughness: 0.26 });
      mount.add(
        this.makeMesh(new THREE.TorusGeometry(0.155, 0.032, 5, 10), fur, [side * 0.045, -0.52, 0.03], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.036, 0.26, 5), bone, [side * 0.05, -0.74, 0.2], [Math.PI * 0.72, 0, 0]),
      );
    }
  }

  // ===========================================================================
  // 2. BODY & LEGS — PRIMARY REPLACEMENT + TORSO TINT + SECONDARY ACCENTS
  // ===========================================================================
  private buildPrimaryLeg(mount: THREE.Group, side: -1 | 1, id: AnimalId): void {
    if (id === 'rabbit') {
      const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
      const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.14, 7, 6), furMain, [side * 0.02, -0.18, -0.02], [0.22, 0, 0], [0.85, 1.25, 1.15]),
        this.makeMesh(new THREE.CapsuleGeometry(0.078, 0.24, 4, 7), furLight, [side * 0.02, -0.48, -0.04], [-0.15, 0, 0]),
        this.makeMesh(new THREE.CapsuleGeometry(0.072, 0.2, 4, 7), furLight, [side * 0.02, -0.66, 0.1], [Math.PI / 2, 0, 0]),
      );
      return;
    }

    if (id === 'frog') {
      const green = this.createMat(0x4ca64c, { surface: 'scales', roughness: 0.36, bumpScale: 0.06 });
      const lime = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.22, roughness: 0.32 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.135, 7, 6), green, [side * 0.04, -0.18, -0.02], [0.18, 0, side * 0.14], [0.95, 1.2, 1.12]),
        this.makeMesh(new THREE.CapsuleGeometry(0.072, 0.24, 4, 7), green, [side * 0.04, -0.48, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.125, 7, 5), lime, [side * 0.04, -0.66, 0.09], [0, 0, 0], [1.15, 0.28, 1.4]),
      );
      return;
    }

    if (id === 'panther') {
      const obsidian = this.createMat(0x181a26, { surface: 'panther', roughness: 0.46, metalness: 0.16 });
      const violet = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.35, roughness: 0.3 });
      mount.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.26, 4, 8), obsidian, [0, -0.2, 0]),
        this.makeMesh(new THREE.CapsuleGeometry(0.082, 0.24, 4, 8), obsidian, [0, -0.5, -0.02]),
        this.makeMesh(new THREE.TorusGeometry(0.086, 0.018, 5, 10), violet, [0, -0.56, -0.01], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.SphereGeometry(0.095, 7, 5), obsidian, [0, -0.66, 0.06], [0, 0, 0], [0.95, 0.65, 1.35]),
      );
      return;
    }

    // Rhino heavy stone pillar legs
    const stone = this.createMat(0x6d747d, { surface: 'hide', roughness: 0.84, bumpScale: 0.16 });
    const plate = this.createMat(0x9ca3af, { surface: 'stone', roughness: 0.82, bumpScale: 0.18 });
    mount.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.13, 0.24, 4, 8), stone, [side * 0.02, -0.2, 0]),
      this.makeMesh(new THREE.CylinderGeometry(0.115, 0.135, 0.34, 8), plate, [side * 0.02, -0.5, 0]),
      this.makeMesh(new THREE.CylinderGeometry(0.145, 0.155, 0.11, 8), stone, [side * 0.02, -0.67, 0.02]),
    );
  }

  private attachPrimaryTorsoSkin(
    socket: THREE.Group,
    torsoMaterial: THREE.MeshStandardMaterial,
    id: AnimalId,
    preserveTorsoColor: boolean,
    hasAnyTail: boolean,
    hasAnyHead: boolean,
  ): void {
    const tintMap: Partial<Record<AnimalId, number>> = {
      rabbit: 0xe6d5bc,
      frog: 0x3f8f45,
      panther: 0x1b1e2c,
      rhino: 0x6b727c,
    };
    if (!preserveTorsoColor && tintMap[id] !== undefined) {
      torsoMaterial.color.setHex(tintMap[id]!);
    }

    if (id === 'rhino') {
      const stonePlate = this.createMat(0x9ca3af, { surface: 'stone', roughness: 0.82, bumpScale: 0.18 });
      const hornIvory = this.createMat(0xebe3d0, { roughness: 0.4 });
      socket.add(
        this.makeMesh(new THREE.SphereGeometry(0.3, 8, 6), stonePlate, [0, 0.1, 0.04], [0, 0, 0], [1.04, 0.86, 0.82]),
        this.makeMesh(new THREE.SphereGeometry(0.22, 7, 6), stonePlate, [-0.32, 0.26, 0.02], [0, 0, 0.2], [1.1, 0.82, 0.96]),
        this.makeMesh(new THREE.SphereGeometry(0.22, 7, 6), stonePlate, [0.32, 0.26, 0.02], [0, 0, -0.2], [1.1, 0.82, 0.96]),
        this.makeMesh(makeCurveTube([[-0.3, 0.34, 0.06], [-0.4, 0.52, 0.14], [-0.44, 0.68, 0.22]], 0.056, 7, 6), hornIvory, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[0.3, 0.34, 0.06], [0.4, 0.52, 0.14], [0.44, 0.68, 0.22]], 0.056, 7, 6), hornIvory, [0, 0, 0]),
      );
    } else if (id === 'panther') {
      const violetSheen = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.38, roughness: 0.32 });
      socket.add(
        this.makeMesh(new THREE.ConeGeometry(0.072, 0.24, 6), violetSheen, [0, 0.28, -0.22], [-0.55, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.062, 0.2, 6), violetSheen, [0, 0.04, -0.24], [-0.55, 0, 0]),
      );
    } else if (id === 'frog') {
      const limeGlow = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.22, roughness: 0.32 });
      socket.add(
        this.makeMesh(new THREE.SphereGeometry(0.16, 7, 6), limeGlow, [0, 0.22, 0.17], [0, 0, 0], [1.15, 0.68, 0.58]),
      );
    } else if (id === 'rabbit') {
      const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
      const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
      const innerPink = this.createMat(0xe8a5ad, { roughness: 0.72 });
      if (!hasAnyTail) {
        socket.add(this.makeMesh(new THREE.SphereGeometry(0.16, 7, 6), furLight, [0, -0.28, -0.26]));
      }
      if (!hasAnyHead) {
        socket.add(
          this.makeMesh(new THREE.CapsuleGeometry(0.05, 0.42, 4, 7), furMain, [-0.12, 0.88, -0.06], [-0.26, 0, 0.22], [1, 1, 0.6]),
          this.makeMesh(new THREE.CapsuleGeometry(0.028, 0.32, 3, 6), innerPink, [-0.12, 0.88, -0.035], [-0.26, 0, 0.22], [1, 1, 0.45], false),
          this.makeMesh(new THREE.CapsuleGeometry(0.05, 0.42, 4, 7), furMain, [0.12, 0.88, -0.06], [-0.26, 0, -0.22], [1, 1, 0.6]),
          this.makeMesh(new THREE.CapsuleGeometry(0.028, 0.32, 3, 6), innerPink, [0.12, 0.88, -0.035], [-0.26, 0, -0.22], [1, 1, 0.45], false),
        );
      }
    }
  }

  private attachSecondaryBodyAccent(
    socket: THREE.Group,
    id: AnimalId,
    hasAnyTail: boolean,
    hasAnyHead: boolean,
  ): void {
    if (id === 'rhino') {
      const stonePlate = this.createMat(0x9ca3af, { surface: 'stone', roughness: 0.82, bumpScale: 0.16 });
      const hornIvory = this.createMat(0xebe3d0, { roughness: 0.4 });
      socket.add(
        this.makeMesh(new THREE.SphereGeometry(0.18, 7, 5), stonePlate, [-0.33, 0.28, 0.02], [0, 0, 0.2], [1.1, 0.72, 0.92]),
        this.makeMesh(new THREE.SphereGeometry(0.18, 7, 5), stonePlate, [0.33, 0.28, 0.02], [0, 0, -0.2], [1.1, 0.72, 0.92]),
        this.makeMesh(makeCurveTube([[-0.32, 0.36, 0.06], [-0.42, 0.56, 0.15]], 0.048, 6, 5), hornIvory, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[0.32, 0.36, 0.06], [0.42, 0.56, 0.15]], 0.048, 6, 5), hornIvory, [0, 0, 0]),
      );
    } else if (id === 'panther') {
      const violetSheen = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.38, roughness: 0.32 });
      socket.add(
        this.makeMesh(new THREE.ConeGeometry(0.065, 0.22, 6), violetSheen, [0, 0.28, -0.22], [-0.55, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.055, 0.18, 6), violetSheen, [0, 0.06, -0.24], [-0.55, 0, 0]),
      );
    } else if (id === 'frog') {
      const limeGlow = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.25, roughness: 0.32 });
      socket.add(
        this.makeMesh(new THREE.SphereGeometry(0.11, 6, 5), limeGlow, [-0.26, 0.28, 0.1]),
        this.makeMesh(new THREE.SphereGeometry(0.11, 6, 5), limeGlow, [0.26, 0.28, 0.1]),
      );
    } else if (id === 'rabbit' && !hasAnyTail && !hasAnyHead) {
      const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
      socket.add(this.makeMesh(new THREE.SphereGeometry(0.15, 7, 5), furLight, [0, -0.28, -0.26]));
    }
  }

  // ===========================================================================
  // 3. HEAD SUB-ANCHORS: FACE (1 PRIMARY) + CROWN (ANTLERS) + LOWER TUSKS
  // ===========================================================================
  private buildPrimaryBeastHead(socket: THREE.Group, id: AnimalId): void {
    const group = new THREE.Group();

    if (id === 'lion') {
      const maneGold = this.createMat(0x9a4b1f, { surface: 'fur', roughness: 0.86, bumpScale: 0.12 });
      const maneDark = this.createMat(0x6b2f12, { surface: 'fur', roughness: 0.9, bumpScale: 0.12 });
      const furTawny = this.createMat(0xd99b38, { surface: 'fur', roughness: 0.8 });
      const darkNose = this.createMat(0x241812, { roughness: 0.32 });
      const eyeGold = this.createMat(0xfacc15, { emissive: 0xf59e0b, emissiveIntensity: 0.65, roughness: 0.2 });

      group.add(
        // Neck & full lion cranium + layered mane
        this.makeMesh(new THREE.CylinderGeometry(0.13, 0.16, 0.22, 8), furTawny, [0, -0.34, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.24, 8, 7), furTawny, [0, -0.18, 0.04], [0, 0, 0], [0.96, 0.96, 1.06]),
        this.makeMesh(new THREE.SphereGeometry(0.38, 9, 7), maneGold, [0, -0.2, -0.05], [0, 0, 0], [1.18, 1.12, 0.78]),
        this.makeMesh(new THREE.SphereGeometry(0.34, 8, 7), maneDark, [0, -0.24, -0.13], [0, 0.4, 0], [1.24, 1.16, 0.72]),
        this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.16, 4, 7), furTawny, [0, -0.22, 0.24], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), darkNose, [0, -0.19, 0.38]),
        this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGold, [-0.11, -0.12, 0.23], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGold, [0.11, -0.12, 0.23], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), furTawny, [-0.2, 0.06, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
        this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), furTawny, [0.2, 0.06, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
      );
      socket.add(group);
      return;
    }

    if (id === 'hippo') {
      const skin = this.createMat(0x6e5f75, { surface: 'hide', roughness: 0.74, bumpScale: 0.14 });
      const inner = this.createMat(0xd4b8c7, { roughness: 0.62 });
      const tusk = this.createMat(0xf5f0e1, { roughness: 0.3 });
      const eyeMat = this.createMat(0xfacc15, { emissive: 0xca8a04, emissiveIntensity: 0.45, roughness: 0.22 });
      group.add(
        this.makeMesh(new THREE.CylinderGeometry(0.16, 0.19, 0.24, 8), skin, [0, -0.34, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.25, 8, 7), skin, [0, -0.18, 0.02], [0, 0, 0], [1.06, 0.96, 1.08]),
        this.makeMesh(new THREE.CapsuleGeometry(0.16, 0.22, 4, 8), skin, [0, -0.24, 0.24], [0, 0, Math.PI / 2], [0.88, 1.0, 1.15]),
        this.makeMesh(new THREE.SphereGeometry(0.13, 7, 5), inner, [0, -0.3, 0.28], [0, 0, 0], [1.3, 0.34, 0.92]),
        this.makeMesh(makeCurveTube([[-0.16, -0.28, 0.34], [-0.2, -0.17, 0.4], [-0.18, -0.06, 0.4]], 0.036, 6, 5), tusk, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[0.16, -0.28, 0.34], [0.2, -0.17, 0.4], [0.18, -0.06, 0.4]], 0.036, 6, 5), tusk, [0, 0, 0]),
        this.makeMesh(new THREE.SphereGeometry(0.035, 6, 5), eyeMat, [-0.13, -0.09, 0.21], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.035, 6, 5), eyeMat, [0.13, -0.09, 0.21], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), skin, [-0.18, 0.04, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), skin, [0.18, 0.04, -0.02]),
      );
      socket.add(group);
      return;
    }

    // Wolf or Snow Wolf full head replacement
    const frosty = id === 'snow_wolf';
    const furMain = this.createMat(frosty ? 0xdbeafe : 0x6d7682, { surface: 'fur', roughness: 0.84 });
    const furLight = this.createMat(frosty ? 0xf8fafc : 0xcbd5e1, { surface: 'fur', roughness: 0.86 });
    const darkNose = this.createMat(0x1e242c, { roughness: 0.32 });
    const fangWhite = this.createMat(frosty ? 0xe0f2fe : 0xf8fafc, { roughness: 0.28 });
    const eyeCol = frosty ? 0x38bdf8 : 0xf59e0b;
    const eyeGlow = this.createMat(eyeCol, { emissive: eyeCol, emissiveIntensity: 0.78, roughness: 0.22 });

    group.add(
      this.makeMesh(new THREE.CylinderGeometry(0.12, 0.15, 0.22, 8), furMain, [0, -0.34, -0.02]),
      this.makeMesh(new THREE.SphereGeometry(0.225, 8, 7), furMain, [0, -0.18, 0.02], [0, 0, 0], [0.96, 0.94, 1.08]),
      this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.22, 4, 7), furMain, [0, -0.21, 0.26], [Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.CapsuleGeometry(0.072, 0.18, 4, 7), furLight, [0, -0.28, 0.23], [Math.PI / 2, 0, 0], [1.0, 1.0, 0.65]),
      this.makeMesh(new THREE.SphereGeometry(0.05, 6, 5), darkNose, [0, -0.18, 0.43]),
      this.makeMesh(new THREE.ConeGeometry(0.028, 0.1, 5), fangWhite, [-0.07, -0.31, 0.36], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.028, 0.1, 5), fangWhite, [0.07, -0.31, 0.36], [Math.PI, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGlow, [-0.11, -0.13, 0.22], [0, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGlow, [0.11, -0.13, 0.22], [0, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.ConeGeometry(0.082, 0.26, 6), furMain, [-0.15, 0.08, -0.02], [-0.1, 0, 0.22]),
      this.makeMesh(new THREE.ConeGeometry(0.082, 0.26, 6), furMain, [0.15, 0.08, -0.02], [-0.1, 0, -0.22]),
      this.makeMesh(new THREE.SphereGeometry(0.24, 8, 6), furLight, [0, -0.33, -0.11], [0, 0, 0], [1.2, 0.72, 0.84]),
    );
    socket.add(group);
  }

  /** Secondary head_face species NEVER adds a second snout — only non-overlapping mane/ear/eye accents! */
  private attachSecondaryFaceAccent(socket: THREE.Group, id: AnimalId): void {
    if (id === 'lion') {
      const maneGold = this.createMat(0x9a4b1f, { surface: 'fur', roughness: 0.86 });
      socket.add(
        this.makeMesh(new THREE.TorusGeometry(0.32, 0.085, 6, 12), maneGold, [0, -0.2, -0.08], [0, 0, 0], [1.08, 1.05, 0.75]),
      );
    } else if (id === 'snow_wolf') {
      const frostEar = this.createMat(0x7dd3fc, { emissive: 0x0284c7, emissiveIntensity: 0.45, roughness: 0.3 });
      socket.add(
        this.makeMesh(new THREE.ConeGeometry(0.062, 0.22, 5), frostEar, [-0.17, 0.11, -0.06], [-0.18, 0, 0.3]),
        this.makeMesh(new THREE.ConeGeometry(0.062, 0.22, 5), frostEar, [0.17, 0.11, -0.06], [-0.18, 0, -0.3]),
      );
    } else if (id === 'wolf') {
      const furGray = this.createMat(0x6d7682, { surface: 'fur', roughness: 0.84 });
      socket.add(
        this.makeMesh(new THREE.ConeGeometry(0.065, 0.22, 5), furGray, [-0.18, 0.1, -0.06], [-0.18, 0, 0.32]),
        this.makeMesh(new THREE.ConeGeometry(0.065, 0.22, 5), furGray, [0.18, 0.1, -0.06], [-0.18, 0, -0.32]),
      );
    } else if (id === 'hippo') {
      const crest = this.createMat(0x6e5f75, { surface: 'hide', roughness: 0.72 });
      socket.add(
        this.makeMesh(new THREE.SphereGeometry(0.11, 6, 5), crest, [0, 0.04, -0.06], [0, 0, 0], [1.4, 0.55, 1.1]),
      );
    }
  }

  private attachDeerAntlers(socket: THREE.Group, elevated: boolean): void {
    const group = new THREE.Group();
    const antlerMat = this.createMat(0xe0cfa9, { surface: 'bark', roughness: 0.72, bumpScale: 0.1 });
    const yLift = elevated ? 0.14 : 0.02;
    const xSpread = elevated ? 0.18 : 0.11;

    for (const side of [-1, 1] as const) {
      const branch = new THREE.Group();
      branch.position.set(side * xSpread, yLift, -0.02);
      branch.add(
        this.makeMesh(makeCurveTube([[0, 0, 0], [side * 0.16, 0.28, -0.02], [side * 0.3, 0.62, 0.04], [side * 0.36, 0.84, 0.08]], 0.032, 8, 6), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.14, 0.26, 0], [side * 0.22, 0.38, 0.22]], 0.022, 5, 5), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.26, 0.48, 0.02], [side * 0.48, 0.56, -0.08]], 0.02, 5, 5), antlerMat, [0, 0, 0]),
      );
      group.add(branch);
    }
    socket.add(group);
  }

  private attachBoarTusks(socket: THREE.Group, hasBeastFace: boolean): void {
    const group = new THREE.Group();
    const tuskIvory = this.createMat(0xf4ead5, { roughness: 0.32 });
    const sideX = hasBeastFace ? 0.21 : 0.14;
    const frontZ = hasBeastFace ? 0.32 : 0.21;
    const baseY = -0.3;

    group.add(
      this.makeMesh(makeCurveTube([[-sideX * 0.72, baseY, frontZ - 0.04], [-sideX * 1.18, baseY + 0.1, frontZ + 0.06], [-sideX * 1.02, baseY + 0.26, frontZ + 0.08]], 0.032, 7, 5), tuskIvory, [0, 0, 0]),
      this.makeMesh(makeCurveTube([[sideX * 0.72, baseY, frontZ - 0.04], [sideX * 1.18, baseY + 0.1, frontZ + 0.06], [sideX * 1.02, baseY + 0.26, frontZ + 0.08]], 0.032, 7, 5), tuskIvory, [0, 0, 0]),
    );
    socket.add(group);
  }

  // ===========================================================================
  // 4. BACK SUB-ANCHORS: CENTER SHELL + WIDE SCAPULA WINGS (MAX 1 PAIR!)
  // ===========================================================================
  private attachTurtleShell(socket: THREE.Group): void {
    const group = new THREE.Group();
    const shellRimMat = this.createMat(0xa59b7c, { surface: 'stone', roughness: 0.82, bumpScale: 0.14 });
    const shellStoneMat = this.createMat(0x556b52, { surface: 'scales', roughness: 0.72, bumpScale: 0.18 });
    const ridgeMat = this.createMat(0x7d8476, { surface: 'stone', roughness: 0.86, bumpScale: 0.18 });

    group.add(
      this.makeMesh(new THREE.CylinderGeometry(0.46, 0.5, 0.14, 10), shellRimMat, [0, -0.06, -0.14], [Math.PI / 2, 0, 0], [0.92, 1.0, 1.16]),
      this.makeMesh(new THREE.SphereGeometry(0.46, 9, 7), shellStoneMat, [0, -0.06, -0.18], [0, 0, 0], [0.92, 1.14, 0.66]),
      this.makeMesh(new THREE.ConeGeometry(0.12, 0.24, 6), ridgeMat, [0, 0.16, -0.46], [-Math.PI / 2 + 0.15, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.13, 0.26, 6), ridgeMat, [0, -0.12, -0.49], [-Math.PI / 2, 0, 0]),
      this.makeMesh(new THREE.ConeGeometry(0.11, 0.22, 6), ridgeMat, [0, -0.36, -0.44], [-Math.PI / 2 - 0.2, 0, 0]),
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
      noRim: true,
    });
    const dome = this.makeMesh(new THREE.SphereGeometry(1.18, 12, 9), auraMat, [0, -0.02, 0], [0, 0, 0], [1, 1.05, 1], false);
    dome.name = 'shell_guard_aura';
    dome.visible = false;
    socket.add(dome);
    return dome;
  }

  private buildPrimaryWings(
    socket: THREE.Group,
    primaryId: AnimalId,
    hasTurtleShell: boolean,
    secondaryWingIds: readonly AnimalId[],
  ): [THREE.Group, THREE.Group] {
    const isIce = primaryId === 'ice_eagle';
    const isOwl = primaryId === 'owl';
    const hasIceAccent = secondaryWingIds.includes('ice_eagle');
    const hasOwlAccent = secondaryWingIds.includes('owl');

    const wingMain = this.createMat(isIce ? 0xbce3f7 : isOwl ? 0x7d6552 : 0x6c462b, {
      surface: 'feathers',
      roughness: isIce ? 0.46 : 0.78,
      bumpScale: 0.1,
    });
    const wingCream = this.createMat(
      isIce ? 0xf8fafc : hasOwlAccent ? 0xf4e3c1 : 0xf0dfc2,
      { surface: 'feathers', roughness: 0.74, bumpScale: 0.08 },
    );
    const wingTip = this.createMat(
      isIce || hasIceAccent ? 0x0284c7 : isOwl ? 0x4b3b30 : 0x3f2616,
      {
        surface: 'feathers',
        roughness: isIce || hasIceAccent ? 0.34 : 0.82,
        emissive: isIce || hasIceAccent ? 0x0369a1 : 0x000000,
        emissiveIntensity: isIce || hasIceAccent ? 0.3 : 0,
        bumpScale: 0.1,
      },
    );

    // Wide scapula mount (±0.48 when shell active, ±0.30 otherwise) angled cleanly backward-outward
    const rootX = hasTurtleShell ? 0.48 : 0.3;
    const rootZ = hasTurtleShell ? -0.22 : -0.09;

    const buildWing = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * rootX, 0.08, rootZ);
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.4, 8, 6), wingMain, [side * 0.38, 0.04, -0.06], [0.08, -side * 0.22, side * 0.1], [1.05, 0.17, 0.58]),
        this.makeMesh(new THREE.SphereGeometry(0.3, 7, 5), wingCream, [side * 0.34, 0.08, 0.03], [0.08, -side * 0.22, side * 0.1], [0.98, 0.15, 0.36]),
        this.makeMesh(new THREE.SphereGeometry(0.42, 8, 6), wingTip, [side * 1.02, 0.1, -0.18], [0.06, -side * 0.32, side * 0.04], [1.02, 0.13, 0.46]),
        this.makeMesh(new THREE.CapsuleGeometry(0.056, 0.34, 3, 6), wingTip, [side * 1.44, 0.12, -0.28], [0.05, -side * 0.4, Math.PI / 2 - side * 0.08], [0.55, 1, 1]),
      );
      socket.add(pivot);
      return pivot;
    };
    return [buildWing(-1), buildWing(1)];
  }

  // ===========================================================================
  // 5. TAIL SUB-ANCHORS: HIGH SCORPION + MAX 1 LOW TAIL + TIP ACCENTS
  // ===========================================================================
  private attachScorpionTail(socket: THREE.Group, hasTurtleShell: boolean): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.04, hasTurtleShell ? -0.24 : -0.04);

    const chitinMain = this.createMat(0x5c2224, { surface: 'chitin', roughness: 0.34, metalness: 0.18, bumpScale: 0.12 });
    const chitinDark = this.createMat(0x3b1418, { surface: 'chitin', roughness: 0.3, metalness: 0.2, bumpScale: 0.12 });
    const accentOrange = this.createMat(0xe6882e, { surface: 'chitin', roughness: 0.32, metalness: 0.15 });
    const venomGlow = this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.95, roughness: 0.2 });

    pivot.add(
      this.makeMesh(
        makeCurveTube([[0, 0.04, 0], [0, 0.4, -0.36], [0, 0.94, -0.44], [0, 1.38, -0.2], [0, 1.54, 0.26]], 0.1, 12, 7),
        chitinMain,
        [0, 0, 0],
      ),
      this.makeMesh(new THREE.TorusGeometry(0.11, 0.024, 5, 10), chitinDark, [0, 0.42, -0.37], [Math.PI / 2 + 0.25, 0, 0]),
      this.makeMesh(new THREE.TorusGeometry(0.105, 0.024, 5, 10), chitinDark, [0, 0.88, -0.44], [Math.PI / 2 - 0.1, 0, 0]),
      this.makeMesh(new THREE.TorusGeometry(0.1, 0.024, 5, 10), accentOrange, [0, 1.32, -0.24], [Math.PI / 2 - 0.65, 0, 0]),
      this.makeMesh(new THREE.SphereGeometry(0.14, 8, 6), accentOrange, [0, 1.54, 0.26], [0, 0, 0], [0.95, 0.95, 1.18]),
      this.makeMesh(new THREE.ConeGeometry(0.068, 0.34, 6), venomGlow, [0, 1.48, 0.5], [Math.PI / 2 + 0.35, 0, 0]),
    );
    socket.add(pivot);
    return pivot;
  }

  private buildPrimaryLowTail(
    socket: THREE.Group,
    primaryId: AnimalId,
    hasScorpion: boolean,
    secondaryTailIds: readonly AnimalId[],
  ): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(0, hasScorpion ? -0.18 : -0.06, hasScorpion ? -0.14 : -0.06);

    if (primaryId === 'crocodile') {
      const olive = this.createMat(0x3b5c36, { surface: 'scales', roughness: 0.46, bumpScale: 0.14 });
      const ridge = this.createMat(0x243b22, { surface: 'scales', roughness: 0.52, bumpScale: 0.14 });
      pivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.145, 0.52, 4, 8), olive, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.1, 1.0, 0.72]),
        this.makeMesh(new THREE.ConeGeometry(0.135, 1.22, 7), ridge, [0, -0.09, -1.22], [-Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.06, 0.16, 6), ridge, [0, 0.12, -0.38]),
        this.makeMesh(new THREE.ConeGeometry(0.052, 0.14, 6), ridge, [0, 0.06, -0.84]),
      );
    } else if (primaryId === 'komodo') {
      const scale = this.createMat(0x5d5743, { surface: 'scales', roughness: 0.5, bumpScale: 0.15 });
      const crest = this.createMat(0xd97706, { roughness: 0.45 });
      pivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.54, 4, 8), scale, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.05, 1.0, 0.82]),
        this.makeMesh(new THREE.ConeGeometry(0.145, 1.06, 7), scale, [0, -0.1, -1.14], [-Math.PI / 2 + 0.06, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.06, 0.18, 6), crest, [0, 0.13, -0.34]),
        this.makeMesh(new THREE.ConeGeometry(0.052, 0.15, 6), crest, [0, 0.06, -0.78]),
      );
    } else if (primaryId === 'cobra') {
      const scaleGreen = this.createMat(0x265c3a, { surface: 'scales', roughness: 0.4, bumpScale: 0.14 });
      const stripeNeon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.35, roughness: 0.35 });
      pivot.add(
        this.makeMesh(
          makeCurveTube([[0, -0.02, 0], [0.08, -0.12, -0.45], [-0.08, -0.2, -0.98], [0.06, -0.24, -1.5]], 0.105, 12, 7),
          scaleGreen,
          [0, 0, 0],
        ),
        this.makeMesh(new THREE.TorusGeometry(0.108, 0.02, 5, 10), stripeNeon, [0.06, -0.14, -0.56], [0, 0.2, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.ConeGeometry(0.085, 0.4, 6), scaleGreen, [0.06, -0.25, -1.68], [-Math.PI / 2, 0.15, 0]),
      );
    } else {
      // Fox or Arctic Fox fluffy brush tail
      const frosty = primaryId === 'arctic_fox';
      const fur = this.createMat(frosty ? 0xeef6fc : 0xd96827, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
      const tip = this.createMat(frosty ? 0x7dd3fc : 0xfaf0e6, {
        surface: 'fur',
        roughness: 0.72,
        emissive: frosty ? 0x0284c7 : 0x000000,
        emissiveIntensity: frosty ? 0.25 : 0,
      });
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.21, 8, 7), fur, [0, 0.02, -0.34], [0.1, 0, 0], [0.95, 0.9, 1.72]),
        this.makeMesh(new THREE.ConeGeometry(0.16, 0.44, 7), tip, [0, 0.04, -0.8], [-Math.PI / 2 + 0.1, 0, 0]),
      );
    }

    // Secondary low-tail species add non-overlapping ring/tip/spine accents (zero second tail!)
    for (const sec of secondaryTailIds) {
      if (sec === 'cobra') {
        const neon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.45, roughness: 0.3 });
        pivot.add(this.makeMesh(new THREE.TorusGeometry(0.125, 0.022, 5, 10), neon, [0, -0.05, -0.55], [0, 0, 0], [1, 1, 1], false));
      } else if (sec === 'arctic_fox') {
        const frost = this.createMat(0x7dd3fc, { emissive: 0x0284c7, emissiveIntensity: 0.4, roughness: 0.28 });
        pivot.add(this.makeMesh(new THREE.ConeGeometry(0.11, 0.32, 6), frost, [0, -0.06, -1.15], [-Math.PI / 2, 0, 0]));
      } else if (sec === 'crocodile' || sec === 'komodo') {
        const fin = this.createMat(sec === 'komodo' ? 0xd97706 : 0x243b22, { surface: 'scales', roughness: 0.5 });
        pivot.add(
          this.makeMesh(new THREE.ConeGeometry(0.055, 0.18, 5), fin, [0, 0.14, -0.45]),
          this.makeMesh(new THREE.ConeGeometry(0.045, 0.15, 5), fin, [0, 0.1, -0.82]),
        );
      }
    }

    socket.add(pivot);
    return pivot;
  }
}
