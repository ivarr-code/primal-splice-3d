import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';

export type SocketName =
  | 'socket_head'
  | 'socket_back'
  | 'socket_arms'
  | 'socket_tail'
  | 'socket_body';

export interface PlayerRigParts {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  torsoGroup: THREE.Group;
  headGroup: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  sockets: Record<SocketName, THREE.Group>;
  materials: THREE.MeshStandardMaterial[];
}

export interface AnimalRigParts {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  material: THREE.MeshStandardMaterial;
  limbs: THREE.Object3D[];
  wings?: [THREE.Object3D, THREE.Object3D];
  tailPivot?: THREE.Object3D;
  claws?: [THREE.Object3D, THREE.Object3D];
  nightEyes?: THREE.Mesh;
  hpBarGroup: THREE.Group;
  hpBarFill: THREE.Mesh;
  hpBarHeight: number;
}

interface AnimalGeometrySet {
  body: THREE.BufferGeometry;
  limb?: THREE.BufferGeometry;
  limbOffsets?: Array<[number, number, number]>;
  leftWing?: THREE.BufferGeometry;
  rightWing?: THREE.BufferGeometry;
  wingY?: number;
  wingX?: number;
  tail?: THREE.BufferGeometry;
  tailPos?: [number, number, number];
  leftClaw?: THREE.BufferGeometry;
  rightClaw?: THREE.BufferGeometry;
  clawPos?: [number, number, number];
  nightEyesGeo?: THREE.BufferGeometry;
  nightEyesColor?: number;
  hpBarHeight: number;
}

interface ColoredPart {
  geometry: THREE.BufferGeometry;
  color: number;
  position?: [number, number, number];
  rotation?: [number, number, number];
  scale?: [number, number, number];
}

function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const colors: number[] = [];
  const positions: number[] = [];
  const normals: number[] = [];

  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const col = new THREE.Color();

  for (const part of parts) {
    const geom = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();

    pos.set(...(part.position ?? [0, 0, 0]));
    euler.set(...(part.rotation ?? [0, 0, 0]));
    quat.setFromEuler(euler);
    scl.set(...(part.scale ?? [1, 1, 1]));
    matrix.compose(pos, quat, scl);
    geom.applyMatrix4(matrix);
    geom.computeVertexNormals();

    const posAttr = geom.getAttribute('position');
    const normAttr = geom.getAttribute('normal');
    col.setHex(part.color);

    for (let i = 0; i < posAttr.count; i++) {
      positions.push(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
      normals.push(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
      colors.push(col.r, col.g, col.b);
    }

    prepared.push(geom);
  }

  for (const g of prepared) {
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

export class AssetFactory {
  private readonly sharedPropMaterial: THREE.MeshStandardMaterial;
  private readonly animalGeoCache = new Map<AnimalId, AnimalGeometrySet>();
  private readonly sharedDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  private readonly hpBgGeo: THREE.PlaneGeometry;
  private readonly hpFillGeo: THREE.PlaneGeometry;
  private readonly hpBgMat: THREE.MeshBasicMaterial;
  private readonly orbCrystalGeo: THREE.OctahedronGeometry;
  private readonly orbRingGeo: THREE.TorusGeometry;
  private readonly orbBeaconGeo: THREE.CylinderGeometry;
  private readonly projectileGeo: THREE.IcosahedronGeometry;
  private readonly slashArcGeo: THREE.BufferGeometry;
  private readonly particleGeo: THREE.OctahedronGeometry;

  constructor() {
    this.sharedPropMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.88,
      metalness: 0.04,
    });

    this.hpBgGeo = new THREE.PlaneGeometry(1.24, 0.16);
    this.hpFillGeo = new THREE.PlaneGeometry(1.16, 0.1);
    // Shift fill origin to left edge so scaling X shrinks cleanly right-to-left
    this.hpFillGeo.translate(0.58, 0, 0);

    this.hpBgMat = new THREE.MeshBasicMaterial({
      color: 0x0f1720,
      transparent: true,
      opacity: 0.78,
      depthTest: false,
      side: THREE.DoubleSide,
    });

    this.orbCrystalGeo = new THREE.OctahedronGeometry(0.36, 0);
    this.orbRingGeo = new THREE.TorusGeometry(0.58, 0.045, 6, 18);
    this.orbRingGeo.rotateX(Math.PI / 2);
    this.orbBeaconGeo = new THREE.CylinderGeometry(0.14, 0.42, 15, 8, 1, true);
    this.orbBeaconGeo.translate(0, 7.5, 0);
    this.projectileGeo = new THREE.IcosahedronGeometry(0.28, 0);

    this.slashArcGeo = this.createSlashArcGeometry();
    this.particleGeo = new THREE.OctahedronGeometry(0.12, 0);

    this.sharedDisposables.push(
      this.hpBgGeo,
      this.hpFillGeo,
      this.hpBgMat,
      this.orbCrystalGeo,
      this.orbRingGeo,
      this.orbBeaconGeo,
      this.projectileGeo,
      this.slashArcGeo,
      this.particleGeo,
    );
  }

  getOrbCrystalGeometry(): THREE.BufferGeometry {
    return this.orbCrystalGeo;
  }

  getOrbRingGeometry(): THREE.BufferGeometry {
    return this.orbRingGeo;
  }

  getOrbBeaconGeometry(): THREE.BufferGeometry {
    return this.orbBeaconGeo;
  }

  getProjectileGeometry(): THREE.BufferGeometry {
    return this.projectileGeo;
  }

  getSlashArcGeometry(): THREE.BufferGeometry {
    return this.slashArcGeo;
  }

  getParticleGeometry(): THREE.BufferGeometry {
    return this.particleGeo;
  }

  getPropMaterial(): THREE.MeshStandardMaterial {
    return this.sharedPropMaterial;
  }

  createFlatMaterial(color: number, roughness = 0.82, metalness = 0.05): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      color,
      flatShading: true,
      roughness,
      metalness,
    });
  }

  /**
   * Builds a stylized low-poly human character rig with feet resting at y = 0,
   * facing +Z, and 5 empty THREE.Group mutation sockets ready for Phase 3.
   */
  createBaseHumanRig(): PlayerRigParts {
    const root = new THREE.Group();
    root.name = 'player_root';

    const bodyPivot = new THREE.Group();
    bodyPivot.name = 'body_pivot';
    root.add(bodyPivot);

    const skinMat = this.createFlatMaterial(0xf1c29b, 0.78);
    const hairMat = this.createFlatMaterial(0x3a2820, 0.9);
    const tunicMat = this.createFlatMaterial(0x2d8a7e, 0.8);
    const vestAccentMat = this.createFlatMaterial(0xd99b43, 0.75);
    const pantsMat = this.createFlatMaterial(0x424d5c, 0.85);
    const bootMat = this.createFlatMaterial(0x523626, 0.9);
    const eyeMat = this.createFlatMaterial(0x1e242b, 0.4);

    // Pelvis / hip anchor (y = 0.78)
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.3), pantsMat);
    pelvis.position.set(0, 0.78, 0);
    pelvis.castShadow = true;
    pelvis.receiveShadow = true;
    bodyPivot.add(pelvis);

    // Torso group attached above pelvis (y = 0.88)
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, 0.88, 0);
    bodyPivot.add(torsoGroup);

    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.64, 0.34), tunicMat);
    chest.position.set(0, 0.32, 0);
    chest.castShadow = true;
    chest.receiveShadow = true;
    torsoGroup.add(chest);

    // Belt + shoulder strap accent for visual clarity
    const belt = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.1, 0.36), bootMat);
    belt.position.set(0, 0.04, 0);
    belt.castShadow = true;
    torsoGroup.add(belt);

    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.11, 0.05), vestAccentMat);
    buckle.position.set(0, 0.04, 0.17);
    torsoGroup.add(buckle);

    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.26), vestAccentMat);
    collar.position.set(0, 0.64, 0.02);
    torsoGroup.add(collar);

    // Head group attached at neck (y = 0.68 relative to torso)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.68, 0);
    torsoGroup.add(headGroup);

    const headMesh = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), skinMat);
    headMesh.scale.set(0.95, 1.05, 0.95);
    headMesh.position.set(0, 0.22, 0);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    headGroup.add(headMesh);

    const hairCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.255, 0), hairMat);
    hairCap.scale.set(0.98, 0.62, 1.02);
    hairCap.position.set(0, 0.33, -0.02);
    hairCap.castShadow = true;
    headGroup.add(hairCap);

    // Subtle eyes on +Z face so facing direction reads clearly
    const leftEye = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), eyeMat);
    leftEye.position.set(-0.08, 0.22, 0.2);
    const rightEye = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.04), eyeMat);
    rightEye.position.set(0.08, 0.22, 0.2);
    headGroup.add(leftEye, rightEye);

    // Arms (attached at shoulders on torsoGroup)
    const createArm = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.39, 0.56, 0);

      const upper = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.34, 0.17), tunicMat);
      upper.position.set(0, -0.14, 0);
      upper.castShadow = true;
      pivot.add(upper);

      const forearm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.3, 0.14), skinMat);
      forearm.position.set(0, -0.43, 0.01);
      forearm.castShadow = true;
      pivot.add(forearm);

      return pivot;
    };

    const leftArmPivot = createArm(-1);
    const rightArmPivot = createArm(1);
    torsoGroup.add(leftArmPivot, rightArmPivot);

    // Legs (attached at hips on bodyPivot, y = 0.72 down to 0)
    const createLeg = (side: -1 | 1): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.15, 0.72, 0);

      const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.48, 0.21), pantsMat);
      thigh.position.set(0, -0.24, 0);
      thigh.castShadow = true;
      thigh.receiveShadow = true;
      pivot.add(thigh);

      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.24, 0.27), bootMat);
      boot.position.set(0, -0.6, 0.03);
      boot.castShadow = true;
      boot.receiveShadow = true;
      pivot.add(boot);

      return pivot;
    };

    const leftLegPivot = createLeg(-1);
    const rightLegPivot = createLeg(1);
    bodyPivot.add(leftLegPivot, rightLegPivot);

    // 5 Empty Mutation Sockets (Phase 3 ready)
    const socketHead = new THREE.Group();
    socketHead.name = 'socket_head';
    socketHead.position.set(0, 0.42, 0);
    headGroup.add(socketHead);

    const socketBack = new THREE.Group();
    socketBack.name = 'socket_back';
    socketBack.position.set(0, 0.42, -0.2);
    torsoGroup.add(socketBack);

    const socketArms = new THREE.Group();
    socketArms.name = 'socket_arms';
    socketArms.position.set(0, 0.52, 0);
    torsoGroup.add(socketArms);

    const socketTail = new THREE.Group();
    socketTail.name = 'socket_tail';
    socketTail.position.set(0, 0.78, -0.18);
    bodyPivot.add(socketTail);

    const socketBody = new THREE.Group();
    socketBody.name = 'socket_body';
    socketBody.position.set(0, 0.32, 0);
    torsoGroup.add(socketBody);

    return {
      root,
      bodyPivot,
      torsoGroup,
      headGroup,
      leftArmPivot,
      rightArmPivot,
      leftLegPivot,
      rightLegPivot,
      sockets: {
        socket_head: socketHead,
        socket_back: socketBack,
        socket_arms: socketArms,
        socket_tail: socketTail,
        socket_body: socketBody,
      },
      materials: [skinMat, hairMat, tunicMat, vestAccentMat, pantsMat, bootMat],
    };
  }

  /**
   * Instantiates a procedural low-poly animal rig with cached species geometries,
   * one lightweight per-instance material (for hit flash & telegraph), and mini HP bar.
   */
  createAnimalRig(animal: AnimalData): AnimalRigParts {
    const geoSet = this.getOrCreateAnimalGeometrySet(animal);
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.84,
      metalness: 0.05,
    });

    const root = new THREE.Group();
    root.name = `animal_${animal.id}`;

    const bodyGroup = new THREE.Group();
    if (animal.bossScale && animal.bossScale !== 1) {
      bodyGroup.scale.setScalar(animal.bossScale);
    }
    root.add(bodyGroup);

    const bodyMesh = new THREE.Mesh(geoSet.body, material);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyGroup.add(bodyMesh);

    const limbs: THREE.Object3D[] = [];
    if (geoSet.limb && geoSet.limbOffsets) {
      for (const [lx, ly, lz] of geoSet.limbOffsets) {
        const pivot = new THREE.Group();
        pivot.position.set(lx, ly, lz);
        const legMesh = new THREE.Mesh(geoSet.limb, material);
        legMesh.castShadow = true;
        legMesh.receiveShadow = true;
        pivot.add(legMesh);
        bodyGroup.add(pivot);
        limbs.push(pivot);
      }
    }

    let wings: [THREE.Object3D, THREE.Object3D] | undefined;
    if (geoSet.leftWing && geoSet.rightWing) {
      const wx = geoSet.wingX ?? 0.25;
      const wy = geoSet.wingY ?? 0.35;

      const leftPivot = new THREE.Group();
      leftPivot.position.set(-wx, wy, 0.05);
      const leftMesh = new THREE.Mesh(geoSet.leftWing, material);
      leftMesh.castShadow = true;
      leftMesh.receiveShadow = true;
      leftPivot.add(leftMesh);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(wx, wy, 0.05);
      const rightMesh = new THREE.Mesh(geoSet.rightWing, material);
      rightMesh.castShadow = true;
      rightMesh.receiveShadow = true;
      rightPivot.add(rightMesh);

      bodyGroup.add(leftPivot, rightPivot);
      wings = [leftPivot, rightPivot];
    }

    let tailPivot: THREE.Object3D | undefined;
    if (geoSet.tail && geoSet.tailPos) {
      tailPivot = new THREE.Group();
      tailPivot.position.set(...geoSet.tailPos);
      const tailMesh = new THREE.Mesh(geoSet.tail, material);
      tailMesh.castShadow = true;
      tailMesh.receiveShadow = true;
      tailPivot.add(tailMesh);
      bodyGroup.add(tailPivot);
    }

    let claws: [THREE.Object3D, THREE.Object3D] | undefined;
    if (geoSet.leftClaw && geoSet.rightClaw && geoSet.clawPos) {
      const [cx, cy, cz] = geoSet.clawPos;
      const leftClawPivot = new THREE.Group();
      leftClawPivot.position.set(-cx, cy, cz);
      const lcMesh = new THREE.Mesh(geoSet.leftClaw, material);
      lcMesh.castShadow = true;
      lcMesh.receiveShadow = true;
      leftClawPivot.add(lcMesh);

      const rightClawPivot = new THREE.Group();
      rightClawPivot.position.set(cx, cy, cz);
      const rcMesh = new THREE.Mesh(geoSet.rightClaw, material);
      rcMesh.castShadow = true;
      rcMesh.receiveShadow = true;
      rightClawPivot.add(rcMesh);

      bodyGroup.add(leftClawPivot, rightClawPivot);
      claws = [leftClawPivot, rightClawPivot];
    }

    // Nighttime glowing eyes overlay for predators & Bosses (unlit MeshBasicMaterial)
    let nightEyes: THREE.Mesh | undefined;
    if (geoSet.nightEyesGeo) {
      const eyeGlowMat = new THREE.MeshBasicMaterial({
        color: geoSet.nightEyesColor ?? 0xfacc15,
        fog: false,
      });
      nightEyes = new THREE.Mesh(geoSet.nightEyesGeo, eyeGlowMat);
      nightEyes.visible = false;
      bodyGroup.add(nightEyes);
    }

    // Mini overhead HP bar (hidden until animal takes damage)
    const hpBarGroup = new THREE.Group();
    const scaledBarHeight = geoSet.hpBarHeight * (animal.bossScale ?? 1);
    hpBarGroup.position.set(0, scaledBarHeight, 0);
    hpBarGroup.visible = false;

    const bgMesh = new THREE.Mesh(this.hpBgGeo, this.hpBgMat);
    bgMesh.renderOrder = 10;

    const fillMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    const hpBarFill = new THREE.Mesh(this.hpFillGeo, fillMat);
    hpBarFill.position.set(-0.58, 0, 0.005);
    hpBarFill.renderOrder = 11;

    hpBarGroup.add(bgMesh, hpBarFill);
    root.add(hpBarGroup);

    return {
      root,
      bodyGroup,
      material,
      limbs,
      wings,
      tailPivot,
      claws,
      nightEyes,
      hpBarGroup,
      hpBarFill,
      hpBarHeight: scaledBarHeight,
    };
  }

  private getOrCreateAnimalGeometrySet(animal: AnimalData): AnimalGeometrySet {
    const existing = this.animalGeoCache.get(animal.id);
    if (existing) return existing;

    const built = this.buildAnimalGeometrySet(animal);
    this.attachPredatorNightEyes(animal, built);
    this.animalGeoCache.set(animal.id, built);
    return built;
  }

  /** Creates a single merged pair of glowing eye cubes for predators & Bosses at night. */
  private attachPredatorNightEyes(animal: AnimalData, set: AnimalGeometrySet): void {
    const specs: Partial<
      Record<AnimalId, { pos: [number, number, number]; size: number; color: number }>
    > = {
      wolf: { pos: [0.14, 0.94, 0.78], size: 0.065, color: 0xfacc15 },
      eagle: { pos: [0.15, 0.56, 0.65], size: 0.065, color: 0xfde047 },
      bear: { pos: [0.18, 1.22, 1.21], size: 0.075, color: 0xff5533 },
      cobra: { pos: [0.13, 1.2, 0.51], size: 0.07, color: 0xa3e635 },
      scorpion: { pos: [0.22, 0.56, 0.65], size: 0.085, color: 0xff4d4d },
      boss_alpha_bear: { pos: [0.2, 1.28, 1.29], size: 0.105, color: 0xff6b2b },
      boss_emperor_scorpion: { pos: [0.24, 0.6, 0.71], size: 0.115, color: 0xe879f9 },
    };

    const spec = specs[animal.id];
    if (!spec) return;

    const [ex, ey, ez] = spec.pos;
    const s = spec.size;
    set.nightEyesGeo = mergeColoredParts([
      { geometry: new THREE.BoxGeometry(s, s, s * 0.8), color: 0xffffff, position: [-ex, ey, ez] },
      { geometry: new THREE.BoxGeometry(s, s, s * 0.8), color: 0xffffff, position: [ex, ey, ez] },
    ]);
    set.nightEyesColor = spec.color;
  }

  private buildAnimalGeometrySet(animal: AnimalData): AnimalGeometrySet {
    const primary = animal.color;
    const accent = animal.accentColor;
    const dark = 0x1e2329;

    switch (animal.id) {
      case 'rabbit': {
        const body = mergeColoredParts([
          // Plump oval body
          { geometry: new THREE.DodecahedronGeometry(0.34, 0), color: primary, position: [0, 0.34, 0], scale: [0.88, 0.82, 1.18] },
          // Head
          { geometry: new THREE.DodecahedronGeometry(0.22, 0), color: primary, position: [0, 0.56, 0.34], scale: [0.92, 0.9, 1.0] },
          // Pink nose + eyes
          { geometry: new THREE.BoxGeometry(0.07, 0.06, 0.06), color: 0xe6959c, position: [0, 0.54, 0.54] },
          { geometry: new THREE.BoxGeometry(0.04, 0.05, 0.04), color: dark, position: [-0.14, 0.6, 0.44] },
          { geometry: new THREE.BoxGeometry(0.04, 0.05, 0.04), color: dark, position: [0.14, 0.6, 0.44] },
          // Tall unmistakable ears
          { geometry: new THREE.BoxGeometry(0.09, 0.42, 0.07), color: primary, position: [-0.1, 0.92, 0.28], rotation: [-0.18, 0, 0.14] },
          { geometry: new THREE.BoxGeometry(0.09, 0.42, 0.07), color: primary, position: [0.1, 0.92, 0.28], rotation: [-0.18, 0, -0.14] },
          { geometry: new THREE.BoxGeometry(0.05, 0.3, 0.03), color: 0xe8b2b6, position: [-0.1, 0.91, 0.31], rotation: [-0.18, 0, 0.14] },
          { geometry: new THREE.BoxGeometry(0.05, 0.3, 0.03), color: 0xe8b2b6, position: [0.1, 0.91, 0.31], rotation: [-0.18, 0, -0.14] },
          // Fluffy cotton tail
          { geometry: new THREE.IcosahedronGeometry(0.14, 0), color: accent, position: [0, 0.36, -0.4] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.12, 0.22, 0.18), color: accent, position: [0, -0.1, 0.02] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.18, 0.2, 0.2],
            [0.18, 0.2, 0.2],
            [-0.2, 0.22, -0.18],
            [0.2, 0.22, -0.18],
          ],
          hpBarHeight: 1.45,
        };
      }

      case 'deer': {
        const antlerColor = 0xdccbb0;
        const body = mergeColoredParts([
          // Slender torso
          { geometry: new THREE.BoxGeometry(0.54, 0.5, 1.12), color: primary, position: [0, 0.92, 0] },
          // Pale underbelly
          { geometry: new THREE.BoxGeometry(0.42, 0.14, 0.92), color: accent, position: [0, 0.68, 0] },
          // Neck
          { geometry: new THREE.BoxGeometry(0.24, 0.52, 0.28), color: primary, position: [0, 1.28, 0.48], rotation: [0.32, 0, 0] },
          // Head & snout
          { geometry: new THREE.BoxGeometry(0.26, 0.24, 0.42), color: primary, position: [0, 1.54, 0.68] },
          { geometry: new THREE.BoxGeometry(0.14, 0.1, 0.1), color: dark, position: [0, 1.52, 0.9] },
          // Ears
          { geometry: new THREE.BoxGeometry(0.18, 0.09, 0.08), color: primary, position: [-0.2, 1.66, 0.56], rotation: [0, 0, 0.35] },
          { geometry: new THREE.BoxGeometry(0.18, 0.09, 0.08), color: primary, position: [0.2, 1.66, 0.56], rotation: [0, 0, -0.35] },
          // Branching antlers (signature silhouette)
          { geometry: new THREE.CylinderGeometry(0.03, 0.045, 0.55, 5), color: antlerColor, position: [-0.16, 1.88, 0.56], rotation: [-0.15, 0, 0.35] },
          { geometry: new THREE.CylinderGeometry(0.025, 0.035, 0.32, 5), color: antlerColor, position: [-0.32, 2.02, 0.64], rotation: [0.35, 0, 0.7] },
          { geometry: new THREE.CylinderGeometry(0.02, 0.03, 0.26, 5), color: antlerColor, position: [-0.22, 2.15, 0.5], rotation: [-0.2, 0, 0.1] },
          { geometry: new THREE.CylinderGeometry(0.03, 0.045, 0.55, 5), color: antlerColor, position: [0.16, 1.88, 0.56], rotation: [-0.15, 0, -0.35] },
          { geometry: new THREE.CylinderGeometry(0.025, 0.035, 0.32, 5), color: antlerColor, position: [0.32, 2.02, 0.64], rotation: [0.35, 0, -0.7] },
          { geometry: new THREE.CylinderGeometry(0.02, 0.03, 0.26, 5), color: antlerColor, position: [0.22, 2.15, 0.5], rotation: [-0.2, 0, -0.1] },
          // Short tail
          { geometry: new THREE.BoxGeometry(0.12, 0.16, 0.18), color: accent, position: [0, 1.04, -0.6], rotation: [-0.4, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.12, 0.76, 0.12), color: primary, position: [0, -0.38, 0] },
          { geometry: new THREE.BoxGeometry(0.13, 0.12, 0.15), color: dark, position: [0, -0.72, 0.02] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.2, 0.76, 0.38],
            [0.2, 0.76, 0.38],
            [-0.2, 0.76, -0.38],
            [0.2, 0.76, -0.38],
          ],
          hpBarHeight: 2.5,
        };
      }

      case 'wolf': {
        const body = mergeColoredParts([
          // Sleek muscular body
          { geometry: new THREE.BoxGeometry(0.5, 0.44, 1.05), color: primary, position: [0, 0.68, 0] },
          // Ruff mane around shoulders
          { geometry: new THREE.DodecahedronGeometry(0.32, 0), color: accent, position: [0, 0.74, 0.36], scale: [1.0, 0.95, 0.9] },
          // Head & pointed predatory snout
          { geometry: new THREE.BoxGeometry(0.34, 0.3, 0.36), color: primary, position: [0, 0.88, 0.62] },
          { geometry: new THREE.BoxGeometry(0.19, 0.16, 0.32), color: accent, position: [0, 0.82, 0.86] },
          { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.08), color: dark, position: [0, 0.85, 1.02] },
          // Sharp amber eyes
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.04), color: 0xf59e0b, position: [-0.14, 0.94, 0.76] },
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.04), color: 0xf59e0b, position: [0.14, 0.94, 0.76] },
          // Pointed upright ears
          { geometry: new THREE.ConeGeometry(0.08, 0.24, 4), color: primary, position: [-0.13, 1.12, 0.56] },
          { geometry: new THREE.ConeGeometry(0.08, 0.24, 4), color: primary, position: [0.13, 1.12, 0.56] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.ConeGeometry(0.14, 0.68, 5), color: primary, position: [0, -0.08, -0.3], rotation: [-1.15, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.1, 0.25, 5), color: accent, position: [0, -0.18, -0.58], rotation: [-1.15, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.13, 0.54, 0.14), color: primary, position: [0, -0.27, 0] },
          { geometry: new THREE.BoxGeometry(0.14, 0.1, 0.18), color: accent, position: [0, -0.5, 0.03] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.19, 0.54, 0.36],
            [0.19, 0.54, 0.36],
            [-0.19, 0.54, -0.36],
            [0.19, 0.54, -0.36],
          ],
          tail,
          tailPos: [0, 0.78, -0.5],
          hpBarHeight: 1.65,
        };
      }

      case 'turtle': {
        const body = mergeColoredParts([
          // Lower plastron base
          { geometry: new THREE.CylinderGeometry(0.68, 0.72, 0.2, 7), color: 0x9e9577, position: [0, 0.32, 0], scale: [1.0, 1.0, 1.15] },
          // Heavy domed stone shell
          { geometry: new THREE.DodecahedronGeometry(0.76, 0), color: accent, position: [0, 0.62, 0], scale: [1.02, 0.74, 1.16] },
          // Armored rock ridge spikes on shell
          { geometry: new THREE.ConeGeometry(0.22, 0.36, 5), color: 0x626960, position: [0, 1.12, 0.12] },
          { geometry: new THREE.ConeGeometry(0.18, 0.3, 5), color: 0x626960, position: [0, 1.06, -0.26], rotation: [-0.25, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.16, 0.26, 5), color: 0x626960, position: [-0.36, 0.94, 0.02], rotation: [0, 0, 0.45] },
          { geometry: new THREE.ConeGeometry(0.16, 0.26, 5), color: 0x626960, position: [0.36, 0.94, 0.02], rotation: [0, 0, -0.45] },
          // Sturdy reptile head
          { geometry: new THREE.BoxGeometry(0.32, 0.26, 0.38), color: primary, position: [0, 0.46, 0.86] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: 0xfacc15, position: [-0.14, 0.52, 0.96] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: 0xfacc15, position: [0.14, 0.52, 0.96] },
          // Stubby tail
          { geometry: new THREE.ConeGeometry(0.1, 0.28, 4), color: primary, position: [0, 0.32, -0.88], rotation: [-1.4, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.14, 0.17, 0.34, 6), color: primary, position: [0, -0.17, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.52, 0.34, 0.44],
            [0.52, 0.34, 0.44],
            [-0.52, 0.34, -0.44],
            [0.52, 0.34, -0.44],
          ],
          hpBarHeight: 1.7,
        };
      }

      case 'eagle': {
        const body = mergeColoredParts([
          // Aerodynamic torso
          { geometry: new THREE.DodecahedronGeometry(0.36, 0), color: primary, position: [0, 0.35, 0], scale: [0.9, 0.82, 1.48] },
          // White crowned head
          { geometry: new THREE.DodecahedronGeometry(0.24, 0), color: accent, position: [0, 0.52, 0.52] },
          // Sharp golden hooked beak
          { geometry: new THREE.ConeGeometry(0.09, 0.28, 4), color: 0xf5b82e, position: [0, 0.48, 0.8], rotation: [Math.PI / 2 + 0.22, 0, 0] },
          // Eyes
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.05), color: dark, position: [-0.15, 0.56, 0.62] },
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.05), color: dark, position: [0.15, 0.56, 0.62] },
          // Tail feathers fan
          { geometry: new THREE.BoxGeometry(0.48, 0.07, 0.48), color: accent, position: [0, 0.32, -0.68], rotation: [0.12, 0, 0] },
          // Tucked talons
          { geometry: new THREE.ConeGeometry(0.07, 0.22, 4), color: 0xf5b82e, position: [-0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.07, 0.22, 4), color: 0xf5b82e, position: [0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
        ]);
        const leftWing = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.86, 0.09, 0.48), color: primary, position: [-0.43, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.62, 0.07, 0.36), color: 0x452b19, position: [-1.1, -0.02, -0.06], rotation: [0, 0.16, -0.08] },
        ]);
        const rightWing = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.86, 0.09, 0.48), color: primary, position: [0.43, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.62, 0.07, 0.36), color: 0x452b19, position: [1.1, -0.02, -0.06], rotation: [0, -0.16, 0.08] },
        ]);
        return {
          body,
          leftWing,
          rightWing,
          wingX: 0.28,
          wingY: 0.42,
          hpBarHeight: 1.45,
        };
      }

      case 'bear': {
        const body = mergeColoredParts([
          // Massive bulky torso
          { geometry: new THREE.BoxGeometry(0.98, 0.84, 1.5), color: primary, position: [0, 0.94, 0] },
          // Humped grizzly shoulders
          { geometry: new THREE.DodecahedronGeometry(0.56, 0), color: primary, position: [0, 1.18, 0.42], scale: [1.05, 0.82, 0.95] },
          // Big head & tan snout
          { geometry: new THREE.DodecahedronGeometry(0.38, 0), color: primary, position: [0, 1.15, 0.94] },
          { geometry: new THREE.BoxGeometry(0.28, 0.22, 0.28), color: accent, position: [0, 1.06, 1.24] },
          { geometry: new THREE.BoxGeometry(0.12, 0.1, 0.08), color: dark, position: [0, 1.12, 1.38] },
          // Rounded bear ears
          { geometry: new THREE.DodecahedronGeometry(0.11, 0), color: primary, position: [-0.26, 1.44, 0.88] },
          { geometry: new THREE.DodecahedronGeometry(0.11, 0), color: primary, position: [0.26, 1.44, 0.88] },
          // Eyes
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: dark, position: [-0.18, 1.22, 1.18] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: dark, position: [0.18, 1.22, 1.18] },
          // Short bear tail
          { geometry: new THREE.DodecahedronGeometry(0.14, 0), color: primary, position: [0, 0.94, -0.78] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.3, 0.68, 0.32), color: primary, position: [0, -0.34, 0] },
          { geometry: new THREE.BoxGeometry(0.32, 0.14, 0.38), color: 0x3a2518, position: [0, -0.62, 0.05] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.36, 0.68, 0.5],
            [0.36, 0.68, 0.5],
            [-0.36, 0.68, -0.5],
            [0.36, 0.68, -0.5],
          ],
          hpBarHeight: 2.05,
        };
      }

      case 'boar': {
        const bristleDark = 0x3b281c;
        const body = mergeColoredParts([
          // Stout barrel torso
          { geometry: new THREE.BoxGeometry(0.7, 0.58, 1.06), color: primary, position: [0, 0.62, 0] },
          // Shaggy dorsal bristle mane
          { geometry: new THREE.BoxGeometry(0.22, 0.16, 0.94), color: bristleDark, position: [0, 0.95, 0.04] },
          // Broad head & flat pig snout
          { geometry: new THREE.BoxGeometry(0.46, 0.42, 0.44), color: primary, position: [0, 0.68, 0.64] },
          { geometry: new THREE.CylinderGeometry(0.16, 0.18, 0.22, 6), color: 0x8f6650, position: [0, 0.62, 0.92], rotation: [Math.PI / 2, 0, 0] },
          // Sharp curved upward lower tusks
          { geometry: new THREE.ConeGeometry(0.055, 0.34, 5), color: accent, position: [-0.21, 0.66, 0.9], rotation: [0.35, 0, 0.45] },
          { geometry: new THREE.ConeGeometry(0.055, 0.34, 5), color: accent, position: [0.21, 0.66, 0.9], rotation: [0.35, 0, -0.45] },
          // Eyes & ears
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: dark, position: [-0.21, 0.78, 0.78] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: dark, position: [0.21, 0.78, 0.78] },
          { geometry: new THREE.BoxGeometry(0.14, 0.16, 0.08), color: bristleDark, position: [-0.22, 0.95, 0.52], rotation: [0, 0, 0.3] },
          { geometry: new THREE.BoxGeometry(0.14, 0.16, 0.08), color: bristleDark, position: [0.22, 0.95, 0.52], rotation: [0, 0, -0.3] },
          // Short curly tail
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 4), color: bristleDark, position: [0, 0.72, -0.6], rotation: [-1.1, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.17, 0.42, 0.18), color: bristleDark, position: [0, -0.21, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.26, 0.42, 0.36],
            [0.26, 0.42, 0.36],
            [-0.26, 0.42, -0.36],
            [0.26, 0.42, -0.36],
          ],
          hpBarHeight: 1.55,
        };
      }

      case 'cobra': {
        const bellyLight = 0xbef264;
        const scaleDark = 0x143322;
        const body = mergeColoredParts([
          // Coiled lower serpent base
          { geometry: new THREE.TorusGeometry(0.42, 0.14, 5, 10), color: primary, position: [0, 0.16, -0.08], rotation: [Math.PI / 2, 0, 0] },
          // Upright striking neck column
          { geometry: new THREE.CylinderGeometry(0.14, 0.18, 0.9, 6), color: primary, position: [0, 0.62, 0.2], rotation: [0.16, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.18, 0.72, 0.08), color: bellyLight, position: [0, 0.62, 0.31], rotation: [0.16, 0, 0] },
          // Iconic flared Cobra hood
          { geometry: new THREE.BoxGeometry(0.68, 0.58, 0.12), color: primary, position: [0, 0.92, 0.22], rotation: [0.12, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.5, 0.36, 0.14), color: accent, position: [0, 0.94, 0.25], rotation: [0.12, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.24, 0.22, 0.16), color: scaleDark, position: [0, 0.94, 0.25], rotation: [0.12, 0, 0] },
          // Angular venomous head & eyes
          { geometry: new THREE.BoxGeometry(0.28, 0.2, 0.38), color: scaleDark, position: [0, 1.16, 0.38] },
          { geometry: new THREE.BoxGeometry(0.06, 0.05, 0.05), color: 0xfacc15, position: [-0.13, 1.2, 0.48] },
          { geometry: new THREE.BoxGeometry(0.06, 0.05, 0.05), color: 0xfacc15, position: [0.13, 1.2, 0.48] },
          // Crimson forked tongue
          { geometry: new THREE.BoxGeometry(0.04, 0.02, 0.22), color: 0xef4444, position: [0, 1.12, 0.64] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.ConeGeometry(0.16, 1.15, 5), color: scaleDark, position: [0, 0.12, -0.58], rotation: [-Math.PI / 2 + 0.06, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.11, 0.75, 5), color: accent, position: [0.16, 0.1, -1.25], rotation: [-Math.PI / 2, 0.28, 0] },
        ]);
        return {
          body,
          tail,
          tailPos: [0, 0.04, -0.35],
          hpBarHeight: 1.85,
        };
      }

      case 'rhino': {
        const stoneDark = 0x474e57;
        const hornIvory = 0xe7dfd1;
        const body = mergeColoredParts([
          // Massive armored stone torso
          { geometry: new THREE.BoxGeometry(1.12, 0.92, 1.72), color: primary, position: [0, 0.96, 0] },
          // Overlapping stone carapace plates on shoulders & rump
          { geometry: new THREE.BoxGeometry(1.22, 0.72, 0.64), color: accent, position: [0, 1.08, 0.42] },
          { geometry: new THREE.BoxGeometry(1.18, 0.64, 0.56), color: stoneDark, position: [0, 1.02, -0.45] },
          // Heavy armored head & double stone nasal horns
          { geometry: new THREE.BoxGeometry(0.64, 0.58, 0.76), color: primary, position: [0, 0.94, 1.1] },
          { geometry: new THREE.ConeGeometry(0.15, 0.66, 5), color: hornIvory, position: [0, 1.38, 1.46], rotation: [0.35, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.11, 0.38, 5), color: hornIvory, position: [0, 1.32, 1.16], rotation: [0.18, 0, 0] },
          // Glowing amber eyes & thick ears
          { geometry: new THREE.BoxGeometry(0.07, 0.06, 0.06), color: 0xf59e0b, position: [-0.3, 1.04, 1.24] },
          { geometry: new THREE.BoxGeometry(0.07, 0.06, 0.06), color: 0xf59e0b, position: [0.3, 1.04, 1.24] },
          { geometry: new THREE.BoxGeometry(0.16, 0.22, 0.1), color: stoneDark, position: [-0.28, 1.32, 0.84], rotation: [0, 0, 0.25] },
          { geometry: new THREE.BoxGeometry(0.16, 0.22, 0.1), color: stoneDark, position: [0.28, 1.32, 0.84], rotation: [0, 0, -0.25] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.2, 0.24, 0.68, 6), color: stoneDark, position: [0, -0.34, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.44, 0.68, 0.56],
            [0.44, 0.68, 0.56],
            [-0.44, 0.68, -0.56],
            [0.44, 0.68, -0.56],
          ],
          hpBarHeight: 2.2,
        };
      }

      case 'boss_alpha_bear': {
        const boneWhite = 0xebe3d0;
        const body = mergeColoredParts([
          // Massive dark purplish-charcoal torso
          { geometry: new THREE.BoxGeometry(1.06, 0.9, 1.62), color: primary, position: [0, 0.96, 0] },
          // Hulking shoulders + jagged dorsal bone spikes
          { geometry: new THREE.DodecahedronGeometry(0.62, 0), color: primary, position: [0, 1.24, 0.44], scale: [1.1, 0.86, 1.0] },
          { geometry: new THREE.ConeGeometry(0.14, 0.52, 5), color: boneWhite, position: [-0.42, 1.56, 0.42], rotation: [0.1, 0, 0.45] },
          { geometry: new THREE.ConeGeometry(0.14, 0.52, 5), color: boneWhite, position: [0.42, 1.56, 0.42], rotation: [0.1, 0, -0.45] },
          { geometry: new THREE.ConeGeometry(0.13, 0.48, 5), color: boneWhite, position: [0, 1.64, 0.22], rotation: [-0.2, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.12, 0.42, 5), color: boneWhite, position: [0, 1.52, -0.22], rotation: [-0.35, 0, 0] },
          // Fierce boss head + glowing orange-red eyes
          { geometry: new THREE.DodecahedronGeometry(0.42, 0), color: primary, position: [0, 1.2, 1.0] },
          { geometry: new THREE.BoxGeometry(0.32, 0.24, 0.32), color: 0x4f3559, position: [0, 1.1, 1.32] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.07), color: accent, position: [-0.2, 1.28, 1.26] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.07), color: accent, position: [0.2, 1.28, 1.26] },
          { geometry: new THREE.DodecahedronGeometry(0.13, 0), color: primary, position: [-0.28, 1.52, 0.94] },
          { geometry: new THREE.DodecahedronGeometry(0.13, 0), color: primary, position: [0.28, 1.52, 0.94] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.34, 0.72, 0.36), color: primary, position: [0, -0.36, 0] },
          { geometry: new THREE.BoxGeometry(0.36, 0.16, 0.42), color: 0x221528, position: [0, -0.66, 0.06] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.4, 0.72, 0.54],
            [0.4, 0.72, 0.54],
            [-0.4, 0.72, -0.54],
            [0.4, 0.72, -0.54],
          ],
          hpBarHeight: 2.25,
        };
      }

      case 'boss_emperor_scorpion': {
        const obsidian = 0x120e1a;
        const neonPurple = accent;
        const neonTip = 0xe879f9;
        const body = mergeColoredParts([
          // Layered obsidian carapace with glowing neon-purple crown bands
          { geometry: new THREE.BoxGeometry(0.92, 0.38, 0.68), color: primary, position: [0, 0.46, 0.34] },
          { geometry: new THREE.BoxGeometry(1.06, 0.44, 0.72), color: obsidian, position: [0, 0.52, -0.18] },
          { geometry: new THREE.BoxGeometry(0.96, 0.12, 0.18), color: neonPurple, position: [0, 0.75, -0.18] },
          { geometry: new THREE.BoxGeometry(0.78, 0.36, 0.56), color: primary, position: [0, 0.46, -0.7] },
          { geometry: new THREE.BoxGeometry(0.68, 0.1, 0.14), color: neonPurple, position: [0, 0.65, -0.7] },
          // Glowing neon-purple eyes
          { geometry: new THREE.BoxGeometry(0.1, 0.08, 0.07), color: neonTip, position: [-0.24, 0.6, 0.68] },
          { geometry: new THREE.BoxGeometry(0.1, 0.08, 0.07), color: neonTip, position: [0.24, 0.6, 0.68] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.36, 0.32, 0.46), color: obsidian, position: [0, 0.18, -0.2], rotation: [0.45, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.3, 0.52, 0.3), color: primary, position: [0, 0.6, -0.38], rotation: [0.22, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.26, 0.52, 0.26), color: neonPurple, position: [0, 1.08, -0.28], rotation: [-0.35, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.22, 0.48, 0.22), color: obsidian, position: [0, 1.46, 0.06], rotation: [-1.05, 0, 0] },
          { geometry: new THREE.DodecahedronGeometry(0.24, 0), color: neonPurple, position: [0, 1.56, 0.42] },
          { geometry: new THREE.ConeGeometry(0.1, 0.46, 5), color: neonTip, position: [0, 1.48, 0.74], rotation: [Math.PI / 2 + 0.35, 0, 0] },
        ]);
        const leftClaw = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.22, 0.18, 0.62), color: obsidian, position: [-0.16, 0, 0.28], rotation: [0, 0.42, 0] },
          { geometry: new THREE.BoxGeometry(0.34, 0.26, 0.42), color: neonPurple, position: [-0.26, 0.02, 0.72], rotation: [0, -0.2, 0] },
          { geometry: new THREE.ConeGeometry(0.11, 0.38, 4), color: obsidian, position: [-0.38, 0.02, 1.04], rotation: [Math.PI / 2, 0, -0.25] },
          { geometry: new THREE.ConeGeometry(0.1, 0.34, 4), color: obsidian, position: [-0.12, 0.02, 1.02], rotation: [Math.PI / 2, 0, 0.28] },
        ]);
        const rightClaw = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.22, 0.18, 0.62), color: obsidian, position: [0.16, 0, 0.28], rotation: [0, -0.42, 0] },
          { geometry: new THREE.BoxGeometry(0.34, 0.26, 0.42), color: neonPurple, position: [0.26, 0.02, 0.72], rotation: [0, 0.2, 0] },
          { geometry: new THREE.ConeGeometry(0.11, 0.38, 4), color: obsidian, position: [0.38, 0.02, 1.04], rotation: [Math.PI / 2, 0, 0.25] },
          { geometry: new THREE.ConeGeometry(0.1, 0.34, 4), color: obsidian, position: [0.12, 0.02, 1.02], rotation: [Math.PI / 2, 0, -0.28] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.12, 0.46, 0.12), color: obsidian, position: [0, -0.2, 0], rotation: [0, 0, 0.2] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.56, 0.42, 0.3],
            [0.56, 0.42, 0.3],
            [-0.62, 0.42, -0.14],
            [0.62, 0.42, -0.14],
            [-0.56, 0.42, -0.56],
            [0.56, 0.42, -0.56],
          ],
          tail,
          tailPos: [0, 0.56, -0.88],
          leftClaw,
          rightClaw,
          clawPos: [0.42, 0.46, 0.56],
          hpBarHeight: 2.35,
        };
      }

      case 'scorpion': {
        const carapaceDark = 0x3b1418;
        const venomGlow = 0x84ff3d;
        const body = mergeColoredParts([
          // Segmented armored carapace
          { geometry: new THREE.BoxGeometry(0.84, 0.34, 0.62), color: primary, position: [0, 0.44, 0.32] },
          { geometry: new THREE.BoxGeometry(0.96, 0.38, 0.66), color: carapaceDark, position: [0, 0.48, -0.18] },
          { geometry: new THREE.BoxGeometry(0.72, 0.32, 0.5), color: primary, position: [0, 0.44, -0.66] },
          // Glowing predator eyes on front plate
          { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.06), color: accent, position: [-0.22, 0.56, 0.62] },
          { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.06), color: accent, position: [0.22, 0.56, 0.62] },
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.05), color: accent, position: [-0.08, 0.58, 0.63] },
          { geometry: new THREE.BoxGeometry(0.05, 0.05, 0.05), color: accent, position: [0.08, 0.58, 0.63] },
        ]);
        // Tall arched scorpion tail curving overhead with venomous stinger tip
        const tail = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.32, 0.28, 0.42), color: primary, position: [0, 0.16, -0.18], rotation: [0.45, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.26, 0.46, 0.26), color: carapaceDark, position: [0, 0.54, -0.34], rotation: [0.22, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.22, 0.48, 0.22), color: primary, position: [0, 0.98, -0.26], rotation: [-0.35, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.18, 0.44, 0.18), color: accent, position: [0, 1.34, 0.04], rotation: [-1.05, 0, 0] },
          // Bulbous venom sac + sharp stinger pointing forward
          { geometry: new THREE.DodecahedronGeometry(0.18, 0), color: accent, position: [0, 1.44, 0.36] },
          { geometry: new THREE.ConeGeometry(0.08, 0.36, 5), color: venomGlow, position: [0, 1.38, 0.64], rotation: [Math.PI / 2 + 0.35, 0, 0] },
        ]);
        // Large menacing pincers
        const leftClaw = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.18, 0.16, 0.56), color: primary, position: [-0.14, 0, 0.24], rotation: [0, 0.42, 0] },
          { geometry: new THREE.BoxGeometry(0.28, 0.22, 0.36), color: accent, position: [-0.22, 0.02, 0.64], rotation: [0, -0.2, 0] },
          { geometry: new THREE.ConeGeometry(0.09, 0.32, 4), color: carapaceDark, position: [-0.32, 0.02, 0.92], rotation: [Math.PI / 2, 0, -0.25] },
          { geometry: new THREE.ConeGeometry(0.08, 0.28, 4), color: carapaceDark, position: [-0.1, 0.02, 0.9], rotation: [Math.PI / 2, 0, 0.28] },
        ]);
        const rightClaw = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.18, 0.16, 0.56), color: primary, position: [0.14, 0, 0.24], rotation: [0, -0.42, 0] },
          { geometry: new THREE.BoxGeometry(0.28, 0.22, 0.36), color: accent, position: [0.22, 0.02, 0.64], rotation: [0, 0.2, 0] },
          { geometry: new THREE.ConeGeometry(0.09, 0.32, 4), color: carapaceDark, position: [0.32, 0.02, 0.92], rotation: [Math.PI / 2, 0, 0.25] },
          { geometry: new THREE.ConeGeometry(0.08, 0.28, 4), color: carapaceDark, position: [0.1, 0.02, 0.9], rotation: [Math.PI / 2, 0, -0.28] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.1, 0.42, 0.1), color: carapaceDark, position: [0, -0.18, 0], rotation: [0, 0, 0.2] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.5, 0.38, 0.26],
            [0.5, 0.38, 0.26],
            [-0.56, 0.38, -0.14],
            [0.56, 0.38, -0.14],
            [-0.5, 0.38, -0.52],
            [0.5, 0.38, -0.52],
          ],
          tail,
          tailPos: [0, 0.52, -0.82],
          leftClaw,
          rightClaw,
          clawPos: [0.38, 0.44, 0.52],
          hpBarHeight: 2.3,
        };
      }

      case 'frog': {
        const belly = 0xd9f99d;
        const eyeGold = 0xfacc15;
        const darkEye = 0x161b22;
        const body = mergeColoredParts([
          { geometry: new THREE.DodecahedronGeometry(0.42, 0), color: primary, position: [0, 0.34, 0], scale: [1.15, 0.72, 1.35] },
          { geometry: new THREE.BoxGeometry(0.48, 0.22, 0.48), color: accent, position: [0, 0.26, 0.22] },
          { geometry: new THREE.DodecahedronGeometry(0.24, 0), color: belly, position: [0, 0.2, 0.42], scale: [1.1, 0.75, 0.85] },
          // Bulging frog eyes atop head
          { geometry: new THREE.DodecahedronGeometry(0.11, 0), color: eyeGold, position: [-0.2, 0.54, 0.28] },
          { geometry: new THREE.DodecahedronGeometry(0.11, 0), color: eyeGold, position: [0.2, 0.54, 0.28] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.06), color: darkEye, position: [-0.21, 0.56, 0.37] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.06), color: darkEye, position: [0.21, 0.56, 0.37] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.15, 0.34, 0.24), color: primary, position: [0, -0.14, -0.02], rotation: [0.25, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.22, 0.06, 0.28), color: accent, position: [0, -0.3, 0.08] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.28, 0.3, 0.24],
            [0.28, 0.3, 0.24],
            [-0.36, 0.34, -0.26],
            [0.36, 0.34, -0.26],
          ],
          hpBarHeight: 1.05,
        };
      }

      case 'fox': {
        const darkTip = 0x241c18;
        const darkEye = 0x161b22;
        const body = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.46, 0.42, 0.96), color: primary, position: [0, 0.58, 0] },
          { geometry: new THREE.BoxGeometry(0.42, 0.26, 0.42), color: accent, position: [0, 0.5, 0.36] },
          // Pointed fox head & muzzle
          { geometry: new THREE.BoxGeometry(0.36, 0.3, 0.38), color: primary, position: [0, 0.78, 0.58] },
          { geometry: new THREE.ConeGeometry(0.14, 0.36, 5), color: primary, position: [0, 0.72, 0.9], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.1, 0.08, 0.1), color: darkTip, position: [0, 0.72, 1.06] },
          // Tall black-tipped ears
          { geometry: new THREE.ConeGeometry(0.09, 0.3, 4), color: primary, position: [-0.14, 1.04, 0.52], rotation: [0, 0, 0.18] },
          { geometry: new THREE.ConeGeometry(0.09, 0.3, 4), color: primary, position: [0.14, 1.04, 0.52], rotation: [0, 0, -0.18] },
          { geometry: new THREE.ConeGeometry(0.05, 0.12, 4), color: darkTip, position: [-0.16, 1.15, 0.52], rotation: [0, 0, 0.18] },
          { geometry: new THREE.ConeGeometry(0.05, 0.12, 4), color: darkTip, position: [0.16, 1.15, 0.52], rotation: [0, 0, -0.18] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: darkEye, position: [-0.16, 0.82, 0.74] },
          { geometry: new THREE.BoxGeometry(0.06, 0.06, 0.05), color: darkEye, position: [0.16, 0.82, 0.74] },
        ]);
        // Fluffy white-tipped fox brush tail
        const tail = mergeColoredParts([
          { geometry: new THREE.DodecahedronGeometry(0.22, 0), color: primary, position: [0, 0.04, -0.34], scale: [0.95, 0.9, 1.85] },
          { geometry: new THREE.ConeGeometry(0.16, 0.42, 6), color: accent, position: [0, 0.04, -0.78], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.11, 0.46, 0.11), color: darkTip, position: [0, -0.22, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.17, 0.46, 0.34],
            [0.17, 0.46, 0.34],
            [-0.17, 0.46, -0.34],
            [0.17, 0.46, -0.34],
          ],
          tail,
          tailPos: [0, 0.62, -0.48],
          hpBarHeight: 1.4,
        };
      }

      case 'owl': {
        const darkFeather = 0x4b3b30;
        const eyeYellow = 0xfde047;
        const body = mergeColoredParts([
          { geometry: new THREE.DodecahedronGeometry(0.46, 0), color: primary, position: [0, 0.34, 0], scale: [1.0, 1.15, 1.05] },
          { geometry: new THREE.DodecahedronGeometry(0.36, 0), color: accent, position: [0, 0.3, 0.2], scale: [0.95, 1.0, 0.65] },
          // Broad round owl head & facial disc
          { geometry: new THREE.DodecahedronGeometry(0.34, 0), color: primary, position: [0, 0.72, 0.16], scale: [1.12, 0.92, 0.96] },
          { geometry: new THREE.CylinderGeometry(0.28, 0.28, 0.08, 8), color: accent, position: [0, 0.72, 0.42], rotation: [Math.PI / 2, 0, 0] },
          // Ear tufts
          { geometry: new THREE.ConeGeometry(0.08, 0.24, 4), color: darkFeather, position: [-0.22, 0.98, 0.18], rotation: [0, 0, 0.35] },
          { geometry: new THREE.ConeGeometry(0.08, 0.24, 4), color: darkFeather, position: [0.22, 0.98, 0.18], rotation: [0, 0, -0.35] },
          // Large yellow eyes & hooked beak
          { geometry: new THREE.BoxGeometry(0.11, 0.11, 0.06), color: eyeYellow, position: [-0.12, 0.75, 0.47] },
          { geometry: new THREE.BoxGeometry(0.11, 0.11, 0.06), color: eyeYellow, position: [0.12, 0.75, 0.47] },
          { geometry: new THREE.ConeGeometry(0.07, 0.18, 4), color: 0xf59e0b, position: [0, 0.66, 0.52], rotation: [Math.PI / 2 + 0.3, 0, 0] },
          // Tail fan
          { geometry: new THREE.BoxGeometry(0.46, 0.07, 0.48), color: darkFeather, position: [0, 0.24, -0.56], rotation: [-0.18, 0, 0] },
        ]);
        const leftWing = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(1.18, 0.08, 0.56), color: primary, position: [-0.58, 0, -0.02] },
          { geometry: new THREE.BoxGeometry(0.68, 0.06, 0.42), color: accent, position: [-1.25, 0, -0.1] },
        ]);
        const rightWing = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(1.18, 0.08, 0.56), color: primary, position: [0.58, 0, -0.02] },
          { geometry: new THREE.BoxGeometry(0.68, 0.06, 0.42), color: accent, position: [1.25, 0, -0.1] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.11, 0.11, 0.05), color: eyeYellow, position: [-0.12, 0.75, 0.5] },
          { geometry: new THREE.BoxGeometry(0.11, 0.11, 0.05), color: eyeYellow, position: [0.12, 0.75, 0.5] },
        ]);
        return {
          body,
          leftWing,
          rightWing,
          wingX: 0.34,
          wingY: 0.42,
          nightEyesGeo,
          nightEyesColor: eyeYellow,
          hpBarHeight: 1.55,
        };
      }

      case 'crocodile': {
        const scuteDark = 0x243b22;
        const teeth = 0xf8fafc;
        const eyeGold = 0xeab308;
        const body = mergeColoredParts([
          // Long low armored crocodile trunk
          { geometry: new THREE.BoxGeometry(0.82, 0.36, 1.58), color: primary, position: [0, 0.36, 0] },
          { geometry: new THREE.BoxGeometry(0.76, 0.12, 1.48), color: accent, position: [0, 0.2, 0] },
          // Dorsal bony scute ridges
          { geometry: new THREE.ConeGeometry(0.12, 0.22, 4), color: scuteDark, position: [-0.16, 0.62, 0.35] },
          { geometry: new THREE.ConeGeometry(0.12, 0.22, 4), color: scuteDark, position: [0.16, 0.62, 0.35] },
          { geometry: new THREE.ConeGeometry(0.13, 0.24, 4), color: scuteDark, position: [-0.18, 0.62, -0.15] },
          { geometry: new THREE.ConeGeometry(0.13, 0.24, 4), color: scuteDark, position: [0.18, 0.62, -0.15] },
          { geometry: new THREE.ConeGeometry(0.11, 0.2, 4), color: scuteDark, position: [0, 0.6, -0.58] },
          // Long flat toothed snout
          { geometry: new THREE.BoxGeometry(0.62, 0.3, 0.55), color: primary, position: [0, 0.42, 0.96] },
          { geometry: new THREE.BoxGeometry(0.42, 0.2, 0.92), color: primary, position: [0, 0.36, 1.56] },
          { geometry: new THREE.BoxGeometry(0.38, 0.1, 0.88), color: accent, position: [0, 0.24, 1.54] },
          // Snaggle teeth along jaws
          { geometry: new THREE.ConeGeometry(0.04, 0.14, 4), color: teeth, position: [-0.2, 0.3, 1.45], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.04, 0.14, 4), color: teeth, position: [0.2, 0.3, 1.45], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.04, 0.14, 4), color: teeth, position: [-0.18, 0.3, 1.78], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.04, 0.14, 4), color: teeth, position: [0.18, 0.3, 1.78], rotation: [Math.PI, 0, 0] },
          // Raised reptilian eyes
          { geometry: new THREE.BoxGeometry(0.12, 0.12, 0.14), color: scuteDark, position: [-0.22, 0.58, 1.05] },
          { geometry: new THREE.BoxGeometry(0.12, 0.12, 0.14), color: scuteDark, position: [0.22, 0.58, 1.05] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.56, 0.3, 0.85), color: primary, position: [0, 0, -0.42] },
          { geometry: new THREE.BoxGeometry(0.36, 0.24, 0.85), color: scuteDark, position: [0, -0.02, -1.22] },
          { geometry: new THREE.ConeGeometry(0.18, 0.9, 4), color: primary, position: [0, -0.03, -2.02], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.24, 0.34, 0.24), color: scuteDark, position: [0, -0.14, 0], rotation: [0, 0, 0.32] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: eyeGold, position: [-0.22, 0.6, 1.12] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: eyeGold, position: [0.22, 0.6, 1.12] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.48, 0.32, 0.52],
            [0.48, 0.32, 0.52],
            [-0.48, 0.32, -0.52],
            [0.48, 0.32, -0.52],
          ],
          tail,
          tailPos: [0, 0.34, -0.78],
          nightEyesGeo,
          nightEyesColor: eyeGold,
          hpBarHeight: 1.35,
        };
      }

      case 'tiger': {
        const cream = 0xfff5e4;
        const stripe = accent;
        const body = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.68, 0.62, 1.48), color: primary, position: [0, 0.78, 0] },
          { geometry: new THREE.BoxGeometry(0.58, 0.16, 1.38), color: cream, position: [0, 0.48, 0] },
          // Bold vertical black tiger stripes across flanks
          { geometry: new THREE.BoxGeometry(0.72, 0.44, 0.12), color: stripe, position: [0, 0.84, 0.44] },
          { geometry: new THREE.BoxGeometry(0.72, 0.48, 0.12), color: stripe, position: [0, 0.84, 0.12] },
          { geometry: new THREE.BoxGeometry(0.72, 0.46, 0.12), color: stripe, position: [0, 0.84, -0.2] },
          { geometry: new THREE.BoxGeometry(0.72, 0.42, 0.12), color: stripe, position: [0, 0.84, -0.5] },
          // Broad fierce tiger head + cheek ruff + fangs
          { geometry: new THREE.BoxGeometry(0.54, 0.46, 0.52), color: primary, position: [0, 0.98, 0.86] },
          { geometry: new THREE.BoxGeometry(0.62, 0.24, 0.3), color: cream, position: [0, 0.88, 0.9] },
          { geometry: new THREE.BoxGeometry(0.32, 0.22, 0.3), color: cream, position: [0, 0.86, 1.18] },
          { geometry: new THREE.BoxGeometry(0.14, 0.1, 0.08), color: 0x261d1c, position: [0, 0.92, 1.33] },
          { geometry: new THREE.BoxGeometry(0.12, 0.14, 0.1), color: primary, position: [-0.22, 1.24, 0.78] },
          { geometry: new THREE.BoxGeometry(0.12, 0.14, 0.1), color: primary, position: [0.22, 1.24, 0.78] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.08, 0.11, 1.15, 5), color: primary, position: [0, -0.05, -0.54], rotation: [Math.PI / 2 - 0.18, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.18, 0.18, 0.14), color: stripe, position: [0, -0.08, -0.45] },
          { geometry: new THREE.BoxGeometry(0.16, 0.16, 0.14), color: stripe, position: [0, -0.14, -0.82] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.2, 0.64, 0.22), color: primary, position: [0, -0.32, 0] },
          { geometry: new THREE.BoxGeometry(0.22, 0.14, 0.26), color: cream, position: [0, -0.6, 0.04] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.09, 0.07, 0.05), color: 0xfacc15, position: [-0.18, 1.04, 1.13] },
          { geometry: new THREE.BoxGeometry(0.09, 0.07, 0.05), color: 0xfacc15, position: [0.18, 1.04, 1.13] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.25, 0.64, 0.52],
            [0.25, 0.64, 0.52],
            [-0.25, 0.64, -0.52],
            [0.25, 0.64, -0.52],
          ],
          tail,
          tailPos: [0, 0.82, -0.74],
          nightEyesGeo,
          nightEyesColor: 0xfacc15,
          hpBarHeight: 1.9,
        };
      }

      case 'gorilla': {
        const skinDark = 0x181a20;
        const body = mergeColoredParts([
          // Massive sloped silverback ape torso
          { geometry: new THREE.BoxGeometry(1.18, 0.96, 0.92), color: primary, position: [0, 1.08, 0.08], rotation: [0.42, 0, 0] },
          // Unmistakable broad silver saddle back
          { geometry: new THREE.BoxGeometry(1.02, 0.68, 0.44), color: accent, position: [0, 1.18, -0.26], rotation: [0.42, 0, 0] },
          // Muscular chest plate
          { geometry: new THREE.BoxGeometry(0.92, 0.52, 0.28), color: skinDark, position: [0, 0.96, 0.52], rotation: [0.35, 0, 0] },
          // Heavy gorilla head with prominent sagittal crest & brow ridge
          { geometry: new THREE.BoxGeometry(0.56, 0.52, 0.54), color: primary, position: [0, 1.56, 0.48] },
          { geometry: new THREE.DodecahedronGeometry(0.26, 0), color: primary, position: [0, 1.84, 0.4] },
          { geometry: new THREE.BoxGeometry(0.52, 0.16, 0.24), color: skinDark, position: [0, 1.62, 0.72] },
          { geometry: new THREE.BoxGeometry(0.36, 0.24, 0.24), color: skinDark, position: [0, 1.44, 0.76] },
          { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.06), color: 0xf59e0b, position: [-0.15, 1.56, 0.8] },
          { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.06), color: 0xf59e0b, position: [0.15, 1.56, 0.8] },
        ]);
        // Huge knuckle-walking arms & stout hind legs
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.36, 0.98, 0.36), color: primary, position: [0, -0.46, 0] },
          { geometry: new THREE.BoxGeometry(0.38, 0.22, 0.38), color: skinDark, position: [0, -0.92, 0.04] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.68, 1.04, 0.38],
            [0.68, 1.04, 0.38],
            [-0.36, 0.72, -0.36],
            [0.36, 0.72, -0.36],
          ],
          hpBarHeight: 2.35,
        };
      }

      case 'panther': {
        const eyeGlow = 0x34d399;
        const body = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.56, 0.52, 1.44), color: primary, position: [0, 0.74, 0] },
          { geometry: new THREE.BoxGeometry(0.46, 0.38, 0.48), color: primary, position: [0, 0.94, 0.84] },
          { geometry: new THREE.BoxGeometry(0.28, 0.18, 0.28), color: 0x26293d, position: [0, 0.84, 1.14] },
          { geometry: new THREE.ConeGeometry(0.08, 0.18, 4), color: primary, position: [-0.18, 1.18, 0.76] },
          { geometry: new THREE.ConeGeometry(0.08, 0.18, 4), color: primary, position: [0.18, 1.18, 0.76] },
          // Subtle violet sheen spine highlight
          { geometry: new THREE.BoxGeometry(0.24, 0.08, 1.1), color: 0x2d2a4a, position: [0, 1.02, -0.04] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.06, 0.09, 1.25, 5), color: primary, position: [0, -0.06, -0.6], rotation: [Math.PI / 2 - 0.14, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.17, 0.62, 0.18), color: primary, position: [0, -0.3, 0] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.09, 0.07, 0.05), color: eyeGlow, position: [-0.15, 0.98, 1.09] },
          { geometry: new THREE.BoxGeometry(0.09, 0.07, 0.05), color: eyeGlow, position: [0.15, 0.98, 1.09] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.22, 0.62, 0.5],
            [0.22, 0.62, 0.5],
            [-0.22, 0.62, -0.5],
            [0.22, 0.62, -0.5],
          ],
          tail,
          tailPos: [0, 0.78, -0.72],
          nightEyesGeo,
          nightEyesColor: eyeGlow,
          hpBarHeight: 1.75,
        };
      }

      case 'hippo': {
        const tusk = 0xf5f0e1;
        const darkSkin = 0x4f4456;
        const darkEye = 0x161b22;
        const body = mergeColoredParts([
          // Massive barrel-shaped hippo body
          { geometry: new THREE.DodecahedronGeometry(0.92, 0), color: primary, position: [0, 0.88, -0.05], scale: [1.05, 0.88, 1.48] },
          { geometry: new THREE.BoxGeometry(1.12, 0.56, 0.86), color: darkSkin, position: [0, 0.82, 0.62] },
          // Huge boxy jaw & wide snout
          { geometry: new THREE.BoxGeometry(0.92, 0.68, 0.96), color: primary, position: [0, 0.88, 1.28] },
          { geometry: new THREE.BoxGeometry(0.84, 0.24, 0.72), color: accent, position: [0, 0.62, 1.44] },
          // Ivory lower tusks peeking from jaw
          { geometry: new THREE.ConeGeometry(0.07, 0.26, 5), color: tusk, position: [-0.32, 0.76, 1.7], rotation: [0.25, 0, 0.2] },
          { geometry: new THREE.ConeGeometry(0.07, 0.26, 5), color: tusk, position: [0.32, 0.76, 1.7], rotation: [0.25, 0, -0.2] },
          // Tiny perked hippo ears & nostrils
          { geometry: new THREE.BoxGeometry(0.14, 0.16, 0.1), color: darkSkin, position: [-0.34, 1.28, 1.02] },
          { geometry: new THREE.BoxGeometry(0.14, 0.16, 0.1), color: darkSkin, position: [0.34, 1.28, 1.02] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: darkEye, position: [-0.36, 1.06, 1.42] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: darkEye, position: [0.36, 1.06, 1.42] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.22, 0.25, 0.64, 6), color: darkSkin, position: [0, -0.3, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.48, 0.6, 0.62],
            [0.48, 0.6, 0.62],
            [-0.48, 0.6, -0.68],
            [0.48, 0.6, -0.68],
          ],
          hpBarHeight: 2.1,
        };
      }

      case 'komodo': {
        const scaleDark = 0x3f3a2c;
        const tongueRed = 0xef4444;
        const body = mergeColoredParts([
          // Heavy scaly prehistoric monitor lizard body
          { geometry: new THREE.BoxGeometry(0.92, 0.48, 1.72), color: primary, position: [0, 0.52, 0] },
          { geometry: new THREE.BoxGeometry(0.68, 0.16, 1.56), color: scaleDark, position: [0, 0.8, 0] },
          // Thick armored neck & blunt reptilian skull
          { geometry: new THREE.BoxGeometry(0.56, 0.42, 0.66), color: primary, position: [0, 0.62, 1.05], rotation: [-0.12, 0, 0] },
          { geometry: new THREE.BoxGeometry(0.46, 0.32, 0.68), color: scaleDark, position: [0, 0.62, 1.58] },
          // Amber crest nodules & forked crimson tongue
          { geometry: new THREE.ConeGeometry(0.1, 0.22, 4), color: accent, position: [0, 0.94, 0.45] },
          { geometry: new THREE.ConeGeometry(0.11, 0.24, 4), color: accent, position: [0, 0.94, 0] },
          { geometry: new THREE.ConeGeometry(0.1, 0.22, 4), color: accent, position: [0, 0.94, -0.45] },
          { geometry: new THREE.BoxGeometry(0.08, 0.04, 0.34), color: tongueRed, position: [0, 0.52, 2.04] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.58, 0.36, 0.96), color: primary, position: [0, -0.02, -0.48] },
          { geometry: new THREE.ConeGeometry(0.24, 1.35, 5), color: scaleDark, position: [0, -0.06, -1.56], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.28, 0.52, 0.28), color: scaleDark, position: [0, -0.24, 0], rotation: [0, 0, 0.24] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: 0xf97316, position: [-0.22, 0.72, 1.66] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.06), color: 0xf97316, position: [0.22, 0.72, 1.66] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.54, 0.48, 0.56],
            [0.54, 0.48, 0.56],
            [-0.54, 0.48, -0.58],
            [0.54, 0.48, -0.58],
          ],
          tail,
          tailPos: [0, 0.48, -0.84],
          nightEyesGeo,
          nightEyesColor: 0xf97316,
          hpBarHeight: 1.65,
        };
      }

      case 'lion': {
        const belly = 0xf4d593;
        const maneDark = 0x5c2b14;
        const body = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.76, 0.68, 1.58), color: primary, position: [0, 0.84, 0] },
          { geometry: new THREE.BoxGeometry(0.64, 0.18, 1.44), color: belly, position: [0, 0.52, 0] },
          // Grand layered royal lion mane crown
          { geometry: new THREE.DodecahedronGeometry(0.64, 0), color: accent, position: [0, 1.06, 0.72], scale: [1.14, 1.12, 0.88] },
          { geometry: new THREE.DodecahedronGeometry(0.56, 0), color: maneDark, position: [0, 1.02, 0.54], scale: [1.18, 1.08, 0.75] },
          // Noble lion face, muzzle & ears
          { geometry: new THREE.BoxGeometry(0.5, 0.46, 0.48), color: primary, position: [0, 1.04, 1.04] },
          { geometry: new THREE.BoxGeometry(0.32, 0.24, 0.3), color: belly, position: [0, 0.92, 1.32] },
          { geometry: new THREE.BoxGeometry(0.14, 0.1, 0.08), color: 0x261d1c, position: [0, 0.98, 1.47] },
          { geometry: new THREE.BoxGeometry(0.14, 0.14, 0.1), color: primary, position: [-0.24, 1.36, 0.94] },
          { geometry: new THREE.BoxGeometry(0.14, 0.14, 0.1), color: primary, position: [0.24, 1.36, 0.94] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CylinderGeometry(0.07, 0.1, 1.15, 5), color: primary, position: [0, -0.05, -0.56], rotation: [Math.PI / 2 - 0.15, 0, 0] },
          { geometry: new THREE.DodecahedronGeometry(0.18, 0), color: accent, position: [0, -0.14, -1.16] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.24, 0.7, 0.24), color: primary, position: [0, -0.34, 0] },
          { geometry: new THREE.BoxGeometry(0.26, 0.14, 0.28), color: belly, position: [0, -0.66, 0.04] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.05), color: 0xfbbf24, position: [-0.17, 1.1, 1.29] },
          { geometry: new THREE.BoxGeometry(0.09, 0.08, 0.05), color: 0xfbbf24, position: [0.17, 1.1, 1.29] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.28, 0.68, 0.56],
            [0.28, 0.68, 0.56],
            [-0.28, 0.68, -0.56],
            [0.28, 0.68, -0.56],
          ],
          tail,
          tailPos: [0, 0.88, -0.78],
          nightEyesGeo,
          nightEyesColor: 0xfbbf24,
          hpBarHeight: 2.15,
        };
      }
    }
  }

  private createSlashArcGeometry(): THREE.BufferGeometry {
    // Stylized low-poly crescent blade arc spanning ~125 degrees facing +Z
    const segments = 12;
    const innerR = 1.15;
    const outerR = 2.85;
    const halfArc = (125 * Math.PI) / 360;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const angle = -halfArc + t * halfArc * 2;
      const sinA = Math.sin(angle);
      const cosA = Math.cos(angle);
      // Taper crescent thinner at ends, wider at center
      const taper = Math.sin(t * Math.PI);
      const rIn = innerR + (1 - taper) * 0.55;
      const rOut = innerR + (outerR - innerR) * (0.35 + taper * 0.65);

      positions.push(sinA * rIn, 0, cosA * rIn);
      uvs.push(t, 0);

      positions.push(sinA * rOut, 0.06 * taper, cosA * rOut);
      uvs.push(t, 1);

      if (i < segments) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2);
        indices.push(base + 1, base + 3, base + 2);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }

  /** Biome 1: Stylized deciduous meadow tree (base at y = 0). */
  createMeadowTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.CylinderGeometry(0.22, 0.38, 2.5, 6),
        color: 0x7b5336,
        position: [0, 1.25, 0],
      },
      {
        geometry: new THREE.IcosahedronGeometry(1.45, 0),
        color: 0x4ca83d,
        position: [0, 3.2, 0],
        scale: [1.1, 0.95, 1.05],
      },
      {
        geometry: new THREE.IcosahedronGeometry(1.05, 0),
        color: 0x67bf45,
        position: [0.65, 3.8, 0.3],
      },
      {
        geometry: new THREE.IcosahedronGeometry(0.95, 0),
        color: 0x3e9137,
        position: [-0.6, 3.55, -0.35],
      },
    ]);
  }

  /** Biome 2: Tall layered pine tree (base at y = 0). */
  createPineTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.CylinderGeometry(0.18, 0.34, 2.2, 6),
        color: 0x5c3e2b,
        position: [0, 1.1, 0],
      },
      {
        geometry: new THREE.ConeGeometry(1.75, 2.5, 6),
        color: 0x245231,
        position: [0, 2.75, 0],
      },
      {
        geometry: new THREE.ConeGeometry(1.38, 2.3, 6),
        color: 0x2d663c,
        position: [0, 4.15, 0],
        rotation: [0, Math.PI / 6, 0],
      },
      {
        geometry: new THREE.ConeGeometry(0.92, 1.9, 6),
        color: 0x387a48,
        position: [0, 5.45, 0],
      },
    ]);
  }

  /** Biome 3: Dry twisted desert/crater deadwood tree (base at y = 0). */
  createDryTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.CylinderGeometry(0.16, 0.34, 2.4, 5),
        color: 0x6b4b38,
        position: [0, 1.2, 0],
        rotation: [0.06, 0, -0.05],
      },
      {
        geometry: new THREE.CylinderGeometry(0.08, 0.16, 1.5, 5),
        color: 0x7b5640,
        position: [0.42, 2.55, 0.1],
        rotation: [0.1, 0, -0.62],
      },
      {
        geometry: new THREE.CylinderGeometry(0.07, 0.14, 1.35, 5),
        color: 0x624331,
        position: [-0.38, 2.35, -0.15],
        rotation: [-0.15, 0.3, 0.58],
      },
      {
        geometry: new THREE.CylinderGeometry(0.05, 0.1, 0.9, 5),
        color: 0x7b5640,
        position: [0.12, 2.85, -0.24],
        rotation: [-0.45, 0, -0.12],
      },
    ]);
  }

  /** Stylized low-poly rock/boulder (base roughly at y = 0). */
  createRockGeometry(primaryColor: number, accentColor: number): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.DodecahedronGeometry(1.0, 0),
        color: primaryColor,
        position: [0, 0.58, 0],
        scale: [1.18, 0.78, 1.0],
        rotation: [0.2, 0.4, 0.1],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.62, 0),
        color: accentColor,
        position: [0.58, 0.36, 0.3],
        scale: [1.0, 0.7, 0.92],
        rotation: [0.5, 1.1, 0.2],
      },
    ]);
  }

  /** Biome 3 jagged crater spire / red canyon monolith (base at y = 0). */
  createCraterSpireGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.ConeGeometry(1.1, 2.8, 5),
        color: 0x994a30,
        position: [0, 1.4, 0],
        rotation: [0.06, 0.2, -0.05],
      },
      {
        geometry: new THREE.ConeGeometry(0.7, 1.7, 5),
        color: 0xb55d3b,
        position: [0.68, 0.85, 0.25],
        rotation: [-0.08, 1.2, -0.18],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.65, 0),
        color: 0x743928,
        position: [-0.52, 0.42, -0.3],
        scale: [1.1, 0.75, 0.95],
      },
    ]);
  }

  /** Low-poly bush/shrub cluster (base at y = 0). */
  createBushGeometry(mainColor: number, highlightColor: number): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.IcosahedronGeometry(0.68, 0),
        color: mainColor,
        position: [0, 0.44, 0],
        scale: [1.15, 0.82, 1.1],
      },
      {
        geometry: new THREE.IcosahedronGeometry(0.46, 0),
        color: highlightColor,
        position: [0.42, 0.34, 0.24],
        scale: [1.0, 0.85, 1.0],
      },
      {
        geometry: new THREE.IcosahedronGeometry(0.4, 0),
        color: mainColor,
        position: [-0.36, 0.3, -0.22],
      },
    ]);
  }

  /** Fallen tree log lying along local Z (~5.6 units long) with broken branches & moss patches. */
  createFallenTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      // Main fallen trunk (horizontal along Z)
      {
        geometry: new THREE.CylinderGeometry(0.32, 0.48, 5.5, 7),
        color: 0x62432f,
        position: [0, 0.36, 0],
        rotation: [Math.PI / 2, 0, 0],
      },
      // Inner split wood end caps
      {
        geometry: new THREE.CylinderGeometry(0.38, 0.38, 0.08, 7),
        color: 0xc29b6e,
        position: [0, 0.36, -2.74],
        rotation: [Math.PI / 2, 0, 0],
      },
      {
        geometry: new THREE.CylinderGeometry(0.24, 0.24, 0.08, 7),
        color: 0xb88f60,
        position: [0, 0.36, 2.74],
        rotation: [Math.PI / 2, 0, 0],
      },
      // Snapped stub branches
      {
        geometry: new THREE.CylinderGeometry(0.08, 0.17, 1.35, 5),
        color: 0x543827,
        position: [0.46, 0.68, 0.85],
        rotation: [0.35, 0.2, -0.78],
      },
      {
        geometry: new THREE.CylinderGeometry(0.07, 0.14, 1.15, 5),
        color: 0x6a4934,
        position: [-0.42, 0.62, -0.75],
        rotation: [-0.25, -0.3, 0.72],
      },
      {
        geometry: new THREE.CylinderGeometry(0.06, 0.12, 0.9, 5),
        color: 0x5a3c29,
        position: [0.22, 0.74, 1.95],
        rotation: [0.55, 0.15, -0.42],
      },
      // Mossy green cushions clinging to top of log
      {
        geometry: new THREE.DodecahedronGeometry(0.34, 0),
        color: 0x4b8f42,
        position: [0.05, 0.72, -0.95],
        scale: [1.1, 0.42, 1.8],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.28, 0),
        color: 0x5ca64c,
        position: [-0.08, 0.68, 0.62],
        scale: [0.95, 0.38, 1.5],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.24, 0),
        color: 0x3e7a3b,
        position: [0.06, 0.64, 1.65],
        scale: [0.9, 0.35, 1.1],
      },
    ]);
  }

  /** Weathered tree stump placed near the root end of a fallen tree. */
  createTreeStumpGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.CylinderGeometry(0.46, 0.68, 0.85, 7),
        color: 0x5c3e2b,
        position: [0, 0.4, 0],
      },
      {
        geometry: new THREE.CylinderGeometry(0.4, 0.4, 0.08, 7),
        color: 0xc9a374,
        position: [0, 0.82, 0],
      },
      // Root buttresses
      {
        geometry: new THREE.BoxGeometry(0.26, 0.34, 0.52),
        color: 0x4d3322,
        position: [0.44, 0.17, 0.22],
        rotation: [0, 0.6, -0.35],
      },
      {
        geometry: new THREE.BoxGeometry(0.26, 0.34, 0.52),
        color: 0x4d3322,
        position: [-0.42, 0.17, -0.18],
        rotation: [0, -0.5, 0.35],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.22, 0),
        color: 0x4b8f42,
        position: [-0.28, 0.58, 0.28],
        scale: [1.1, 0.5, 1.0],
      },
    ]);
  }

  /** Ancient crumbling stone wall segment (~4.6 wide x 2.8 tall x 0.85 thick) aligned along local X. */
  createRuinWallSegmentGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4a3d3c : 0x878b8c;
    const stoneDark = scorched ? 0x332929 : 0x676b6d;
    const stoneLight = scorched ? 0x624d47 : 0x9ea2a0;
    const accent = scorched ? 0x261d1e : 0x4a8244; // Charred stone vs moss/vines

    return mergeColoredParts([
      // Heavy foundation plinth
      {
        geometry: new THREE.BoxGeometry(4.65, 0.55, 0.96),
        color: stoneDark,
        position: [0, 0.25, 0],
      },
      // Left tall fractured wall section
      {
        geometry: new THREE.BoxGeometry(1.75, 2.35, 0.8),
        color: stoneMain,
        position: [-1.32, 1.45, 0],
      },
      // Center stepped middle masonry
      {
        geometry: new THREE.BoxGeometry(1.45, 1.55, 0.78),
        color: stoneLight,
        position: [0.18, 1.05, 0.02],
      },
      // Right jagged broken block section
      {
        geometry: new THREE.BoxGeometry(1.35, 1.95, 0.8),
        color: stoneMain,
        position: [1.48, 1.25, -0.02],
      },
      // Uneven top capstones
      {
        geometry: new THREE.BoxGeometry(0.82, 0.44, 0.72),
        color: stoneLight,
        position: [-1.55, 2.74, 0.02],
        rotation: [0.04, 0.08, -0.06],
      },
      {
        geometry: new THREE.BoxGeometry(0.68, 0.38, 0.7),
        color: stoneDark,
        position: [1.36, 2.32, 0],
        rotation: [-0.04, -0.1, 0.08],
      },
      // Moss / vine drape (Zone 1-2) or scorched crack crust (Zone 3)
      {
        geometry: new THREE.BoxGeometry(1.15, 0.26, 0.88),
        color: accent,
        position: [-1.05, 2.52, 0],
      },
      {
        geometry: new THREE.BoxGeometry(0.42, 1.05, 0.88),
        color: accent,
        position: [0.55, 1.28, 0.02],
        rotation: [0, 0, 0.06],
      },
      // Fallen masonry block resting at wall foot
      {
        geometry: new THREE.BoxGeometry(0.75, 0.48, 0.62),
        color: stoneDark,
        position: [0.15, 0.24, 0.72],
        rotation: [0.12, 0.45, 0.06],
      },
    ]);
  }

  /** Ancient broken octagonal stone pillar (~3.3 tall). */
  createRuinPillarGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4c3e3c : 0x8d9292;
    const stoneDark = scorched ? 0x322828 : 0x6a6e70;
    const accent = scorched ? 0x261d1e : 0x4f8a48;

    return mergeColoredParts([
      {
        geometry: new THREE.BoxGeometry(1.32, 0.48, 1.32),
        color: stoneDark,
        position: [0, 0.24, 0],
      },
      {
        geometry: new THREE.CylinderGeometry(0.46, 0.52, 2.45, 8),
        color: stoneMain,
        position: [0, 1.65, 0],
      },
      // Fractured angled top drum
      {
        geometry: new THREE.CylinderGeometry(0.38, 0.46, 0.62, 7),
        color: stoneDark,
        position: [0.04, 3.02, -0.02],
        rotation: [0.14, 0.3, -0.18],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.28, 0),
        color: accent,
        position: [-0.36, 0.56, 0.36],
        scale: [1.1, 0.55, 1.0],
      },
    ]);
  }

  /** Wide partial stone archway (open clearance ~4.2 wide x 3.7 tall for 5/5 chimera + TPS camera). */
  createRuinArchGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4c3d3b : 0x8c9091;
    const stoneDark = scorched ? 0x312727 : 0x65696b;
    const stoneLight = scorched ? 0x634d47 : 0xa3a7a5;
    const accent = scorched ? 0x241c1d : 0x4b8644;

    return mergeColoredParts([
      // Left pier & base
      {
        geometry: new THREE.BoxGeometry(1.35, 0.55, 1.35),
        color: stoneDark,
        position: [-2.55, 0.25, 0],
      },
      {
        geometry: new THREE.BoxGeometry(0.98, 3.6, 0.98),
        color: stoneMain,
        position: [-2.55, 2.25, 0],
      },
      // Right pier & base
      {
        geometry: new THREE.BoxGeometry(1.35, 0.55, 1.35),
        color: stoneDark,
        position: [2.55, 0.25, 0],
      },
      {
        geometry: new THREE.BoxGeometry(0.98, 3.3, 0.98),
        color: stoneMain,
        position: [2.55, 2.1, 0],
      },
      // Broken top lintel spanning left -> center-right
      {
        geometry: new THREE.BoxGeometry(4.15, 0.72, 1.12),
        color: stoneLight,
        position: [-1.05, 4.18, 0],
        rotation: [0, 0, -0.04],
      },
      // Shorter broken lintel stub on right pier
      {
        geometry: new THREE.BoxGeometry(1.55, 0.66, 1.08),
        color: stoneLight,
        position: [2.25, 3.88, 0],
        rotation: [0, 0, 0.08],
      },
      // Moss / scorched top cap
      {
        geometry: new THREE.BoxGeometry(1.6, 0.24, 1.18),
        color: accent,
        position: [-2.05, 4.58, 0],
      },
    ]);
  }

  /** Scattered ruin rubble stones on the ground. */
  createRuinRubbleGeometry(scorched: boolean): THREE.BufferGeometry {
    const c1 = scorched ? 0x453837 : 0x808586;
    const c2 = scorched ? 0x332828 : 0x676c6e;
    const c3 = scorched ? 0x5c4842 : 0x9aa09e;

    return mergeColoredParts([
      {
        geometry: new THREE.BoxGeometry(0.76, 0.42, 0.62),
        color: c1,
        position: [0, 0.2, 0],
        rotation: [0.1, 0.35, -0.08],
      },
      {
        geometry: new THREE.BoxGeometry(0.56, 0.34, 0.48),
        color: c2,
        position: [0.64, 0.16, 0.34],
        rotation: [-0.08, 1.1, 0.14],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.32, 0),
        color: c3,
        position: [-0.52, 0.18, 0.32],
        scale: [1.1, 0.65, 0.9],
      },
    ]);
  }

  /** Smooth rounded river cobbles & wet bank stones. */
  createRiverStoneGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.IcosahedronGeometry(0.68, 1),
        color: 0x8e9391,
        position: [0, 0.26, 0],
        scale: [1.28, 0.56, 1.05],
      },
      {
        geometry: new THREE.IcosahedronGeometry(0.42, 1),
        color: 0xa4a69d,
        position: [0.56, 0.18, 0.28],
        scale: [1.15, 0.52, 0.92],
      },
      {
        geometry: new THREE.IcosahedronGeometry(0.32, 1),
        color: 0x767c7c,
        position: [-0.46, 0.14, -0.22],
        scale: [1.05, 0.5, 1.1],
      },
    ]);
  }

  /** Lakeside & riverbank reed / alang-alang grass cluster with cattail stalks. */
  createReedsGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.ConeGeometry(0.09, 1.45, 4),
        color: 0x4f9442,
        position: [0, 0.72, 0],
        rotation: [0.08, 0, 0.06],
      },
      {
        geometry: new THREE.ConeGeometry(0.08, 1.25, 4),
        color: 0x62ab4b,
        position: [0.22, 0.62, 0.12],
        rotation: [-0.14, 0.4, -0.18],
      },
      {
        geometry: new THREE.ConeGeometry(0.08, 1.32, 4),
        color: 0x3e7d39,
        position: [-0.2, 0.65, -0.1],
        rotation: [0.16, -0.3, 0.2],
      },
      {
        geometry: new THREE.ConeGeometry(0.07, 1.05, 4),
        color: 0x74b854,
        position: [0.1, 0.52, -0.22],
        rotation: [-0.22, 0.2, 0.08],
      },
      // Cattail stalk & brown fuzzy head
      {
        geometry: new THREE.CylinderGeometry(0.025, 0.03, 1.55, 4),
        color: 0x4c853d,
        position: [-0.08, 0.78, 0.18],
        rotation: [0.06, 0, -0.1],
      },
      {
        geometry: new THREE.CylinderGeometry(0.065, 0.065, 0.28, 5),
        color: 0x6b4428,
        position: [-0.13, 1.4, 0.22],
        rotation: [0.06, 0, -0.1],
      },
    ]);
  }

  /** Zone 3 jagged volcanic crater crystal formation. */
  createCraterCrystalGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: new THREE.ConeGeometry(0.42, 2.15, 5),
        color: 0xc026d3,
        position: [0, 1.0, 0],
        rotation: [0.12, 0.2, -0.16],
      },
      {
        geometry: new THREE.ConeGeometry(0.32, 1.55, 5),
        color: 0xe879f9,
        position: [0.44, 0.72, 0.22],
        rotation: [-0.18, 0.8, -0.38],
      },
      {
        geometry: new THREE.ConeGeometry(0.28, 1.3, 5),
        color: 0x9333ea,
        position: [-0.36, 0.6, -0.18],
        rotation: [0.22, -0.5, 0.34],
      },
      {
        geometry: new THREE.DodecahedronGeometry(0.55, 0),
        color: 0x423035,
        position: [0, 0.24, 0],
        scale: [1.3, 0.55, 1.2],
      },
    ]);
  }

  /** Zone 3 sun-bleached giant prehistoric fossil ribs emerging from desert sand. */
  createFossilBoneGeometry(): THREE.BufferGeometry {
    const bone = 0xe5dcc8;
    const boneShade = 0xc9be9f;
    return mergeColoredParts([
      // Spine ridge buried slightly in sand
      {
        geometry: new THREE.CylinderGeometry(0.18, 0.22, 3.2, 5),
        color: boneShade,
        position: [0, 0.22, 0],
        rotation: [Math.PI / 2, 0, 0],
      },
      // 3 pairs of curved prehistoric ribs arching upward
      {
        geometry: new THREE.BoxGeometry(0.16, 1.45, 0.2),
        color: bone,
        position: [-0.52, 0.76, -0.95],
        rotation: [0.06, 0, 0.34],
      },
      {
        geometry: new THREE.BoxGeometry(0.16, 1.38, 0.2),
        color: bone,
        position: [0.48, 0.72, -0.95],
        rotation: [-0.04, 0, -0.36],
      },
      {
        geometry: new THREE.BoxGeometry(0.18, 1.78, 0.22),
        color: bone,
        position: [-0.62, 0.92, 0],
        rotation: [0, 0, 0.32],
      },
      {
        geometry: new THREE.BoxGeometry(0.18, 1.65, 0.22),
        color: bone,
        position: [0.58, 0.86, 0],
        rotation: [0, 0, -0.34],
      },
      {
        geometry: new THREE.BoxGeometry(0.15, 1.25, 0.18),
        color: boneShade,
        position: [-0.46, 0.66, 0.95],
        rotation: [-0.08, 0, 0.36],
      },
      {
        geometry: new THREE.BoxGeometry(0.15, 1.15, 0.18),
        color: boneShade,
        position: [0.44, 0.6, 0.95],
        rotation: [0.06, 0, -0.38],
      },
    ]);
  }

  dispose(): void {
    this.sharedPropMaterial.dispose();
    for (const set of this.animalGeoCache.values()) {
      set.body.dispose();
      set.limb?.dispose();
      set.leftWing?.dispose();
      set.rightWing?.dispose();
      set.tail?.dispose();
      set.leftClaw?.dispose();
      set.rightClaw?.dispose();
      set.nightEyesGeo?.dispose();
    }
    this.animalGeoCache.clear();
    for (const d of this.sharedDisposables) {
      d.dispose();
    }
    this.sharedDisposables.length = 0;
  }
}
