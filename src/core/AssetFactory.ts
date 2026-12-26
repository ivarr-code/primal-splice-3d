import * as THREE from 'three';
import type { AnimalData, AnimalId } from '../data/animals';
import { TextureFactory, type PbrSurfaceKind } from './TextureFactory';

export type SocketName =
  | 'socket_head'
  | 'socket_back'
  | 'socket_arms'
  | 'socket_tail'
  | 'socket_body';

export type AvianWingVariant = 'eagle' | 'owl' | 'ice_eagle';

export interface SculptedWingGeometryPair {
  readonly innerGeo: THREE.BufferGeometry;
  readonly outerGeo: THREE.BufferGeometry;
  readonly wristOffset: readonly [number, number, number];
}

interface WingPaletteSpec {
  readonly bone: number;
  readonly secondaryA: number;
  readonly secondaryB: number;
  readonly covert: number;
  readonly primaryA: number;
  readonly primaryTip: number;
  readonly widthScale: number;
  readonly lengthScale: number;
  readonly sharpness: number;
  readonly slotSpread: number;
}

const WING_PALETTES: Readonly<Record<AvianWingVariant, WingPaletteSpec>> = {
  eagle: {
    bone: 0x5c3920,
    secondaryA: 0x7a4e2e,
    secondaryB: 0x623d23,
    covert: 0xf0dfc2,
    primaryA: 0x4b2d19,
    primaryTip: 0x26150a,
    widthScale: 1.0,
    lengthScale: 1.04,
    sharpness: 0.94,
    slotSpread: 1.0,
  },
  owl: {
    bone: 0x6b5645,
    secondaryA: 0x7d6552,
    secondaryB: 0x4d3c30,
    covert: 0xf4e3c1,
    primaryA: 0x685241,
    primaryTip: 0x3b2d23,
    widthScale: 1.24,
    lengthScale: 0.96,
    sharpness: 0.62,
    slotSpread: 0.72,
  },
  ice_eagle: {
    bone: 0xbce3f7,
    secondaryA: 0xcbe9fa,
    secondaryB: 0x93d4f6,
    covert: 0xf8fafc,
    primaryA: 0x38bdf8,
    primaryTip: 0x0284c7,
    widthScale: 0.92,
    lengthScale: 1.12,
    sharpness: 1.0,
    slotSpread: 1.15,
  },
};

const SCULPTED_WING_CACHE = new Map<string, SculptedWingGeometryPair>();
const WILD_WING_CACHE = new Map<string, THREE.BufferGeometry>();

/**
 * Sculpts a 100% solid, watertight, aerodynamically cambered 3D avian flight feather blade.
 * Features a subtle central quill ridge (diamond airfoil cross-section) tapering cleanly to a razor tip
 * along -Z (0 -> -length), with ZERO hollow faces and only ~36 triangles per feather!
 */
function createFeatherBladeGeo(
  length: number,
  width: number,
  thickness: number,
  sharpness: number,
): THREE.BufferGeometry {
  const tipKeep = 1.18 - sharpness * 0.58;
  const fracs = [0.0, 0.14, 0.38, 0.68, 0.88];
  const wLs = [0.16, 0.5, 0.58, 0.46, 0.24 * tipKeep];
  const wRs = [0.16, 0.42, 0.48, 0.38, 0.21 * tipKeep];
  const ths = [0.72, 1.0, 0.9, 0.62, 0.32];

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Ring vertices: 4 per station [0: Left, 1: TopQuill, 2: Right, 3: BottomKeel]
  for (let i = 0; i < fracs.length; i++) {
    const f = fracs[i];
    const z = -f * length;
    const yCamber = Math.sin(f * Math.PI * 0.85) * 0.032 * length;
    const xl = -wLs[i] * width;
    const xr = wRs[i] * width;
    const thTop = ths[i] * thickness;
    const thBot = thTop * 0.55;

    positions.push(xl, yCamber, z); // 0: Left edge
    uvs.push(0, f);
    positions.push(0, yCamber + thTop, z); // 1: Top quill spine
    uvs.push(0.5, f);
    positions.push(xr, yCamber, z); // 2: Right edge
    uvs.push(1, f);
    positions.push(0, yCamber - thBot, z); // 3: Bottom keel
    uvs.push(0.5, f);
  }

  // Base cap center (index = fracs.length * 4) & sharp Tip apex (index = fracs.length * 4 + 1)
  const baseIdx = fracs.length * 4;
  positions.push(0, 0, 0);
  uvs.push(0.5, 0);

  const tipIdx = baseIdx + 1;
  positions.push(0, 0.008 * length, -length);
  uvs.push(0.5, 1);

  // Close quill base cap (outward normal +Z)
  indices.push(baseIdx, 1, 0, baseIdx, 2, 1, baseIdx, 3, 2, baseIdx, 0, 3);

  // Side strips between rings (outward normals on Top-Left, Top-Right, Bot-Right, Bot-Left)
  for (let i = 0; i < fracs.length - 1; i++) {
    const r0 = i * 4;
    const r1 = (i + 1) * 4;
    for (let s = 0; s < 4; s++) {
      const sn = (s + 1) % 4;
      const a = r0 + s;
      const b = r0 + sn;
      const c = r1 + sn;
      const d = r1 + s;
      indices.push(a, b, c, a, c, d);
    }
  }

  // Close sharp feather tip pyramid
  const lastRing = (fracs.length - 1) * 4;
  for (let s = 0; s < 4; s++) {
    const sn = (s + 1) % 4;
    indices.push(lastRing + s, lastRing + sn, tipIdx);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpts a 100% solid, watertight tapered aerodynamic leading-edge wing spar (12 triangles, ZERO spheres!).
 */
function createLeadingEdgeGeo(
  spanX: number,
  side: -1 | 1,
  rootChord: number,
  tipChord: number,
  sweepZ: number,
  thickness: number,
): THREE.BufferGeometry {
  const x0 = 0;
  const x1 = side * spanX;
  const h0 = thickness * 0.5;
  const h1 = thickness * 0.34;
  const rc = rootChord * 0.5;
  const tc = tipChord * 0.5;
  const z1 = -sweepZ;

  // Build 8 vertices with consistent orientation regardless of side sign
  const xMin = Math.min(x0, x1);
  const xMax = Math.max(x0, x1);
  const isRight = side > 0;
  const cL = isRight ? rc : tc;
  const cR = isRight ? tc : rc;
  const hL = isRight ? h0 : h1;
  const hR = isRight ? h1 : h0;
  const zL = isRight ? 0 : z1;
  const zR = isRight ? z1 : 0;

  // 0..3: left end (xMin), 4..7: right end (xMax) -> [TopFront, TopBack, BotBack, BotFront]
  const positions = new Float32Array([
    xMin, hL, zL + cL,
    xMin, hL, zL - cL,
    xMin, -hL, zL - cL,
    xMin, -hL, zL + cL,
    xMax, hR, zR + cR,
    xMax, hR, zR - cR,
    xMax, -hR, zR - cR,
    xMax, -hR, zR + cR,
  ]);
  const indices = [
    // Top (+Y)
    0, 4, 5, 0, 5, 1,
    // Bottom (-Y)
    3, 2, 6, 3, 6, 7,
    // Front (+Z)
    0, 3, 7, 0, 7, 4,
    // Back (-Z)
    1, 5, 6, 1, 6, 2,
    // Left cap (-X)
    0, 1, 2, 0, 2, 3,
    // Right cap (+X)
    4, 7, 6, 4, 6, 5,
  ];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Shared cached 2-segment sculpted feathered wing builder (`innerWing` + `outerWing`)
 * used by Player Chimera, Rival/Ghost/Prime Chimeras, and wild birds (only 2 draw calls per wing!).
 */
export function getSculptedAvianWingGeometries(
  variant: AvianWingVariant,
  side: -1 | 1,
): SculptedWingGeometryPair {
  const key = `${variant}_${side}`;
  const existing = SCULPTED_WING_CACHE.get(key);
  if (existing) return existing;

  const pal = WING_PALETTES[variant];
  const s = side;
  const innerSpan = 0.68 * pal.lengthScale;
  const wristOffset: [number, number, number] = [s * innerSpan, 0.055, -0.06];

  // -------------------- 1. INNER WING (Shoulder -> Wrist) --------------------
  const innerParts: ColoredPart[] = [
    // Flat leading-edge humerus/forearm spar
    {
      geometry: createLeadingEdgeGeo(innerSpan * 1.02, s, 0.14, 0.1, 0.06, 0.055),
      color: pal.bone,
      position: [0, 0.02, 0.03],
      rotation: [0, 0, s * 0.06],
    },
  ];

  // Row 1: 7 overlapping flat Secondary Flight Feathers
  const secCount = 7;
  for (let i = 0; i < secCount; i++) {
    const t = i / (secCount - 1);
    const fx = s * (0.07 + t * (innerSpan - 0.08));
    const fz = -0.02 - t * 0.04;
    const fLen = (0.48 + Math.sin(t * Math.PI * 0.85) * 0.24) * pal.lengthScale;
    const fW = 0.145 * pal.widthScale;
    const yaw = -s * (0.08 + t * 0.24);
    const pitch = -0.05 - t * 0.04;
    innerParts.push({
      geometry: createFeatherBladeGeo(fLen, fW, 0.016, pal.sharpness),
      color: i % 2 === 0 ? pal.secondaryA : pal.secondaryB,
      position: [fx, 0.015 + t * 0.03, fz],
      rotation: [pitch, yaw, s * 0.04],
    });
  }

  // Row 2: 6 shorter layered Upper Covert Feathers bridging leading edge seamlessly
  const covCount = 6;
  for (let i = 0; i < covCount; i++) {
    const t = i / (covCount - 1);
    const fx = s * (0.06 + t * (innerSpan - 0.1));
    const fz = 0.01 - t * 0.03;
    const fLen = (0.28 + Math.sin(t * Math.PI * 0.9) * 0.11) * pal.lengthScale;
    const fW = 0.15 * pal.widthScale;
    const yaw = -s * (0.05 + t * 0.18);
    innerParts.push({
      geometry: createFeatherBladeGeo(fLen, fW, 0.015, pal.sharpness * 0.85),
      color: pal.covert,
      position: [fx, 0.04 + t * 0.025, fz],
      rotation: [-0.03, yaw, s * 0.05],
    });
  }

  const innerGeo = mergeColoredParts(innerParts);
  for (const p of innerParts) p.geometry.dispose();

  // -------------------- 2. OUTER WING (Wrist -> Slotted Wingtip) --------------------
  const outerSpan = 0.62 * pal.lengthScale;
  const outerParts: ColoredPart[] = [
    // Tapered outer carpal leading-edge spar
    {
      geometry: createLeadingEdgeGeo(outerSpan, s, 0.1, 0.035, 0.12, 0.044),
      color: pal.bone,
      position: [0, 0.015, 0.02],
      rotation: [0, 0, s * 0.03],
    },
  ];

  // 7 Fanned Primary Flight Feathers with crisp aerodynamic slotted wingtips!
  const priCount = 7;
  for (let i = 0; i < priCount; i++) {
    const t = i / (priCount - 1); // 0 = near wrist, 1 = longest outer razor primary
    const fx = s * (0.04 + t * outerSpan * 0.92);
    const fz = -t * 0.09;
    const fLen = (0.64 + Math.sin(t * Math.PI * 0.72) * 0.34 + t * 0.14) * pal.lengthScale;
    // Outer slotted primaries slightly narrower for crisp distinct feather gaps
    const slotNarrow = i >= 3 ? 0.84 : 1.0;
    const fW = 0.132 * pal.widthScale * slotNarrow;
    // Fan outward progressively from wrist (~24 deg) to sleek swept wingtip (~78 deg)
    const fanYaw = -s * (0.36 + t * 0.92 * pal.slotSpread);
    const tipCurlUp = i >= 4 ? s * (0.08 + (i - 4) * 0.055) : s * 0.03;
    outerParts.push({
      geometry: createFeatherBladeGeo(fLen, fW, 0.015, pal.sharpness),
      color: i >= 4 ? pal.primaryTip : pal.primaryA,
      position: [fx, 0.01 + (i >= 4 ? (i - 3) * 0.012 : 0), fz],
      rotation: [-0.04, fanYaw, tipCurlUp],
    });
  }

  // 4 Outer Primary Coverts seamlessly covering the wrist hinge
  for (let i = 0; i < 4; i++) {
    const t = i / 3;
    const fx = s * (0.02 + t * outerSpan * 0.65);
    const fz = -t * 0.05;
    const fLen = (0.36 - t * 0.08) * pal.lengthScale;
    const fW = 0.135 * pal.widthScale;
    outerParts.push({
      geometry: createFeatherBladeGeo(fLen, fW, 0.014, pal.sharpness * 0.85),
      color: variant === 'owl' && i % 2 === 1 ? pal.secondaryB : pal.covert,
      position: [fx, 0.035, fz],
      rotation: [-0.02, -s * (0.28 + t * 0.48), s * 0.04],
    });
  }

  const outerGeo = mergeColoredParts(outerParts);
  for (const p of outerParts) p.geometry.dispose();

  const pair: SculptedWingGeometryPair = { innerGeo, outerGeo, wristOffset };
  SCULPTED_WING_CACHE.set(key, pair);
  return pair;
}

/**
 * Merged single-draw-call sculpted wing geometry for wild birds (`eagle`, `owl`, `ice_eagle`).
 */
export function getSculptedAvianWildWingGeometry(
  variant: AvianWingVariant,
  side: -1 | 1,
): THREE.BufferGeometry {
  const key = `wild_${variant}_${side}`;
  const existing = WILD_WING_CACHE.get(key);
  if (existing) return existing;

  const pair = getSculptedAvianWingGeometries(variant, side);
  const [wx, wy, wz] = pair.wristOffset;
  const merged = mergeColoredParts([
    { geometry: pair.innerGeo, color: 0xffffff, position: [0, 0, 0] },
    { geometry: pair.outerGeo, color: 0xffffff, position: [wx, wy, wz], rotation: [0, 0, side * 0.04] },
  ]);
  // Preserve original vertex colors from innerGeo & outerGeo (mergeColoredParts multiplies only when needed,
  // so copy exact color attributes directly for faithful multi-tone feather plumage!)
  const inCol = pair.innerGeo.getAttribute('color') as THREE.BufferAttribute;
  const outCol = pair.outerGeo.getAttribute('color') as THREE.BufferAttribute;
  const mergedColors = new Float32Array((inCol.count + outCol.count) * 3);
  mergedColors.set(inCol.array as Float32Array, 0);
  mergedColors.set(outCol.array as Float32Array, inCol.count * 3);
  merged.setAttribute('color', new THREE.BufferAttribute(mergedColors, 3));

  WILD_WING_CACHE.set(key, merged);
  return merged;
}

/** Flat fanned avian tail feathers (replaces old flattened-sphere tail blob on wild birds!). */
function createFannedTailParts(colorMain: number, colorTip: number, yPos: number, zPos: number): ColoredPart[] {
  const parts: ColoredPart[] = [];
  for (let i = -2; i <= 2; i++) {
    const yaw = i * 0.16;
    const len = 0.56 - Math.abs(i) * 0.05;
    parts.push({
      geometry: createFeatherBladeGeo(len, 0.16, 0.016, 0.78),
      color: Math.abs(i) === 2 ? colorTip : colorMain,
      position: [i * 0.055, yPos, zPos],
      rotation: [0.1, yaw, 0],
    });
  }
  return parts;
}

export interface PlayerRigParts {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  rollPivot: THREE.Group;
  torsoGroup: THREE.Group;
  headGroup: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftElbowPivot: THREE.Group;
  rightElbowPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  leftKneePivot: THREE.Group;
  rightKneePivot: THREE.Group;
  // Separated base human visual groups (hidden cleanly on True Limb Swapping!)
  baseHeadVisual: THREE.Group;
  baseTorsoVisual: THREE.Group;
  baseLeftArmVisual: THREE.Group;
  baseRightArmVisual: THREE.Group;
  baseLeftLegVisual: THREE.Group;
  baseRightLegVisual: THREE.Group;
  // Direct bone-mounted mutation containers (move 1:1 with pivots -> zero double limbs!)
  armMutateLeft: THREE.Group;
  armMutateRight: THREE.Group;
  legMutateLeft: THREE.Group;
  legMutateRight: THREE.Group;
  torsoMaterial: THREE.MeshStandardMaterial;
  defaultTorsoColor: number;
  contactShadow: THREE.Mesh;
  sockets: Record<SocketName, THREE.Group>;
  materials: THREE.MeshStandardMaterial[];
}

export interface AnimalRigParts {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  baseMaterial: THREE.MeshStandardMaterial;
  meshes: THREE.Mesh[];
  limbs: THREE.Object3D[];
  wings?: [THREE.Object3D, THREE.Object3D];
  tailPivot?: THREE.Object3D;
  claws?: [THREE.Object3D, THREE.Object3D];
  nightEyes?: THREE.Mesh;
  contactShadow: THREE.Mesh;
  hpBarGroup: THREE.Group;
  hpBarTrail: THREE.Mesh;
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
  uvScale?: number;
}

interface AnimalSurfaceProfile {
  readonly surface: PbrSurfaceKind;
  readonly roughness: number;
  readonly metalness: number;
  readonly bumpScale: number;
}

function getAnimalSurfaceProfile(id: AnimalId): AnimalSurfaceProfile {
  switch (id) {
    case 'tiger':
      return { surface: 'tiger', roughness: 0.8, metalness: 0.04, bumpScale: 0.08 };
    case 'panther':
      return { surface: 'panther', roughness: 0.54, metalness: 0.12, bumpScale: 0.06 };
    case 'crocodile':
    case 'komodo':
    case 'cobra':
      return { surface: 'scales', roughness: 0.42, metalness: 0.09, bumpScale: 0.14 };
    case 'turtle':
      return { surface: 'scales', roughness: 0.62, metalness: 0.06, bumpScale: 0.18 };
    case 'frog':
      return { surface: 'scales', roughness: 0.3, metalness: 0.08, bumpScale: 0.05 };
    case 'scorpion':
    case 'boss_emperor_scorpion':
      return { surface: 'chitin', roughness: 0.3, metalness: 0.2, bumpScale: 0.12 };
    case 'rhino':
    case 'hippo':
    case 'boar':
      return { surface: 'hide', roughness: 0.78, metalness: 0.05, bumpScale: 0.16 };
    case 'eagle':
    case 'owl':
    case 'ice_eagle':
      return { surface: 'feathers', roughness: 0.74, metalness: 0.04, bumpScale: 0.1 };
    case 'boss_frost_mammoth':
      return { surface: 'fur', roughness: 0.84, metalness: 0.06, bumpScale: 0.14 };
    default:
      // rabbit, deer, wolf, bear, fox, gorilla, lion, boss_alpha_bear, arctic_fox, snow_wolf, polar_bear
      return { surface: 'fur', roughness: 0.85, metalness: 0.04, bumpScale: 0.09 };
  }
}

/**
 * Deterministically deforms an indexed geometry's vertices along smooth 3D trigonometric waves
 * before recomputing smooth vertex normals, giving rocks, canopies, and ruins organic silhouettes.
 */
function deformOrganic(
  geom: THREE.BufferGeometry,
  amplitude: number,
  frequency = 2.4,
  seed = 1.0,
): THREE.BufferGeometry {
  const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const dir = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i);
    const n1 = Math.sin(v.x * frequency + seed * 1.7) * Math.cos(v.y * frequency * 1.15 - seed);
    const n2 = Math.sin((v.z * frequency * 1.3 + v.x * 0.8) + seed * 3.1);
    const disp = (n1 * 0.65 + n2 * 0.35) * amplitude;
    if (v.lengthSq() > 1e-6) {
      dir.copy(v).normalize();
      v.addScaledVector(dir, disp);
      posAttr.setXYZ(i, v.x, v.y, v.z);
    }
  }
  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
  return geom;
}

/** Smooth tapered curved tube geometry helper for organic tails, horns, tusks, ribs & antlers. */
function makeTube(
  points: Array<[number, number, number]>,
  radius: number,
  tubularSegments = 10,
  radialSegments = 8,
): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  return new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
}

/**
 * Merges colored sub-geometries while PRESERVING smooth interpolated vertex normals and UVs!
 * Computing normals on indexed geometry BEFORE calling toNonIndexed() ensures smooth organic
 * lighting with zero flat-facet seams while still supporting per-part vertex colors.
 */
function mergeColoredParts(parts: ColoredPart[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];

  const matrix = new THREE.Matrix4();
  const normalMatrix = new THREE.Matrix3();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const col = new THREE.Color();
  const tmpP = new THREE.Vector3();
  const tmpN = new THREE.Vector3();

  for (const part of parts) {
    const src = part.geometry.clone();
    // Ensure smooth normals exist BEFORE converting to non-indexed
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    const geom = src.index ? src.toNonIndexed() : src;
    if (geom !== src) src.dispose();

    pos.set(...(part.position ?? [0, 0, 0]));
    euler.set(...(part.rotation ?? [0, 0, 0]));
    quat.setFromEuler(euler);
    scl.set(...(part.scale ?? [1, 1, 1]));
    matrix.compose(pos, quat, scl);
    normalMatrix.getNormalMatrix(matrix);

    const posAttr = geom.getAttribute('position');
    const normAttr = geom.getAttribute('normal');
    const uvAttr = geom.getAttribute('uv');
    const uvScale = part.uvScale ?? 1.0;
    col.setHex(part.color);

    for (let i = 0; i < posAttr.count; i++) {
      tmpP.fromBufferAttribute(posAttr, i).applyMatrix4(matrix);
      tmpN.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();

      positions.push(tmpP.x, tmpP.y, tmpP.z);
      normals.push(tmpN.x, tmpN.y, tmpN.z);
      colors.push(col.r, col.g, col.b);

      if (uvAttr) {
        uvs.push(uvAttr.getX(i) * uvScale, uvAttr.getY(i) * uvScale);
      } else {
        // Fallback box-projected UV from transformed position
        uvs.push((tmpP.x + tmpP.z) * 0.55 * uvScale, tmpP.y * 0.55 * uvScale);
      }
    }

    prepared.push(geom);
  }

  for (const g of prepared) {
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

export class AssetFactory {
  private readonly woodPropMaterial: THREE.MeshStandardMaterial;
  private readonly foliagePropMaterial: THREE.MeshStandardMaterial;
  private readonly stonePropMaterial: THREE.MeshStandardMaterial;
  private readonly crystalPropMaterial: THREE.MeshStandardMaterial;
  private readonly glacierIceMaterial: THREE.MeshStandardMaterial;

  private readonly animalGeoCache = new Map<AnimalId, AnimalGeometrySet>();
  private readonly animalMatCache = new Map<AnimalId, THREE.MeshStandardMaterial>();
  private readonly nightEyeMatCache = new Map<number, THREE.MeshBasicMaterial>();
  private readonly bossAoeMatCache = new Map<number, THREE.MeshStandardMaterial>();
  private readonly sharedDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];

  private readonly hitFlashMat: THREE.MeshStandardMaterial;
  private readonly stunStateMat: THREE.MeshStandardMaterial;
  private readonly telegraphStateMat: THREE.MeshStandardMaterial;

  private readonly hpBgGeo: THREE.PlaneGeometry;
  private readonly hpFillGeo: THREE.PlaneGeometry;
  private readonly hpBgMat: THREE.MeshBasicMaterial;
  private readonly hpTrailMat: THREE.MeshBasicMaterial;
  private readonly hpFillMat: THREE.MeshBasicMaterial;
  private readonly contactShadowGeo: THREE.PlaneGeometry;
  private readonly contactShadowMat: THREE.MeshBasicMaterial;
  private readonly orbCrystalGeo: THREE.OctahedronGeometry;
  private readonly orbRingGeo: THREE.TorusGeometry;
  private readonly orbBeaconGeo: THREE.CylinderGeometry;
  private readonly projectileGeo: THREE.IcosahedronGeometry;
  private readonly slashArcGeo: THREE.BufferGeometry;
  private readonly particleGeo: THREE.IcosahedronGeometry;

  constructor() {
    const texFactory = TextureFactory.getInstance();
    const barkSet = texFactory.getSurfaceSet('bark');
    const foliageSet = texFactory.getSurfaceSet('foliage');
    const stoneSet = texFactory.getSurfaceSet('stone');

    this.woodPropMaterial = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: false,
        map: barkSet.map,
        bumpMap: barkSet.bumpMap,
        bumpScale: 0.28,
        roughnessMap: barkSet.roughnessMap,
        roughness: 0.92,
        metalness: 0.02,
      }),
      barkSet.bumpMap,
      0.28,
    );

    this.foliagePropMaterial = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: false,
        map: foliageSet.map,
        bumpMap: foliageSet.bumpMap,
        bumpScale: 0.14,
        roughnessMap: foliageSet.roughnessMap,
        roughness: 0.84,
        metalness: 0.02,
      }),
      foliageSet.bumpMap,
      0.14,
    );

    this.stonePropMaterial = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: false,
        map: stoneSet.map,
        bumpMap: stoneSet.bumpMap,
        bumpScale: 0.24,
        roughnessMap: stoneSet.roughnessMap,
        roughness: 0.88,
        metalness: 0.04,
      }),
      stoneSet.bumpMap,
      0.24,
    );

    this.crystalPropMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: false,
      roughness: 0.22,
      metalness: 0.18,
      emissive: 0x3b0764,
      emissiveIntensity: 0.24,
      envMapIntensity: 1.4,
    });

    this.glacierIceMaterial = texFactory.registerMaterial(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: false,
        bumpMap: stoneSet.bumpMap,
        bumpScale: 0.1,
        roughness: 0.16,
        metalness: 0.14,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.18,
        envMapIntensity: 1.5,
      }),
      stoneSet.bumpMap,
      0.1,
    );

    // Shared emissive state override materials (reused across all animals: zero per-animal clones!)
    this.hitFlashMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: false,
      emissive: 0xffffff,
      emissiveIntensity: 0.88,
      roughness: 0.6,
      metalness: 0.05,
    });
    this.stunStateMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: false,
      emissive: 0xfacc15,
      emissiveIntensity: 0.62,
      roughness: 0.65,
      metalness: 0.05,
    });
    this.telegraphStateMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: false,
      emissive: 0xff3b2f,
      emissiveIntensity: 0.72,
      roughness: 0.6,
      metalness: 0.05,
    });

    // High-contrast 3-layer non-boss HP bar (immune to fog, night darkness & ACES tone mapping)
    this.hpBgGeo = new THREE.PlaneGeometry(1.42, 0.22);
    this.hpFillGeo = new THREE.PlaneGeometry(1.28, 0.13);
    this.hpFillGeo.translate(0.64, 0, 0);

    this.hpBgMat = new THREE.MeshBasicMaterial({
      color: 0x0b0f14,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
      fog: false,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.hpTrailMat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 1.0,
      toneMapped: false,
      fog: false,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.hpFillMat = new THREE.MeshBasicMaterial({
      color: 0xff2222,
      transparent: true,
      opacity: 1.0,
      toneMapped: false,
      fog: false,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    // Shared grounded Contact Shadow plane + radial texture reused under Player, Rivals & Animals
    this.contactShadowGeo = new THREE.PlaneGeometry(1.0, 1.0);
    this.contactShadowGeo.rotateX(-Math.PI / 2);
    this.contactShadowMat = new THREE.MeshBasicMaterial({
      map: texFactory.getContactShadowTexture(),
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.orbCrystalGeo = new THREE.OctahedronGeometry(0.36, 0);
    this.orbRingGeo = new THREE.TorusGeometry(0.58, 0.045, 6, 16);
    this.orbRingGeo.rotateX(Math.PI / 2);
    this.orbBeaconGeo = new THREE.CylinderGeometry(0.14, 0.42, 15, 8, 1, true);
    this.orbBeaconGeo.translate(0, 7.5, 0);
    this.projectileGeo = new THREE.IcosahedronGeometry(0.28, 1);

    this.slashArcGeo = this.createSlashArcGeometry();
    this.particleGeo = new THREE.IcosahedronGeometry(0.12, 0);

    this.sharedDisposables.push(
      this.hitFlashMat,
      this.stunStateMat,
      this.telegraphStateMat,
      this.hpBgGeo,
      this.hpFillGeo,
      this.hpBgMat,
      this.hpTrailMat,
      this.hpFillMat,
      this.contactShadowGeo,
      this.contactShadowMat,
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
    return this.stonePropMaterial;
  }

  getWoodPropMaterial(): THREE.MeshStandardMaterial {
    return this.woodPropMaterial;
  }

  getFoliagePropMaterial(): THREE.MeshStandardMaterial {
    return this.foliagePropMaterial;
  }

  getStonePropMaterial(): THREE.MeshStandardMaterial {
    return this.stonePropMaterial;
  }

  getCrystalPropMaterial(): THREE.MeshStandardMaterial {
    return this.crystalPropMaterial;
  }

  getGlacierIceMaterial(): THREE.MeshStandardMaterial {
    return this.glacierIceMaterial;
  }

  createOrganicMaterial(
    color: number,
    surface: PbrSurfaceKind | null = 'cloth',
    roughness = 0.78,
    metalness = 0.05,
    bumpScale = 0.08,
    withRimLight = true,
  ): THREE.MeshStandardMaterial {
    const texFactory = TextureFactory.getInstance();
    let mat: THREE.MeshStandardMaterial;
    if (!surface) {
      mat = new THREE.MeshStandardMaterial({
        color,
        flatShading: false,
        roughness,
        metalness,
      });
    } else {
      const set = texFactory.getSurfaceSet(surface);
      mat = texFactory.registerMaterial(
        new THREE.MeshStandardMaterial({
          color,
          flatShading: false,
          map: set.map,
          bumpMap: set.bumpMap,
          bumpScale,
          roughnessMap: set.roughnessMap,
          roughness,
          metalness,
        }),
        set.bumpMap,
        bumpScale,
      );
    }
    return withRimLight ? texFactory.applyCreatureRimLighting(mat) : mat;
  }

  /**
   * Builds a smooth organic semi-realistic human hunter rig with feet resting at y = 0,
   * separated animation pivots vs base visual meshes (enabling True Limb Swapping with zero double limbs),
   * grounded contact shadow, and 5 mutation sockets.
   */
  createBaseHumanRig(): PlayerRigParts {
    const root = new THREE.Group();
    root.name = 'player_root';

    const contactShadow = new THREE.Mesh(this.contactShadowGeo, this.contactShadowMat);
    contactShadow.position.set(0, 0.04, 0);
    contactShadow.scale.set(1.38, 1, 1.38);
    contactShadow.renderOrder = 2;
    root.add(contactShadow);

    const bodyPivot = new THREE.Group();
    bodyPivot.name = 'body_pivot';
    root.add(bodyPivot);

    // Center-of-mass rollPivot (y = 0.85) wrapping the entire body + all 5 sockets for authentic tucked combat rolls!
    const rollPivot = new THREE.Group();
    rollPivot.name = 'roll_pivot';
    rollPivot.position.set(0, 0.85, 0);
    bodyPivot.add(rollPivot);

    const rollInner = new THREE.Group();
    rollInner.name = 'roll_inner';
    rollInner.position.set(0, -0.85, 0);
    rollPivot.add(rollInner);

    const defaultTorsoColor = 0x287c72;
    const skinMat = this.createOrganicMaterial(0xebb891, 'cloth', 0.68, 0.02, 0.03);
    const hairMat = this.createOrganicMaterial(0x36241c, 'fur', 0.86, 0.04, 0.09);
    const tunicMat = this.createOrganicMaterial(defaultTorsoColor, 'cloth', 0.82, 0.03, 0.08);
    const vestAccentMat = this.createOrganicMaterial(0xcf913c, 'hide', 0.56, 0.14, 0.07);
    const pantsMat = this.createOrganicMaterial(0x3c4756, 'cloth', 0.86, 0.03, 0.08);
    const bootMat = this.createOrganicMaterial(0x4b3122, 'hide', 0.72, 0.06, 0.1);
    const eyeMat = this.createOrganicMaterial(0x14191f, null, 0.18, 0.15, 0, false);

    // Sculpted organic pelvis / hips (y = 0.78)
    const pelvis = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.16, 4, 8), pantsMat);
    pelvis.rotation.z = Math.PI / 2;
    pelvis.scale.set(0.82, 1.0, 0.88);
    pelvis.position.set(0, 0.78, 0);
    pelvis.castShadow = true;
    pelvis.receiveShadow = true;
    rollInner.add(pelvis);

    // Torso pivot attached above pelvis (y = 0.88)
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, 0.88, 0);
    rollInner.add(torsoGroup);

    const baseTorsoVisual = new THREE.Group();
    baseTorsoVisual.name = 'base_torso_visual';
    torsoGroup.add(baseTorsoVisual);

    const chest = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.21, 0.58, 10), tunicMat);
    chest.scale.set(1.06, 1.0, 0.68);
    chest.position.set(0, 0.31, 0);
    chest.castShadow = true;
    chest.receiveShadow = true;
    baseTorsoVisual.add(chest);

    const upperChest = new THREE.Mesh(new THREE.SphereGeometry(0.27, 10, 8), tunicMat);
    upperChest.scale.set(1.12, 0.56, 0.7);
    upperChest.position.set(0, 0.54, 0);
    upperChest.castShadow = true;
    baseTorsoVisual.add(upperChest);

    const rimFactory = TextureFactory.getInstance();
    const beltMat = rimFactory.applyCreatureRimLighting(bootMat.clone());
    const neckSkinMat = rimFactory.applyCreatureRimLighting(skinMat.clone());

    const belt = new THREE.Mesh(new THREE.TorusGeometry(0.225, 0.055, 6, 14), beltMat);
    belt.rotation.x = Math.PI / 2;
    belt.scale.set(1.04, 0.76, 1.0);
    belt.position.set(0, 0.04, 0);
    belt.castShadow = true;
    baseTorsoVisual.add(belt);

    const buckle = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.04, 3, 6), vestAccentMat);
    buckle.rotation.z = Math.PI / 2;
    buckle.position.set(0, 0.04, 0.175);
    baseTorsoVisual.add(buckle);

    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.042, 6, 12), vestAccentMat);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, 0.63, 0.01);
    baseTorsoVisual.add(collar);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.1, 0.14, 8), neckSkinMat);
    neck.position.set(0, 0.67, 0);
    neck.castShadow = true;
    baseTorsoVisual.add(neck);

    // Proportional organic head pivot attached at neck (y = 0.68 relative to torso)
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.68, 0);
    torsoGroup.add(headGroup);

    const baseHeadVisual = new THREE.Group();
    baseHeadVisual.name = 'base_head_visual';
    headGroup.add(baseHeadVisual);

    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.215, 12, 10), skinMat);
    headMesh.scale.set(0.92, 1.08, 0.96);
    headMesh.position.set(0, 0.23, 0);
    headMesh.castShadow = true;
    headMesh.receiveShadow = true;
    baseHeadVisual.add(headMesh);

    const jawMesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), skinMat);
    jawMesh.scale.set(0.9, 0.85, 0.92);
    jawMesh.position.set(0, 0.12, 0.05);
    baseHeadVisual.add(jawMesh);

    const noseMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.03, 3, 6), skinMat);
    noseMesh.rotation.x = 0.35;
    noseMesh.position.set(0, 0.21, 0.205);
    baseHeadVisual.add(noseMesh);

    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.23, 10, 8), hairMat);
    hairCap.scale.set(0.96, 0.72, 1.02);
    hairCap.position.set(0, 0.31, -0.025);
    hairCap.castShadow = true;
    baseHeadVisual.add(hairCap);

    const hairBack = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), hairMat);
    hairBack.scale.set(1.0, 0.92, 0.76);
    hairBack.position.set(0, 0.21, -0.1);
    baseHeadVisual.add(hairBack);

    const eyeGeo = new THREE.SphereGeometry(0.028, 6, 6);
    const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
    leftEye.position.set(-0.072, 0.24, 0.185);
    const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
    rightEye.position.set(0.072, 0.24, 0.185);
    baseHeadVisual.add(leftEye, rightEye);

    // Independent arm materials so 5-zone 3D highlighting & progressive arm morphing never bleed into head/torso!
    const rimTex = TextureFactory.getInstance();
    const armSleeveMat = rimTex.applyCreatureRimLighting(tunicMat.clone());
    const armSkinMat = rimTex.applyCreatureRimLighting(skinMat.clone());

    // Separated Arm Pivots + Elbow Bend Pivots + Base Human Visuals + Direct Bone Mutation Containers
    const createArm = (
      side: -1 | 1,
    ): {
      pivot: THREE.Group;
      elbowPivot: THREE.Group;
      baseVisual: THREE.Group;
      mutateMount: THREE.Group;
    } => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.315, 0.54, 0);

      const baseVisual = new THREE.Group();
      baseVisual.name = side < 0 ? 'base_left_arm_visual' : 'base_right_arm_visual';
      pivot.add(baseVisual);

      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.092, 8, 6), armSleeveMat);
      shoulder.scale.set(0.92, 1.04, 0.94);
      shoulder.castShadow = true;
      baseVisual.add(shoulder);

      const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.072, 0.2, 4, 8), armSleeveMat);
      upper.position.set(side * 0.015, -0.15, 0);
      upper.castShadow = true;
      baseVisual.add(upper);

      const elbowPivot = new THREE.Group();
      elbowPivot.name = side < 0 ? 'left_elbow_pivot' : 'right_elbow_pivot';
      elbowPivot.position.set(side * 0.018, -0.28, 0);
      baseVisual.add(elbowPivot);

      const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.2, 4, 8), armSkinMat);
      forearm.position.set(side * 0.002, -0.14, 0.015);
      forearm.castShadow = true;
      elbowPivot.add(forearm);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.058, 8, 6), armSkinMat);
      hand.scale.set(0.9, 1.1, 0.95);
      hand.position.set(side * 0.002, -0.29, 0.025);
      hand.castShadow = true;
      elbowPivot.add(hand);

      const mutateMount = new THREE.Group();
      mutateMount.name = side < 0 ? 'arm_mutate_left' : 'arm_mutate_right';
      pivot.add(mutateMount);

      return { pivot, elbowPivot, baseVisual, mutateMount };
    };

    const leftArmBuilt = createArm(-1);
    const rightArmBuilt = createArm(1);
    const leftArmPivot = leftArmBuilt.pivot;
    const rightArmPivot = rightArmBuilt.pivot;
    torsoGroup.add(leftArmPivot, rightArmPivot);

    // Separated Leg Pivots + Knee Bend Pivots + Base Human Visuals + Direct Bone Mutation Containers
    const createLeg = (
      side: -1 | 1,
    ): {
      pivot: THREE.Group;
      kneePivot: THREE.Group;
      baseVisual: THREE.Group;
      mutateMount: THREE.Group;
    } => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.145, 0.72, 0);

      const baseVisual = new THREE.Group();
      baseVisual.name = side < 0 ? 'base_left_leg_visual' : 'base_right_leg_visual';
      pivot.add(baseVisual);

      const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.098, 0.26, 4, 8), pantsMat);
      thigh.position.set(0, -0.21, 0);
      thigh.castShadow = true;
      thigh.receiveShadow = true;
      baseVisual.add(thigh);

      const kneePivot = new THREE.Group();
      kneePivot.name = side < 0 ? 'left_knee_pivot' : 'right_knee_pivot';
      kneePivot.position.set(0, -0.36, 0);
      baseVisual.add(kneePivot);

      const calf = new THREE.Mesh(new THREE.CapsuleGeometry(0.082, 0.22, 4, 8), bootMat);
      calf.position.set(0, -0.16, 0);
      calf.castShadow = true;
      calf.receiveShadow = true;
      kneePivot.add(calf);

      const bootFoot = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.13, 4, 8), bootMat);
      bootFoot.rotation.x = Math.PI / 2;
      bootFoot.position.set(0, -0.295, 0.055);
      bootFoot.castShadow = true;
      bootFoot.receiveShadow = true;
      kneePivot.add(bootFoot);

      const mutateMount = new THREE.Group();
      mutateMount.name = side < 0 ? 'leg_mutate_left' : 'leg_mutate_right';
      pivot.add(mutateMount);

      return { pivot, kneePivot, baseVisual, mutateMount };
    };

    const leftLegBuilt = createLeg(-1);
    const rightLegBuilt = createLeg(1);
    const leftLegPivot = leftLegBuilt.pivot;
    const rightLegPivot = rightLegBuilt.pivot;
    rollInner.add(leftLegPivot, rightLegPivot);

    // 5 Empty Mutation Sockets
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
    rollInner.add(socketTail);

    const socketBody = new THREE.Group();
    socketBody.name = 'socket_body';
    socketBody.position.set(0, 0.32, 0);
    torsoGroup.add(socketBody);

    return {
      root,
      bodyPivot,
      rollPivot,
      torsoGroup,
      headGroup,
      leftArmPivot,
      rightArmPivot,
      leftElbowPivot: leftArmBuilt.elbowPivot,
      rightElbowPivot: rightArmBuilt.elbowPivot,
      leftLegPivot,
      rightLegPivot,
      leftKneePivot: leftLegBuilt.kneePivot,
      rightKneePivot: rightLegBuilt.kneePivot,
      baseHeadVisual,
      baseTorsoVisual,
      baseLeftArmVisual: leftArmBuilt.baseVisual,
      baseRightArmVisual: rightArmBuilt.baseVisual,
      baseLeftLegVisual: leftLegBuilt.baseVisual,
      baseRightLegVisual: rightLegBuilt.baseVisual,
      armMutateLeft: leftArmBuilt.mutateMount,
      armMutateRight: rightArmBuilt.mutateMount,
      legMutateLeft: leftLegBuilt.mutateMount,
      legMutateRight: rightLegBuilt.mutateMount,
      torsoMaterial: tunicMat,
      defaultTorsoColor,
      contactShadow,
      sockets: {
        socket_head: socketHead,
        socket_back: socketBack,
        socket_arms: socketArms,
        socket_tail: socketTail,
        socket_body: socketBody,
      },
      materials: [
        skinMat,
        hairMat,
        tunicMat,
        vestAccentMat,
        beltMat,
        neckSkinMat,
        armSleeveMat,
        armSkinMat,
        pantsMat,
        bootMat,
      ],
    };
  }

  getHitFlashMaterial(): THREE.MeshStandardMaterial {
    return this.hitFlashMat;
  }

  getStunStateMaterial(): THREE.MeshStandardMaterial {
    return this.stunStateMat;
  }

  getTelegraphStateMaterial(): THREE.MeshStandardMaterial {
    return this.telegraphStateMat;
  }

  getBossAoeMaterial(themeColor: number): THREE.MeshStandardMaterial {
    const existing = this.bossAoeMatCache.get(themeColor);
    if (existing) return existing;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: false,
      emissive: themeColor,
      emissiveIntensity: 0.78,
      roughness: 0.55,
      metalness: 0.08,
    });
    this.bossAoeMatCache.set(themeColor, mat);
    return mat;
  }

  private getOrCreateSpeciesMaterial(animal: AnimalData): THREE.MeshStandardMaterial {
    const existing = this.animalMatCache.get(animal.id);
    if (existing) return existing;

    const profile = getAnimalSurfaceProfile(animal.id);
    const texFactory = TextureFactory.getInstance();
    const surfaceSet = texFactory.getSurfaceSet(profile.surface);

    const material = texFactory.applyCreatureRimLighting(
      texFactory.registerMaterial(
        new THREE.MeshStandardMaterial({
          vertexColors: true,
          flatShading: false,
          map: surfaceSet.map,
          bumpMap: surfaceSet.bumpMap,
          bumpScale: profile.bumpScale,
          roughnessMap: surfaceSet.roughnessMap,
          roughness: profile.roughness,
          metalness: profile.metalness,
        }),
        surfaceSet.bumpMap,
        profile.bumpScale,
      ),
    );
    this.animalMatCache.set(animal.id, material);
    return material;
  }

  private getOrCreateNightEyeMaterial(color: number): THREE.MeshBasicMaterial {
    const existing = this.nightEyeMatCache.get(color);
    if (existing) return existing;
    const mat = new THREE.MeshBasicMaterial({
      color,
      toneMapped: false,
      fog: false,
    });
    this.nightEyeMatCache.set(color, mat);
    return mat;
  }

  /**
   * Instantiates an organic smooth-shaded PBR animal rig sharing cached species geometries
   * and species PBR materials (zero per-animal material allocations), plus high-contrast red HP bar.
   */
  createAnimalRig(animal: AnimalData): AnimalRigParts {
    const geoSet = this.getOrCreateAnimalGeometrySet(animal);
    const material = this.getOrCreateSpeciesMaterial(animal);

    const root = new THREE.Group();
    root.name = `animal_${animal.id}`;

    // Grounded Contact Shadow plane under each creature (hidden automatically for high fliers/culled)
    const contactShadow = new THREE.Mesh(this.contactShadowGeo, this.contactShadowMat);
    const shadowRad = Math.max(0.95, animal.collisionRadius * 2.15);
    contactShadow.position.set(0, Math.max(0.03, 0.04 - animal.hoverHeight), 0);
    contactShadow.scale.set(shadowRad, 1, shadowRad * 1.15);
    contactShadow.visible = animal.hoverHeight < 0.8;
    contactShadow.renderOrder = 2;
    root.add(contactShadow);

    const bodyGroup = new THREE.Group();
    if (animal.bossScale && animal.bossScale !== 1) {
      bodyGroup.scale.setScalar(animal.bossScale);
    }
    root.add(bodyGroup);

    const meshes: THREE.Mesh[] = [];
    const bodyMesh = new THREE.Mesh(geoSet.body, material);
    bodyMesh.castShadow = true;
    bodyMesh.receiveShadow = true;
    bodyGroup.add(bodyMesh);
    meshes.push(bodyMesh);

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
        meshes.push(legMesh);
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
      meshes.push(leftMesh);

      const rightPivot = new THREE.Group();
      rightPivot.position.set(wx, wy, 0.05);
      const rightMesh = new THREE.Mesh(geoSet.rightWing, material);
      rightMesh.castShadow = true;
      rightMesh.receiveShadow = true;
      rightPivot.add(rightMesh);
      meshes.push(rightMesh);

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
      meshes.push(tailMesh);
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
      meshes.push(lcMesh);

      const rightClawPivot = new THREE.Group();
      rightClawPivot.position.set(cx, cy, cz);
      const rcMesh = new THREE.Mesh(geoSet.rightClaw, material);
      rcMesh.castShadow = true;
      rcMesh.receiveShadow = true;
      rightClawPivot.add(rcMesh);
      meshes.push(rcMesh);

      bodyGroup.add(leftClawPivot, rightClawPivot);
      claws = [leftClawPivot, rightClawPivot];
    }

    // Nighttime glowing spherical eyes overlay for predators & Bosses (shared material)
    let nightEyes: THREE.Mesh | undefined;
    if (geoSet.nightEyesGeo) {
      const eyeGlowMat = this.getOrCreateNightEyeMaterial(geoSet.nightEyesColor ?? 0xfacc15);
      nightEyes = new THREE.Mesh(geoSet.nightEyesGeo, eyeGlowMat);
      nightEyes.visible = false;
      bodyGroup.add(nightEyes);
    }

    // High-contrast 3-layer overhead HP bar (black frame -> golden trailing damage -> bright red fill)
    const hpBarGroup = new THREE.Group();
    const extraHeadroom =
      animal.id === 'eagle' || animal.id === 'ice_eagle' || animal.id === 'owl'
        ? 0.55
        : animal.tier === 3 || animal.id === 'gorilla' || animal.id === 'bear'
          ? 0.48
          : 0.36;
    const scaledBarHeight = (geoSet.hpBarHeight + extraHeadroom) * (animal.bossScale ?? 1);
    hpBarGroup.position.set(0, scaledBarHeight, 0);
    hpBarGroup.visible = false;

    const bgMesh = new THREE.Mesh(this.hpBgGeo, this.hpBgMat);
    bgMesh.renderOrder = 998;
    bgMesh.frustumCulled = false;

    const hpBarTrail = new THREE.Mesh(this.hpFillGeo, this.hpTrailMat);
    hpBarTrail.position.set(-0.64, 0, 0.004);
    hpBarTrail.renderOrder = 999;
    hpBarTrail.frustumCulled = false;

    const hpBarFill = new THREE.Mesh(this.hpFillGeo, this.hpFillMat);
    hpBarFill.position.set(-0.64, 0, 0.008);
    hpBarFill.renderOrder = 1000;
    hpBarFill.frustumCulled = false;

    hpBarGroup.add(bgMesh, hpBarTrail, hpBarFill);
    root.add(hpBarGroup);

    return {
      root,
      bodyGroup,
      baseMaterial: material,
      meshes,
      limbs,
      wings,
      tailPivot,
      claws,
      nightEyes,
      contactShadow,
      hpBarGroup,
      hpBarTrail,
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

  /** Creates smooth glowing spherical eyes for predators & Bosses at night. */
  private attachPredatorNightEyes(animal: AnimalData, set: AnimalGeometrySet): void {
    if (set.nightEyesGeo) return;
    const specs: Partial<
      Record<AnimalId, { pos: [number, number, number]; radius: number; color: number }>
    > = {
      wolf: { pos: [0.13, 0.94, 0.78], radius: 0.04, color: 0xfacc15 },
      eagle: { pos: [0.13, 0.56, 0.65], radius: 0.04, color: 0xfde047 },
      bear: { pos: [0.18, 1.24, 1.22], radius: 0.046, color: 0xff5533 },
      cobra: { pos: [0.12, 1.19, 0.5], radius: 0.042, color: 0xa3e635 },
      scorpion: { pos: [0.22, 0.55, 0.65], radius: 0.052, color: 0xff4d4d },
      boss_alpha_bear: { pos: [0.2, 1.29, 1.29], radius: 0.062, color: 0xff6b2b },
      boss_emperor_scorpion: { pos: [0.24, 0.58, 0.71], radius: 0.068, color: 0xe879f9 },
      snow_wolf: { pos: [0.13, 0.94, 0.78], radius: 0.042, color: 0x38bdf8 },
      ice_eagle: { pos: [0.13, 0.56, 0.65], radius: 0.042, color: 0x7dd3fc },
      polar_bear: { pos: [0.18, 1.24, 1.22], radius: 0.048, color: 0x38bdf8 },
      boss_frost_mammoth: { pos: [0.28, 1.46, 1.44], radius: 0.072, color: 0x38bdf8 },
    };

    const spec = specs[animal.id];
    if (!spec) return;

    const [ex, ey, ez] = spec.pos;
    set.nightEyesGeo = mergeColoredParts([
      { geometry: new THREE.SphereGeometry(spec.radius, 8, 8), color: 0xffffff, position: [-ex, ey, ez] },
      { geometry: new THREE.SphereGeometry(spec.radius, 8, 8), color: 0xffffff, position: [ex, ey, ez] },
    ]);
    set.nightEyesColor = spec.color;
  }

  private buildAnimalGeometrySet(animal: AnimalData): AnimalGeometrySet {
    const primary = animal.color;
    const accent = animal.accentColor;
    const dark = 0x1a1f26;

    switch (animal.id) {
      case 'rabbit': {
        const body = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.35, 8, 6), color: primary, position: [0, 0.34, 0], scale: [0.86, 0.8, 1.22] },
          { geometry: new THREE.SphereGeometry(0.26, 7, 6), color: accent, position: [0, 0.28, 0.05], scale: [0.76, 0.55, 1.1] },
          { geometry: new THREE.SphereGeometry(0.22, 8, 6), color: primary, position: [0, 0.56, 0.34], scale: [0.92, 0.9, 1.05] },
          { geometry: new THREE.SphereGeometry(0.045, 6, 5), color: 0xe6959c, position: [0, 0.54, 0.55] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: dark, position: [-0.14, 0.6, 0.45] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: dark, position: [0.14, 0.6, 0.45] },
          // Organic sculpted tall ears
          { geometry: new THREE.CapsuleGeometry(0.048, 0.34, 4, 6), color: primary, position: [-0.1, 0.92, 0.28], rotation: [-0.18, 0, 0.14], scale: [1.0, 1.0, 0.65] },
          { geometry: new THREE.CapsuleGeometry(0.048, 0.34, 4, 6), color: primary, position: [0.1, 0.92, 0.28], rotation: [-0.18, 0, -0.14], scale: [1.0, 1.0, 0.65] },
          { geometry: new THREE.CapsuleGeometry(0.028, 0.24, 3, 6), color: 0xe8b2b6, position: [-0.1, 0.91, 0.305], rotation: [-0.18, 0, 0.14], scale: [1.0, 1.0, 0.5] },
          { geometry: new THREE.CapsuleGeometry(0.028, 0.24, 3, 6), color: 0xe8b2b6, position: [0.1, 0.91, 0.305], rotation: [-0.18, 0, -0.14], scale: [1.0, 1.0, 0.5] },
          // Fluffy spherical cotton tail
          { geometry: new THREE.SphereGeometry(0.14, 7, 6), color: accent, position: [0, 0.36, -0.4] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.065, 0.14, 3, 6), color: accent, position: [0, -0.1, 0.02] },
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
          // Graceful tapered capsule torso & rounded chest/rump
          { geometry: new THREE.CapsuleGeometry(0.26, 0.72, 4, 8), color: primary, position: [0, 0.92, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.25, 7, 6), color: accent, position: [0, 0.74, 0], scale: [0.85, 0.52, 1.85] },
          // Curved slender neck
          { geometry: new THREE.CapsuleGeometry(0.11, 0.42, 4, 6), color: primary, position: [0, 1.28, 0.48], rotation: [0.34, 0, 0] },
          // Sculpted head & tapering muzzle
          { geometry: new THREE.SphereGeometry(0.16, 7, 6), color: primary, position: [0, 1.56, 0.64], scale: [0.9, 0.88, 1.15] },
          { geometry: new THREE.CapsuleGeometry(0.075, 0.18, 4, 6), color: primary, position: [0, 1.52, 0.8], rotation: [Math.PI / 2 + 0.12, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.05, 6, 5), color: dark, position: [0, 1.51, 0.93] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: dark, position: [-0.11, 1.58, 0.72] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: dark, position: [0.11, 1.58, 0.72] },
          // Leaf-shaped deer ears
          { geometry: new THREE.CapsuleGeometry(0.045, 0.14, 3, 6), color: primary, position: [-0.19, 1.66, 0.56], rotation: [0, 0, 1.15], scale: [1, 1, 0.5] },
          { geometry: new THREE.CapsuleGeometry(0.045, 0.14, 3, 6), color: primary, position: [0.19, 1.66, 0.56], rotation: [0, 0, -1.15], scale: [1, 1, 0.5] },
          // Smooth organically curved branching antlers
          { geometry: makeTube([[-0.08, 1.66, 0.58], [-0.22, 1.92, 0.54], [-0.34, 2.22, 0.62]], 0.032, 10, 7), color: antlerColor },
          { geometry: makeTube([[-0.2, 1.88, 0.56], [-0.36, 2.02, 0.72]], 0.022, 6, 6), color: antlerColor },
          { geometry: makeTube([[-0.26, 2.04, 0.56], [-0.2, 2.24, 0.48]], 0.02, 6, 6), color: antlerColor },
          { geometry: makeTube([[0.08, 1.66, 0.58], [0.22, 1.92, 0.54], [0.34, 2.22, 0.62]], 0.032, 10, 7), color: antlerColor },
          { geometry: makeTube([[0.2, 1.88, 0.56], [0.36, 2.02, 0.72]], 0.022, 6, 6), color: antlerColor },
          { geometry: makeTube([[0.26, 2.04, 0.56], [0.2, 2.24, 0.48]], 0.02, 6, 6), color: antlerColor },
          // Fluffy white tail
          { geometry: new THREE.CapsuleGeometry(0.06, 0.12, 3, 6), color: accent, position: [0, 1.02, -0.58], rotation: [-0.45, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.06, 0.62, 4, 6), color: primary, position: [0, -0.36, 0] },
          { geometry: new THREE.CylinderGeometry(0.055, 0.072, 0.12, 6), color: dark, position: [0, -0.71, 0.02] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.19, 0.76, 0.38],
            [0.19, 0.76, 0.38],
            [-0.19, 0.76, -0.38],
            [0.19, 0.76, -0.38],
          ],
          hpBarHeight: 2.5,
        };
      }

      case 'wolf': {
        const body = mergeColoredParts([
          // Sleek muscular lupine capsule torso
          { geometry: new THREE.CapsuleGeometry(0.24, 0.68, 4, 8), color: primary, position: [0, 0.68, 0], rotation: [Math.PI / 2, 0, 0] },
          // Thick shoulder ruff mane
          { geometry: new THREE.SphereGeometry(0.32, 8, 6), color: accent, position: [0, 0.75, 0.36], scale: [0.98, 0.96, 0.92] },
          // Sculpted predatory head & tapering snout
          { geometry: new THREE.SphereGeometry(0.2, 8, 6), color: primary, position: [0, 0.89, 0.62], scale: [0.95, 0.88, 1.06] },
          { geometry: new THREE.CapsuleGeometry(0.088, 0.22, 4, 6), color: accent, position: [0, 0.83, 0.84], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: dark, position: [0, 0.85, 1.01] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xf59e0b, position: [-0.13, 0.94, 0.76] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xf59e0b, position: [0.13, 0.94, 0.76] },
          // Pointed upright ears
          { geometry: new THREE.ConeGeometry(0.078, 0.25, 6), color: primary, position: [-0.13, 1.12, 0.56], rotation: [0, 0, 0.14] },
          { geometry: new THREE.ConeGeometry(0.078, 0.25, 6), color: primary, position: [0.13, 1.12, 0.56], rotation: [0, 0, -0.14] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.1, 0.44, 4, 6), color: primary, position: [0, -0.09, -0.32], rotation: [1.22, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.09, 0.26, 6), color: accent, position: [0, -0.2, -0.62], rotation: [-1.22, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.068, 0.4, 4, 6), color: primary, position: [0, -0.26, 0] },
          { geometry: new THREE.SphereGeometry(0.078, 6, 5), color: accent, position: [0, -0.49, 0.03], scale: [1.0, 0.72, 1.25] },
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
          // Rounded lower plastron
          { geometry: new THREE.CylinderGeometry(0.68, 0.72, 0.2, 8), color: 0x9e9577, position: [0, 0.32, 0], scale: [1.0, 1.0, 1.15] },
          // Organically sculpted domed rock shell
          { geometry: deformOrganic(new THREE.SphereGeometry(0.76, 8, 6), 0.05, 4.5, 2.2), color: accent, position: [0, 0.58, 0], scale: [1.04, 0.76, 1.18] },
          // Sculpted rock ridge bosses on shell
          { geometry: new THREE.ConeGeometry(0.22, 0.34, 6), color: 0x626960, position: [0, 1.12, 0.12] },
          { geometry: new THREE.ConeGeometry(0.18, 0.28, 6), color: 0x626960, position: [0, 1.06, -0.26], rotation: [-0.25, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.16, 0.24, 6), color: 0x626960, position: [-0.36, 0.94, 0.02], rotation: [0, 0, 0.45] },
          { geometry: new THREE.ConeGeometry(0.16, 0.24, 6), color: 0x626960, position: [0.36, 0.94, 0.02], rotation: [0, 0, -0.45] },
          // Smooth reptile neck & rounded beak-head
          { geometry: new THREE.CapsuleGeometry(0.12, 0.22, 4, 6), color: primary, position: [0, 0.44, 0.72], rotation: [Math.PI / 2 - 0.18, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.18, 7, 6), color: primary, position: [0, 0.49, 0.92], scale: [0.95, 0.85, 1.15] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xfacc15, position: [-0.13, 0.54, 0.99] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xfacc15, position: [0.13, 0.54, 0.99] },
          { geometry: new THREE.ConeGeometry(0.09, 0.28, 6), color: primary, position: [0, 0.32, -0.88], rotation: [-1.4, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.13, 0.18, 4, 6), color: primary, position: [0, -0.16, 0] },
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
        const tailParts = createFannedTailParts(accent, 0x3b2415, 0.32, -0.44);
        const body = mergeColoredParts([
          // Streamlined avian teardrop torso
          { geometry: new THREE.SphereGeometry(0.35, 8, 6), color: primary, position: [0, 0.36, 0], scale: [0.88, 0.78, 1.52] },
          // Sculpted white feathered head & neck ruff
          { geometry: new THREE.SphereGeometry(0.22, 8, 6), color: accent, position: [0, 0.52, 0.52], scale: [0.95, 0.95, 1.08] },
          // Curved golden raptor beak
          { geometry: makeTube([[0, 0.52, 0.7], [0, 0.5, 0.86], [0, 0.41, 0.92]], 0.055, 8, 7), color: 0xf5b82e },
          { geometry: new THREE.SphereGeometry(0.035, 6, 5), color: dark, position: [-0.13, 0.56, 0.62] },
          { geometry: new THREE.SphereGeometry(0.035, 6, 5), color: dark, position: [0.13, 0.56, 0.62] },
          ...tailParts,
          // Curved talons
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 6), color: 0xf5b82e, position: [-0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 6), color: 0xf5b82e, position: [0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
        ]);
        const leftWing = getSculptedAvianWildWingGeometry('eagle', -1).clone();
        const rightWing = getSculptedAvianWildWingGeometry('eagle', 1).clone();
        return {
          body,
          leftWing,
          rightWing,
          wingX: 0.24,
          wingY: 0.44,
          hpBarHeight: 1.45,
        };
      }

      case 'bear': {
        const body = mergeColoredParts([
          // Heavy rounded grizzly torso & powerful shoulders
          { geometry: new THREE.CapsuleGeometry(0.48, 0.72, 4, 8), color: primary, position: [0, 0.94, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.54, 8, 6), color: primary, position: [0, 1.14, 0.44], scale: [1.04, 0.86, 0.96] },
          // Organic bear skull & tapered tan muzzle
          { geometry: new THREE.SphereGeometry(0.36, 8, 6), color: primary, position: [0, 1.16, 0.95], scale: [1.0, 0.95, 1.05] },
          { geometry: new THREE.CapsuleGeometry(0.14, 0.18, 4, 6), color: accent, position: [0, 1.07, 1.24], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.07, 6, 5), color: dark, position: [0, 1.12, 1.38] },
          // Rounded bear ears & eyes
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: primary, position: [-0.26, 1.44, 0.88] },
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: primary, position: [0.26, 1.44, 0.88] },
          { geometry: new THREE.SphereGeometry(0.04, 6, 5), color: dark, position: [-0.18, 1.23, 1.19] },
          { geometry: new THREE.SphereGeometry(0.04, 6, 5), color: dark, position: [0.18, 1.23, 1.19] },
          { geometry: new THREE.SphereGeometry(0.14, 6, 5), color: primary, position: [0, 0.94, -0.78] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.16, 0.42, 4, 7), color: primary, position: [0, -0.34, 0] },
          { geometry: new THREE.SphereGeometry(0.17, 6, 5), color: 0x3a2518, position: [0, -0.6, 0.05], scale: [1.0, 0.56, 1.25] },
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
          { geometry: new THREE.CapsuleGeometry(0.34, 0.56, 4, 8), color: primary, position: [0, 0.62, 0], rotation: [Math.PI / 2, 0, 0] },
          // Shaggy dorsal crest ridge
          { geometry: new THREE.CapsuleGeometry(0.1, 0.72, 4, 6), color: bristleDark, position: [0, 0.94, 0.08], rotation: [Math.PI / 2 - 0.08, 0, 0] },
          // Broad head & rounded pig snout disc
          { geometry: new THREE.SphereGeometry(0.28, 8, 6), color: primary, position: [0, 0.68, 0.62], scale: [0.95, 0.9, 1.08] },
          { geometry: new THREE.CylinderGeometry(0.14, 0.18, 0.24, 8), color: 0x8f6650, position: [0, 0.62, 0.9], rotation: [Math.PI / 2, 0, 0] },
          // Curved organic tusks (TubeGeometry)
          { geometry: makeTube([[-0.15, 0.54, 0.84], [-0.24, 0.65, 0.95], [-0.21, 0.84, 0.96]], 0.036, 8, 6), color: accent },
          { geometry: makeTube([[0.15, 0.54, 0.84], [0.24, 0.65, 0.95], [0.21, 0.84, 0.96]], 0.036, 8, 6), color: accent },
          { geometry: new THREE.SphereGeometry(0.038, 6, 5), color: dark, position: [-0.2, 0.78, 0.78] },
          { geometry: new THREE.SphereGeometry(0.038, 6, 5), color: dark, position: [0.2, 0.78, 0.78] },
          { geometry: new THREE.CapsuleGeometry(0.055, 0.12, 3, 6), color: bristleDark, position: [-0.22, 0.95, 0.52], rotation: [0, 0, 0.35], scale: [1, 1, 0.5] },
          { geometry: new THREE.CapsuleGeometry(0.055, 0.12, 3, 6), color: bristleDark, position: [0.22, 0.95, 0.52], rotation: [0, 0, -0.35], scale: [1, 1, 0.5] },
          { geometry: makeTube([[0, 0.72, -0.52], [0.04, 0.78, -0.68], [-0.03, 0.86, -0.62]], 0.03, 6, 6), color: bristleDark },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.085, 0.28, 4, 6), color: bristleDark, position: [0, -0.2, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.25, 0.42, 0.36],
            [0.25, 0.42, 0.36],
            [-0.25, 0.42, -0.36],
            [0.25, 0.42, -0.36],
          ],
          hpBarHeight: 1.55,
        };
      }

      case 'cobra': {
        const bellyLight = 0xbef264;
        const scaleDark = 0x143322;
        const body = mergeColoredParts([
          // Smooth coiled serpent base & arched striking S-neck
          { geometry: new THREE.TorusGeometry(0.42, 0.145, 10, 20), color: primary, position: [0, 0.16, -0.08], rotation: [Math.PI / 2, 0, 0] },
          { geometry: makeTube([[0, 0.16, 0.15], [0, 0.52, 0.28], [0, 0.92, 0.22], [0, 1.15, 0.36]], 0.145, 14, 10), color: primary },
          { geometry: new THREE.CapsuleGeometry(0.09, 0.56, 4, 6), color: bellyLight, position: [0, 0.62, 0.31], rotation: [0.14, 0, 0], scale: [1.0, 1.0, 0.45] },
          // Organic curved Cobra hood
          { geometry: new THREE.SphereGeometry(0.34, 8, 6), color: primary, position: [0, 0.92, 0.22], rotation: [0.12, 0, 0], scale: [1.08, 0.92, 0.28] },
          { geometry: new THREE.SphereGeometry(0.24, 7, 6), color: accent, position: [0, 0.94, 0.25], rotation: [0.12, 0, 0], scale: [1.05, 0.82, 0.28] },
          { geometry: new THREE.SphereGeometry(0.12, 6, 5), color: scaleDark, position: [0, 0.94, 0.265], rotation: [0.12, 0, 0], scale: [1.0, 0.9, 0.32] },
          // Sculpted viper head & eyes
          { geometry: new THREE.SphereGeometry(0.16, 7, 6), color: scaleDark, position: [0, 1.16, 0.38], scale: [0.95, 0.68, 1.35] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xfacc15, position: [-0.12, 1.19, 0.48] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0xfacc15, position: [0.12, 1.19, 0.48] },
          { geometry: new THREE.CapsuleGeometry(0.014, 0.2, 3, 6), color: 0xef4444, position: [0, 1.12, 0.64], rotation: [Math.PI / 2, 0, 0] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0.12, 0], [0.06, 0.11, -0.58], [-0.08, 0.09, -1.18], [0.14, 0.07, -1.72]], 0.11, 14, 8), color: scaleDark },
          { geometry: new THREE.ConeGeometry(0.095, 0.48, 6), color: accent, position: [0.16, 0.07, -1.86], rotation: [-Math.PI / 2, 0.2, 0] },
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
          // Massive rounded armored stone-hide torso
          { geometry: new THREE.CapsuleGeometry(0.54, 0.88, 4, 8), color: primary, position: [0, 0.96, 0], rotation: [Math.PI / 2, 0, 0] },
          // Sculpted stone carapace plates over shoulders & hindquarters
          { geometry: deformOrganic(new THREE.SphereGeometry(0.62, 8, 6), 0.04, 4, 3.1), color: accent, position: [0, 1.06, 0.42], scale: [1.04, 0.88, 0.78] },
          { geometry: deformOrganic(new THREE.SphereGeometry(0.58, 8, 6), 0.04, 4, 4.7), color: stoneDark, position: [0, 1.02, -0.45], scale: [1.04, 0.84, 0.74] },
          // Heavy rounded head & curved twin stone horns
          { geometry: new THREE.CapsuleGeometry(0.3, 0.42, 4, 7), color: primary, position: [0, 0.94, 1.08], rotation: [Math.PI / 2 + 0.15, 0, 0] },
          { geometry: makeTube([[0, 1.08, 1.38], [0, 1.38, 1.54], [0, 1.72, 1.48]], 0.095, 10, 8), color: hornIvory },
          { geometry: new THREE.ConeGeometry(0.095, 0.36, 6), color: hornIvory, position: [0, 1.32, 1.16], rotation: [0.18, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.045, 6, 5), color: 0xf59e0b, position: [-0.28, 1.04, 1.24] },
          { geometry: new THREE.SphereGeometry(0.045, 6, 5), color: 0xf59e0b, position: [0.28, 1.04, 1.24] },
          { geometry: new THREE.CapsuleGeometry(0.065, 0.14, 3, 6), color: stoneDark, position: [-0.28, 1.32, 0.84], rotation: [0, 0, 0.25] },
          { geometry: new THREE.CapsuleGeometry(0.065, 0.14, 3, 6), color: stoneDark, position: [0.28, 1.32, 0.84], rotation: [0, 0, -0.25] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.2, 0.4, 4, 7), color: stoneDark, position: [0, -0.34, 0] },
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
          { geometry: new THREE.CapsuleGeometry(0.52, 0.8, 4, 8), color: primary, position: [0, 0.96, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.62, 8, 6), color: primary, position: [0, 1.22, 0.44], scale: [1.08, 0.88, 1.0] },
          // Jagged dorsal bone spurs
          { geometry: new THREE.ConeGeometry(0.13, 0.52, 6), color: boneWhite, position: [-0.42, 1.56, 0.42], rotation: [0.1, 0, 0.45] },
          { geometry: new THREE.ConeGeometry(0.13, 0.52, 6), color: boneWhite, position: [0.42, 1.56, 0.42], rotation: [0.1, 0, -0.45] },
          { geometry: new THREE.ConeGeometry(0.12, 0.48, 6), color: boneWhite, position: [0, 1.64, 0.22], rotation: [-0.2, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.11, 0.42, 6), color: boneWhite, position: [0, 1.52, -0.22], rotation: [-0.35, 0, 0] },
          // Fierce boss skull & glowing eyes
          { geometry: new THREE.SphereGeometry(0.42, 8, 6), color: primary, position: [0, 1.2, 1.0] },
          { geometry: new THREE.CapsuleGeometry(0.16, 0.2, 4, 6), color: 0x4f3559, position: [0, 1.1, 1.32], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.058, 6, 5), color: accent, position: [-0.2, 1.29, 1.26] },
          { geometry: new THREE.SphereGeometry(0.058, 6, 5), color: accent, position: [0.2, 1.29, 1.26] },
          { geometry: new THREE.SphereGeometry(0.13, 6, 5), color: primary, position: [-0.28, 1.52, 0.94] },
          { geometry: new THREE.SphereGeometry(0.13, 6, 5), color: primary, position: [0.28, 1.52, 0.94] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.18, 0.44, 4, 7), color: primary, position: [0, -0.36, 0] },
          { geometry: new THREE.SphereGeometry(0.19, 6, 5), color: 0x221528, position: [0, -0.64, 0.06], scale: [1.0, 0.56, 1.25] },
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
          { geometry: new THREE.SphereGeometry(0.46, 8, 6), color: primary, position: [0, 0.46, 0.34], scale: [1.05, 0.46, 0.85] },
          { geometry: new THREE.SphereGeometry(0.56, 8, 6), color: obsidian, position: [0, 0.52, -0.18], scale: [1.02, 0.46, 0.84] },
          { geometry: new THREE.TorusGeometry(0.44, 0.06, 6, 16), color: neonPurple, position: [0, 0.72, -0.18], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.42, 7, 6), color: primary, position: [0, 0.46, -0.7], scale: [0.98, 0.45, 0.82] },
          { geometry: new THREE.TorusGeometry(0.32, 0.05, 6, 14), color: neonPurple, position: [0, 0.62, -0.7], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.064, 6, 5), color: neonTip, position: [-0.24, 0.58, 0.68] },
          { geometry: new THREE.SphereGeometry(0.064, 6, 5), color: neonTip, position: [0.24, 0.58, 0.68] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0.08, 0], [0, 0.46, -0.36], [0, 1.02, -0.32], [0, 1.44, 0.06], [0, 1.56, 0.42]], 0.145, 16, 10), color: obsidian },
          { geometry: new THREE.SphereGeometry(0.22, 7, 6), color: neonPurple, position: [0, 1.56, 0.42], scale: [0.95, 0.95, 1.15] },
          { geometry: new THREE.ConeGeometry(0.095, 0.46, 6), color: neonTip, position: [0, 1.48, 0.74], rotation: [Math.PI / 2 + 0.35, 0, 0] },
        ]);
        const leftClaw = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.1, 0.46, 4, 6), color: obsidian, position: [-0.16, 0, 0.28], rotation: [Math.PI / 2, 0, -0.42] },
          { geometry: new THREE.SphereGeometry(0.2, 7, 6), color: neonPurple, position: [-0.26, 0.02, 0.72], scale: [0.92, 0.72, 1.25] },
          { geometry: new THREE.ConeGeometry(0.1, 0.38, 6), color: obsidian, position: [-0.38, 0.02, 1.04], rotation: [Math.PI / 2, 0, -0.25] },
          { geometry: new THREE.ConeGeometry(0.09, 0.34, 6), color: obsidian, position: [-0.12, 0.02, 1.02], rotation: [Math.PI / 2, 0, 0.28] },
        ]);
        const rightClaw = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.1, 0.46, 4, 6), color: obsidian, position: [0.16, 0, 0.28], rotation: [Math.PI / 2, 0, 0.42] },
          { geometry: new THREE.SphereGeometry(0.2, 7, 6), color: neonPurple, position: [0.26, 0.02, 0.72], scale: [0.92, 0.72, 1.25] },
          { geometry: new THREE.ConeGeometry(0.1, 0.38, 6), color: obsidian, position: [0.38, 0.02, 1.04], rotation: [Math.PI / 2, 0, 0.25] },
          { geometry: new THREE.ConeGeometry(0.09, 0.34, 6), color: obsidian, position: [0.12, 0.02, 1.02], rotation: [Math.PI / 2, 0, -0.28] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.06, 0.36, 3, 6), color: obsidian, position: [0, -0.2, 0], rotation: [0, 0, 0.2] },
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
          { geometry: new THREE.SphereGeometry(0.42, 8, 6), color: primary, position: [0, 0.44, 0.32], scale: [1.05, 0.45, 0.85] },
          { geometry: new THREE.SphereGeometry(0.5, 8, 6), color: carapaceDark, position: [0, 0.48, -0.18], scale: [1.02, 0.45, 0.84] },
          { geometry: new THREE.SphereGeometry(0.38, 7, 6), color: primary, position: [0, 0.44, -0.66], scale: [0.98, 0.45, 0.8] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: accent, position: [-0.22, 0.55, 0.62] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: accent, position: [0.22, 0.55, 0.62] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: accent, position: [-0.08, 0.57, 0.64] },
          { geometry: new THREE.SphereGeometry(0.032, 6, 5), color: accent, position: [0.08, 0.57, 0.64] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0.08, 0], [0, 0.44, -0.32], [0, 0.96, -0.28], [0, 1.34, 0.04], [0, 1.44, 0.36]], 0.125, 16, 10), color: primary },
          { geometry: new THREE.SphereGeometry(0.18, 7, 6), color: accent, position: [0, 1.44, 0.36], scale: [0.95, 0.95, 1.15] },
          { geometry: new THREE.ConeGeometry(0.075, 0.36, 6), color: venomGlow, position: [0, 1.38, 0.64], rotation: [Math.PI / 2 + 0.35, 0, 0] },
        ]);
        const leftClaw = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.088, 0.42, 4, 6), color: primary, position: [-0.14, 0, 0.24], rotation: [Math.PI / 2, 0, -0.42] },
          { geometry: new THREE.SphereGeometry(0.17, 7, 6), color: accent, position: [-0.22, 0.02, 0.64], scale: [0.92, 0.72, 1.25] },
          { geometry: new THREE.ConeGeometry(0.085, 0.32, 6), color: carapaceDark, position: [-0.32, 0.02, 0.92], rotation: [Math.PI / 2, 0, -0.25] },
          { geometry: new THREE.ConeGeometry(0.075, 0.28, 6), color: carapaceDark, position: [-0.1, 0.02, 0.9], rotation: [Math.PI / 2, 0, 0.28] },
        ]);
        const rightClaw = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.088, 0.42, 4, 6), color: primary, position: [0.14, 0, 0.24], rotation: [Math.PI / 2, 0, 0.42] },
          { geometry: new THREE.SphereGeometry(0.17, 7, 6), color: accent, position: [0.22, 0.02, 0.64], scale: [0.92, 0.72, 1.25] },
          { geometry: new THREE.ConeGeometry(0.085, 0.32, 6), color: carapaceDark, position: [0.32, 0.02, 0.92], rotation: [Math.PI / 2, 0, 0.25] },
          { geometry: new THREE.ConeGeometry(0.075, 0.28, 6), color: carapaceDark, position: [0.1, 0.02, 0.9], rotation: [Math.PI / 2, 0, -0.28] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.052, 0.34, 3, 6), color: carapaceDark, position: [0, -0.18, 0], rotation: [0, 0, 0.2] },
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
          { geometry: new THREE.SphereGeometry(0.4, 8, 6), color: primary, position: [0, 0.34, 0], scale: [1.14, 0.72, 1.32] },
          { geometry: new THREE.SphereGeometry(0.32, 7, 6), color: accent, position: [0, 0.26, 0.2], scale: [1.05, 0.6, 1.1] },
          { geometry: new THREE.SphereGeometry(0.24, 7, 6), color: belly, position: [0, 0.2, 0.4], scale: [1.1, 0.72, 0.85] },
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: eyeGold, position: [-0.2, 0.54, 0.28] },
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: eyeGold, position: [0.2, 0.54, 0.28] },
          { geometry: new THREE.SphereGeometry(0.05, 6, 5), color: darkEye, position: [-0.21, 0.56, 0.37] },
          { geometry: new THREE.SphereGeometry(0.05, 6, 5), color: darkEye, position: [0.21, 0.56, 0.37] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.085, 0.22, 3, 6), color: primary, position: [0, -0.14, -0.02], rotation: [0.25, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.12, 6, 5), color: accent, position: [0, -0.3, 0.08], scale: [1.1, 0.35, 1.35] },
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
          { geometry: new THREE.CapsuleGeometry(0.22, 0.62, 4, 8), color: primary, position: [0, 0.58, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.22, 7, 6), color: accent, position: [0, 0.5, 0.36], scale: [0.95, 0.72, 1.05] },
          { geometry: new THREE.SphereGeometry(0.19, 8, 6), color: primary, position: [0, 0.78, 0.58], scale: [0.98, 0.88, 1.08] },
          { geometry: new THREE.ConeGeometry(0.12, 0.36, 6), color: primary, position: [0, 0.72, 0.9], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: darkTip, position: [0, 0.72, 1.06] },
          { geometry: new THREE.ConeGeometry(0.085, 0.3, 6), color: primary, position: [-0.14, 1.04, 0.52], rotation: [0, 0, 0.18] },
          { geometry: new THREE.ConeGeometry(0.085, 0.3, 6), color: primary, position: [0.14, 1.04, 0.52], rotation: [0, 0, -0.18] },
          { geometry: new THREE.ConeGeometry(0.048, 0.12, 6), color: darkTip, position: [-0.16, 1.15, 0.52], rotation: [0, 0, 0.18] },
          { geometry: new THREE.ConeGeometry(0.048, 0.12, 6), color: darkTip, position: [0.16, 1.15, 0.52], rotation: [0, 0, -0.18] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: darkEye, position: [-0.15, 0.82, 0.74] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: darkEye, position: [0.15, 0.82, 0.74] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.21, 7, 6), color: primary, position: [0, 0.04, -0.34], scale: [0.95, 0.9, 1.85] },
          { geometry: new THREE.ConeGeometry(0.15, 0.42, 6), color: accent, position: [0, 0.04, -0.78], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.056, 0.34, 4, 6), color: darkTip, position: [0, -0.22, 0] },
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
        const tailParts = createFannedTailParts(darkFeather, accent, 0.24, -0.34);
        const body = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.44, 8, 6), color: primary, position: [0, 0.34, 0], scale: [1.0, 1.15, 1.05] },
          { geometry: new THREE.SphereGeometry(0.35, 7, 6), color: accent, position: [0, 0.3, 0.2], scale: [0.95, 1.0, 0.65] },
          { geometry: new THREE.SphereGeometry(0.33, 8, 6), color: primary, position: [0, 0.72, 0.16], scale: [1.12, 0.92, 0.96] },
          { geometry: new THREE.CylinderGeometry(0.27, 0.27, 0.08, 8), color: accent, position: [0, 0.72, 0.41], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.075, 0.24, 6), color: darkFeather, position: [-0.22, 0.98, 0.18], rotation: [0, 0, 0.35] },
          { geometry: new THREE.ConeGeometry(0.075, 0.24, 6), color: darkFeather, position: [0.22, 0.98, 0.18], rotation: [0, 0, -0.35] },
          { geometry: new THREE.SphereGeometry(0.068, 6, 5), color: eyeYellow, position: [-0.12, 0.75, 0.46] },
          { geometry: new THREE.SphereGeometry(0.068, 6, 5), color: eyeYellow, position: [0.12, 0.75, 0.46] },
          { geometry: new THREE.ConeGeometry(0.065, 0.18, 6), color: 0xf59e0b, position: [0, 0.66, 0.52], rotation: [Math.PI / 2 + 0.3, 0, 0] },
          ...tailParts,
        ]);
        const leftWing = getSculptedAvianWildWingGeometry('owl', -1).clone();
        const rightWing = getSculptedAvianWildWingGeometry('owl', 1).clone();
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.072, 6, 5), color: eyeYellow, position: [-0.12, 0.75, 0.48] },
          { geometry: new THREE.SphereGeometry(0.072, 6, 5), color: eyeYellow, position: [0.12, 0.75, 0.48] },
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
          // Long flattened organic reptile trunk
          { geometry: new THREE.CapsuleGeometry(0.36, 1.1, 4, 8), color: primary, position: [0, 0.36, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.18, 1.0, 0.58] },
          { geometry: new THREE.CapsuleGeometry(0.32, 1.0, 4, 7), color: accent, position: [0, 0.22, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.12, 1.0, 0.35] },
          // Sculpted bony scute osteoderms
          { geometry: new THREE.ConeGeometry(0.11, 0.2, 6), color: scuteDark, position: [-0.16, 0.58, 0.35] },
          { geometry: new THREE.ConeGeometry(0.11, 0.2, 6), color: scuteDark, position: [0.16, 0.58, 0.35] },
          { geometry: new THREE.ConeGeometry(0.12, 0.22, 6), color: scuteDark, position: [-0.18, 0.58, -0.15] },
          { geometry: new THREE.ConeGeometry(0.12, 0.22, 6), color: scuteDark, position: [0.18, 0.58, -0.15] },
          { geometry: new THREE.ConeGeometry(0.1, 0.18, 6), color: scuteDark, position: [0, 0.56, -0.58] },
          // Tapered organic crocodile head & toothed snout
          { geometry: new THREE.SphereGeometry(0.32, 7, 6), color: primary, position: [0, 0.42, 0.96], scale: [1.0, 0.52, 1.05] },
          { geometry: new THREE.CapsuleGeometry(0.18, 0.66, 4, 7), color: primary, position: [0, 0.37, 1.52], rotation: [Math.PI / 2, 0, 0], scale: [1.16, 1.0, 0.56] },
          { geometry: new THREE.CapsuleGeometry(0.15, 0.62, 4, 6), color: accent, position: [0, 0.25, 1.5], rotation: [Math.PI / 2, 0, 0], scale: [1.1, 1.0, 0.38] },
          { geometry: new THREE.ConeGeometry(0.036, 0.13, 6), color: teeth, position: [-0.19, 0.3, 1.45], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.036, 0.13, 6), color: teeth, position: [0.19, 0.3, 1.45], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.036, 0.13, 6), color: teeth, position: [-0.17, 0.3, 1.76], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.036, 0.13, 6), color: teeth, position: [0.17, 0.3, 1.76], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.075, 6, 5), color: scuteDark, position: [-0.21, 0.56, 1.05] },
          { geometry: new THREE.SphereGeometry(0.075, 6, 5), color: scuteDark, position: [0.21, 0.56, 1.05] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.24, 0.68, 4, 7), color: primary, position: [0, 0, -0.44], rotation: [Math.PI / 2, 0, 0], scale: [1.1, 1.0, 0.65] },
          { geometry: new THREE.ConeGeometry(0.2, 1.5, 6), color: scuteDark, position: [0, -0.02, -1.52], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.11, 0.2, 4, 6), color: scuteDark, position: [0, -0.14, 0], rotation: [0, 0, 0.32] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.052, 6, 5), color: eyeGold, position: [-0.21, 0.59, 1.11] },
          { geometry: new THREE.SphereGeometry(0.052, 6, 5), color: eyeGold, position: [0.21, 0.59, 1.11] },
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
          // Powerful lithe feline capsule torso (textured with procedural tiger stripe PBR!)
          { geometry: new THREE.CapsuleGeometry(0.33, 0.94, 4, 8), color: primary, position: [0, 0.78, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.CapsuleGeometry(0.27, 0.88, 4, 7), color: cream, position: [0, 0.54, 0], rotation: [Math.PI / 2, 0, 0], scale: [0.9, 1.0, 0.5] },
          // Curved dark tiger flank stripe rings hugging torso contour
          { geometry: new THREE.TorusGeometry(0.335, 0.036, 6, 16), color: stripe, position: [0, 0.79, 0.44] },
          { geometry: new THREE.TorusGeometry(0.338, 0.038, 6, 16), color: stripe, position: [0, 0.79, 0.12] },
          { geometry: new THREE.TorusGeometry(0.335, 0.036, 6, 16), color: stripe, position: [0, 0.79, -0.2] },
          { geometry: new THREE.TorusGeometry(0.32, 0.034, 6, 16), color: stripe, position: [0, 0.79, -0.5] },
          // Broad feline skull, cheek ruff & muzzle
          { geometry: new THREE.SphereGeometry(0.28, 8, 6), color: primary, position: [0, 0.98, 0.86], scale: [1.05, 0.92, 1.02] },
          { geometry: new THREE.SphereGeometry(0.24, 7, 6), color: cream, position: [0, 0.88, 0.92], scale: [1.32, 0.62, 0.8] },
          { geometry: new THREE.CapsuleGeometry(0.12, 0.16, 4, 6), color: cream, position: [0, 0.87, 1.16], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.06, 6, 5), color: 0x261d1c, position: [0, 0.92, 1.32] },
          { geometry: new THREE.SphereGeometry(0.085, 6, 5), color: primary, position: [-0.21, 1.22, 0.78], scale: [1.0, 1.1, 0.6] },
          { geometry: new THREE.SphereGeometry(0.085, 6, 5), color: primary, position: [0.21, 1.22, 0.78], scale: [1.0, 1.1, 0.6] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0, 0], [0, -0.06, -0.52], [0, -0.02, -1.08]], 0.075, 12, 8), color: primary },
          { geometry: new THREE.TorusGeometry(0.08, 0.024, 6, 10), color: stripe, position: [0, -0.05, -0.45] },
          { geometry: new THREE.TorusGeometry(0.075, 0.024, 6, 10), color: stripe, position: [0, -0.04, -0.82] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.105, 0.44, 4, 7), color: primary, position: [0, -0.31, 0] },
          { geometry: new THREE.SphereGeometry(0.12, 6, 5), color: cream, position: [0, -0.58, 0.04], scale: [1.0, 0.62, 1.25] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.045, 6, 5), color: 0xfacc15, position: [-0.17, 1.04, 1.12] },
          { geometry: new THREE.SphereGeometry(0.045, 6, 5), color: 0xfacc15, position: [0.17, 1.04, 1.12] },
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
          // Broad muscular silverback torso
          { geometry: new THREE.CapsuleGeometry(0.54, 0.48, 4, 8), color: primary, position: [0, 1.08, 0.08], rotation: [0.44, 0, 0] },
          // Broad silverback saddle mantle
          { geometry: new THREE.SphereGeometry(0.52, 8, 6), color: accent, position: [0, 1.18, -0.22], rotation: [0.42, 0, 0], scale: [1.05, 0.92, 0.64] },
          // Sculpted pectoral chest
          { geometry: new THREE.SphereGeometry(0.42, 7, 6), color: skinDark, position: [0, 0.98, 0.46], scale: [1.18, 0.72, 0.52] },
          // Gorilla skull with sagittal crest & heavy brow
          { geometry: new THREE.SphereGeometry(0.3, 8, 6), color: primary, position: [0, 1.56, 0.48], scale: [0.98, 0.96, 1.0] },
          { geometry: new THREE.SphereGeometry(0.22, 7, 6), color: primary, position: [0, 1.82, 0.4], scale: [0.85, 0.9, 1.0] },
          { geometry: new THREE.CapsuleGeometry(0.08, 0.34, 4, 6), color: skinDark, position: [0, 1.63, 0.71], rotation: [0, 0, Math.PI / 2] },
          { geometry: new THREE.SphereGeometry(0.18, 7, 6), color: skinDark, position: [0, 1.44, 0.73], scale: [1.05, 0.78, 0.85] },
          { geometry: new THREE.SphereGeometry(0.04, 6, 5), color: 0xf59e0b, position: [-0.14, 1.56, 0.79] },
          { geometry: new THREE.SphereGeometry(0.04, 6, 5), color: 0xf59e0b, position: [0.14, 1.56, 0.79] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.18, 0.68, 4, 7), color: primary, position: [0, -0.46, 0] },
          { geometry: new THREE.SphereGeometry(0.19, 6, 5), color: skinDark, position: [0, -0.88, 0.04], scale: [1.0, 0.75, 1.1] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.66, 1.04, 0.38],
            [0.66, 1.04, 0.38],
            [-0.36, 0.72, -0.36],
            [0.36, 0.72, -0.36],
          ],
          hpBarHeight: 2.35,
        };
      }

      case 'panther': {
        const eyeGlow = 0x34d399;
        const body = mergeColoredParts([
          // Sleek aerodynamic obsidian feline capsule body
          { geometry: new THREE.CapsuleGeometry(0.28, 0.96, 4, 8), color: primary, position: [0, 0.74, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.24, 8, 6), color: primary, position: [0, 0.94, 0.84], scale: [1.0, 0.88, 1.08] },
          { geometry: new THREE.CapsuleGeometry(0.1, 0.16, 4, 6), color: 0x26293d, position: [0, 0.85, 1.12], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.075, 0.18, 6), color: primary, position: [-0.17, 1.17, 0.76], rotation: [0, 0, 0.15] },
          { geometry: new THREE.ConeGeometry(0.075, 0.18, 6), color: primary, position: [0.17, 1.17, 0.76], rotation: [0, 0, -0.15] },
          { geometry: new THREE.CapsuleGeometry(0.09, 0.88, 4, 6), color: 0x2d2a4a, position: [0, 0.99, -0.04], rotation: [Math.PI / 2, 0, 0], scale: [1.2, 1.0, 0.45] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0, 0], [0, -0.08, -0.58], [0, 0.02, -1.2]], 0.062, 12, 8), color: primary },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.088, 0.44, 4, 6), color: primary, position: [0, -0.3, 0] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.044, 6, 5), color: eyeGlow, position: [-0.15, 0.98, 1.08] },
          { geometry: new THREE.SphereGeometry(0.044, 6, 5), color: eyeGlow, position: [0.15, 0.98, 1.08] },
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
          // Massive rounded river hippo barrel body
          { geometry: new THREE.SphereGeometry(0.92, 8, 6), color: primary, position: [0, 0.88, -0.05], scale: [1.04, 0.86, 1.48] },
          { geometry: new THREE.SphereGeometry(0.62, 8, 6), color: darkSkin, position: [0, 0.84, 0.68], scale: [1.05, 0.78, 0.95] },
          // Broad rounded hippo head & massive snout
          { geometry: new THREE.CapsuleGeometry(0.42, 0.48, 4, 8), color: primary, position: [0, 0.88, 1.28], rotation: [Math.PI / 2, 0, 0], scale: [1.14, 1.0, 0.84] },
          { geometry: new THREE.SphereGeometry(0.36, 7, 6), color: accent, position: [0, 0.64, 1.46], scale: [1.22, 0.44, 0.98] },
          // Curved ivory tusks
          { geometry: makeTube([[-0.28, 0.68, 1.62], [-0.34, 0.78, 1.72], [-0.32, 0.92, 1.74]], 0.048, 8, 6), color: tusk },
          { geometry: makeTube([[0.28, 0.68, 1.62], [0.34, 0.78, 1.72], [0.32, 0.92, 1.74]], 0.048, 8, 6), color: tusk },
          { geometry: new THREE.SphereGeometry(0.09, 6, 5), color: darkSkin, position: [-0.34, 1.28, 1.02] },
          { geometry: new THREE.SphereGeometry(0.09, 6, 5), color: darkSkin, position: [0.34, 1.28, 1.02] },
          { geometry: new THREE.SphereGeometry(0.05, 6, 5), color: darkEye, position: [-0.36, 1.06, 1.42] },
          { geometry: new THREE.SphereGeometry(0.05, 6, 5), color: darkEye, position: [0.36, 1.06, 1.42] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.21, 0.36, 4, 7), color: darkSkin, position: [0, -0.3, 0] },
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
          { geometry: new THREE.CapsuleGeometry(0.42, 1.15, 4, 8), color: primary, position: [0, 0.52, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.14, 1.0, 0.68] },
          { geometry: new THREE.CapsuleGeometry(0.28, 1.1, 4, 7), color: scaleDark, position: [0, 0.74, 0], rotation: [Math.PI / 2, 0, 0], scale: [1.05, 1.0, 0.38] },
          // Muscular neck & blunt monitor head
          { geometry: new THREE.CapsuleGeometry(0.26, 0.44, 4, 7), color: primary, position: [0, 0.62, 1.04], rotation: [Math.PI / 2 - 0.14, 0, 0] },
          { geometry: new THREE.CapsuleGeometry(0.21, 0.42, 4, 7), color: scaleDark, position: [0, 0.62, 1.56], rotation: [Math.PI / 2, 0, 0], scale: [1.08, 1.0, 0.78] },
          // Amber crest nodules & forked tongue
          { geometry: new THREE.ConeGeometry(0.095, 0.22, 6), color: accent, position: [0, 0.92, 0.45] },
          { geometry: new THREE.ConeGeometry(0.105, 0.24, 6), color: accent, position: [0, 0.92, 0] },
          { geometry: new THREE.ConeGeometry(0.095, 0.22, 6), color: accent, position: [0, 0.92, -0.45] },
          { geometry: new THREE.CapsuleGeometry(0.022, 0.3, 3, 6), color: tongueRed, position: [0, 0.52, 2.02], rotation: [Math.PI / 2, 0, 0] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.26, 0.68, 4, 7), color: primary, position: [0, -0.02, -0.48], rotation: [Math.PI / 2, 0, 0], scale: [1.06, 1.0, 0.75] },
          { geometry: new THREE.ConeGeometry(0.22, 1.38, 6), color: scaleDark, position: [0, -0.06, -1.56], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.13, 0.34, 4, 6), color: scaleDark, position: [0, -0.24, 0], rotation: [0, 0, 0.24] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.052, 6, 5), color: 0xf97316, position: [-0.21, 0.72, 1.66] },
          { geometry: new THREE.SphereGeometry(0.052, 6, 5), color: 0xf97316, position: [0.21, 0.72, 1.66] },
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
          { geometry: new THREE.CapsuleGeometry(0.36, 0.98, 4, 8), color: primary, position: [0, 0.84, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.CapsuleGeometry(0.3, 0.92, 4, 7), color: belly, position: [0, 0.58, 0], rotation: [Math.PI / 2, 0, 0], scale: [0.92, 1.0, 0.5] },
          // Grand organically sculpted multi-lobe royal lion mane
          { geometry: deformOrganic(new THREE.SphereGeometry(0.62, 8, 6), 0.06, 5.2, 1.5), color: accent, position: [0, 1.05, 0.72], scale: [1.12, 1.12, 0.88] },
          { geometry: deformOrganic(new THREE.SphereGeometry(0.56, 8, 6), 0.055, 4.8, 3.2), color: maneDark, position: [0, 1.02, 0.54], scale: [1.18, 1.08, 0.76] },
          // Noble lion face, muzzle & rounded ears
          { geometry: new THREE.SphereGeometry(0.28, 8, 6), color: primary, position: [0, 1.04, 1.04], scale: [1.0, 0.95, 1.05] },
          { geometry: new THREE.CapsuleGeometry(0.13, 0.16, 4, 6), color: belly, position: [0, 0.93, 1.3], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.065, 6, 5), color: 0x261d1c, position: [0, 0.98, 1.46] },
          { geometry: new THREE.SphereGeometry(0.095, 6, 5), color: primary, position: [-0.24, 1.34, 0.94], scale: [1.0, 1.05, 0.6] },
          { geometry: new THREE.SphereGeometry(0.095, 6, 5), color: primary, position: [0.24, 1.34, 0.94], scale: [1.0, 1.05, 0.6] },
        ]);
        const tail = mergeColoredParts([
          { geometry: makeTube([[0, 0, 0], [0, -0.08, -0.56], [0, -0.12, -1.12]], 0.068, 12, 8), color: primary },
          { geometry: new THREE.SphereGeometry(0.16, 7, 6), color: accent, position: [0, -0.14, -1.16], scale: [0.9, 0.9, 1.3] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.12, 0.46, 4, 7), color: primary, position: [0, -0.34, 0] },
          { geometry: new THREE.SphereGeometry(0.135, 6, 5), color: belly, position: [0, -0.64, 0.04], scale: [1.0, 0.62, 1.25] },
        ]);
        const nightEyesGeo = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: 0xfbbf24, position: [-0.17, 1.1, 1.28] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: 0xfbbf24, position: [0.17, 1.1, 1.28] },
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

      case 'arctic_fox': {
        const iceTip = 0x7dd3fc;
        const body = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.21, 0.58, 4, 8), color: primary, position: [0, 0.56, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.22, 7, 6), color: 0xffffff, position: [0, 0.52, 0.34], scale: [0.95, 0.78, 1.05] },
          { geometry: new THREE.SphereGeometry(0.18, 8, 6), color: primary, position: [0, 0.76, 0.56], scale: [0.98, 0.88, 1.08] },
          { geometry: new THREE.ConeGeometry(0.11, 0.32, 6), color: primary, position: [0, 0.7, 0.86], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.044, 6, 5), color: dark, position: [0, 0.7, 1.02] },
          { geometry: new THREE.ConeGeometry(0.08, 0.28, 6), color: primary, position: [-0.13, 1.02, 0.5], rotation: [0, 0, 0.16] },
          { geometry: new THREE.ConeGeometry(0.08, 0.28, 6), color: primary, position: [0.13, 1.02, 0.5], rotation: [0, 0, -0.16] },
          { geometry: new THREE.ConeGeometry(0.045, 0.11, 6), color: iceTip, position: [-0.15, 1.12, 0.5], rotation: [0, 0, 0.16] },
          { geometry: new THREE.ConeGeometry(0.045, 0.11, 6), color: iceTip, position: [0.15, 1.12, 0.5], rotation: [0, 0, -0.16] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0x0284c7, position: [-0.14, 0.8, 0.72] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0x0284c7, position: [0.14, 0.8, 0.72] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.22, 7, 6), color: primary, position: [0, 0.04, -0.34], scale: [0.98, 0.92, 1.9] },
          { geometry: new THREE.ConeGeometry(0.16, 0.44, 6), color: iceTip, position: [0, 0.04, -0.8], rotation: [-Math.PI / 2, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.054, 0.34, 4, 6), color: 0xcbd5e1, position: [0, -0.22, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.17, 0.45, 0.32],
            [0.17, 0.45, 0.32],
            [-0.17, 0.45, -0.32],
            [0.17, 0.45, -0.32],
          ],
          tail,
          tailPos: [0, 0.6, -0.46],
          hpBarHeight: 1.4,
        };
      }

      case 'snow_wolf': {
        const body = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.26, 0.74, 4, 8), color: primary, position: [0, 0.7, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.36, 8, 6), color: 0xffffff, position: [0, 0.78, 0.38], scale: [1.02, 0.98, 0.94] },
          { geometry: new THREE.SphereGeometry(0.21, 8, 6), color: primary, position: [0, 0.91, 0.64], scale: [0.96, 0.9, 1.08] },
          { geometry: new THREE.CapsuleGeometry(0.09, 0.23, 4, 6), color: 0xf8fafc, position: [0, 0.85, 0.86], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.048, 6, 5), color: dark, position: [0, 0.87, 1.03] },
          { geometry: new THREE.SphereGeometry(0.038, 6, 5), color: accent, position: [-0.13, 0.95, 0.78] },
          { geometry: new THREE.SphereGeometry(0.038, 6, 5), color: accent, position: [0.13, 0.95, 0.78] },
          { geometry: new THREE.ConeGeometry(0.082, 0.27, 6), color: primary, position: [-0.13, 1.15, 0.57], rotation: [0, 0, 0.14] },
          { geometry: new THREE.ConeGeometry(0.082, 0.27, 6), color: primary, position: [0.13, 1.15, 0.57], rotation: [0, 0, -0.14] },
          // Crystalline frost spines along shoulders
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 6), color: accent, position: [0, 1.12, 0.24], rotation: [-0.25, 0, 0] },
        ]);
        const tail = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.11, 0.46, 4, 6), color: primary, position: [0, -0.09, -0.32], rotation: [1.22, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.1, 0.28, 6), color: accent, position: [0, -0.2, -0.64], rotation: [-1.22, 0, 0] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.072, 0.42, 4, 6), color: primary, position: [0, -0.27, 0] },
          { geometry: new THREE.SphereGeometry(0.082, 6, 5), color: 0xe2e8f0, position: [0, -0.5, 0.03], scale: [1.0, 0.72, 1.25] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.2, 0.56, 0.38],
            [0.2, 0.56, 0.38],
            [-0.2, 0.56, -0.38],
            [0.2, 0.56, -0.38],
          ],
          tail,
          tailPos: [0, 0.8, -0.52],
          hpBarHeight: 1.7,
        };
      }

      case 'ice_eagle': {
        const tailParts = createFannedTailParts(0xf8fafc, accent, 0.32, -0.44);
        const body = mergeColoredParts([
          { geometry: new THREE.SphereGeometry(0.36, 8, 6), color: primary, position: [0, 0.36, 0], scale: [0.88, 0.78, 1.54] },
          { geometry: new THREE.SphereGeometry(0.23, 8, 6), color: 0xffffff, position: [0, 0.52, 0.52], scale: [0.95, 0.95, 1.08] },
          { geometry: makeTube([[0, 0.52, 0.7], [0, 0.5, 0.86], [0, 0.41, 0.92]], 0.055, 8, 7), color: 0x38bdf8 },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0x0ea5e9, position: [-0.13, 0.56, 0.62] },
          { geometry: new THREE.SphereGeometry(0.036, 6, 5), color: 0x0ea5e9, position: [0.13, 0.56, 0.62] },
          ...tailParts,
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 6), color: 0x38bdf8, position: [-0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.06, 0.22, 6), color: 0x38bdf8, position: [0.14, 0.06, 0.05], rotation: [Math.PI, 0, 0] },
        ]);
        const leftWing = getSculptedAvianWildWingGeometry('ice_eagle', -1).clone();
        const rightWing = getSculptedAvianWildWingGeometry('ice_eagle', 1).clone();
        return {
          body,
          leftWing,
          rightWing,
          wingX: 0.24,
          wingY: 0.44,
          hpBarHeight: 1.45,
        };
      }

      case 'polar_bear': {
        const body = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.52, 0.78, 4, 8), color: primary, position: [0, 0.96, 0], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.58, 8, 6), color: 0xffffff, position: [0, 1.18, 0.44], scale: [1.06, 0.88, 0.98] },
          { geometry: new THREE.SphereGeometry(0.38, 8, 6), color: primary, position: [0, 1.18, 0.98], scale: [1.0, 0.95, 1.08] },
          { geometry: new THREE.CapsuleGeometry(0.145, 0.2, 4, 6), color: 0xe2e8f0, position: [0, 1.08, 1.28], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.072, 6, 5), color: dark, position: [0, 1.13, 1.43] },
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: primary, position: [-0.26, 1.48, 0.9] },
          { geometry: new THREE.SphereGeometry(0.11, 6, 5), color: primary, position: [0.26, 1.48, 0.9] },
          { geometry: new THREE.SphereGeometry(0.042, 6, 5), color: 0x0284c7, position: [-0.18, 1.24, 1.22] },
          { geometry: new THREE.SphereGeometry(0.042, 6, 5), color: 0x0284c7, position: [0.18, 1.24, 1.22] },
          // Subtle frost shoulder crystal accent
          { geometry: new THREE.ConeGeometry(0.1, 0.32, 6), color: accent, position: [-0.36, 1.46, 0.38], rotation: [0.1, 0, 0.42] },
          { geometry: new THREE.ConeGeometry(0.1, 0.32, 6), color: accent, position: [0.36, 1.46, 0.38], rotation: [0.1, 0, -0.42] },
          { geometry: new THREE.SphereGeometry(0.14, 6, 5), color: primary, position: [0, 0.96, -0.82] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.17, 0.44, 4, 7), color: primary, position: [0, -0.35, 0] },
          { geometry: new THREE.SphereGeometry(0.18, 6, 5), color: accent, position: [0, -0.62, 0.05], scale: [1.0, 0.56, 1.28] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.38, 0.7, 0.52],
            [0.38, 0.7, 0.52],
            [-0.38, 0.7, -0.52],
            [0.38, 0.7, -0.52],
          ],
          hpBarHeight: 2.15,
        };
      }

      case 'boss_frost_mammoth': {
        const shaggyFur = primary;
        const frostTrim = 0xe2f2fc;
        const iceTusk = 0x7dd3fc;
        const body = mergeColoredParts([
          // Colossal domed woolly mammoth torso & towering humped shoulders
          { geometry: new THREE.CapsuleGeometry(0.68, 0.96, 4, 8), color: shaggyFur, position: [0, 1.12, -0.06], rotation: [Math.PI / 2, 0, 0] },
          { geometry: new THREE.SphereGeometry(0.76, 8, 6), color: shaggyFur, position: [0, 1.42, 0.48], scale: [1.06, 0.98, 0.96] },
          { geometry: new THREE.SphereGeometry(0.64, 8, 6), color: frostTrim, position: [0, 1.72, 0.44], scale: [1.02, 0.52, 0.98] },
          // Domed mammoth head + frost crown crest
          { geometry: new THREE.SphereGeometry(0.5, 8, 6), color: shaggyFur, position: [0, 1.48, 1.12], scale: [0.96, 1.12, 0.98] },
          { geometry: new THREE.SphereGeometry(0.36, 7, 6), color: frostTrim, position: [0, 1.88, 1.06], scale: [0.95, 0.68, 0.95] },
          // Flared furry ears
          { geometry: new THREE.SphereGeometry(0.32, 6, 5), color: shaggyFur, position: [-0.52, 1.5, 0.94], rotation: [0, 0.32, 0.15], scale: [0.35, 1.05, 0.82] },
          { geometry: new THREE.SphereGeometry(0.32, 6, 5), color: shaggyFur, position: [0.52, 1.5, 0.94], rotation: [0, -0.32, -0.15], scale: [0.35, 1.05, 0.82] },
          // Long curving woolly trunk
          { geometry: makeTube([[0, 1.3, 1.52], [0, 0.96, 1.82], [0, 0.52, 1.86], [0, 0.34, 1.66]], 0.14, 14, 10), color: shaggyFur },
          // Huge sweeping crystalline ice tusks (signature silhouette!)
          { geometry: makeTube([[-0.28, 1.24, 1.48], [-0.56, 0.98, 2.02], [-0.46, 1.32, 2.52], [-0.22, 1.82, 2.66]], 0.105, 16, 9), color: iceTusk },
          { geometry: makeTube([[0.28, 1.24, 1.48], [0.56, 0.98, 2.02], [0.46, 1.32, 2.52], [0.22, 1.82, 2.66]], 0.105, 16, 9), color: iceTusk },
          // Jagged glacier crystal ridge along back
          { geometry: new THREE.ConeGeometry(0.16, 0.62, 6), color: accent, position: [0, 2.1, 0.42], rotation: [-0.15, 0, 0] },
          { geometry: new THREE.ConeGeometry(0.14, 0.52, 6), color: iceTusk, position: [-0.32, 1.86, 0.12], rotation: [-0.2, 0, 0.35] },
          { geometry: new THREE.ConeGeometry(0.14, 0.52, 6), color: iceTusk, position: [0.32, 1.86, 0.12], rotation: [-0.2, 0, -0.35] },
          { geometry: new THREE.ConeGeometry(0.13, 0.46, 6), color: accent, position: [0, 1.82, -0.26], rotation: [-0.32, 0, 0] },
          // Glowing frost-blue eyes
          { geometry: new THREE.SphereGeometry(0.068, 6, 5), color: accent, position: [-0.28, 1.46, 1.44] },
          { geometry: new THREE.SphereGeometry(0.068, 6, 5), color: accent, position: [0.28, 1.46, 1.44] },
        ]);
        const limb = mergeColoredParts([
          { geometry: new THREE.CapsuleGeometry(0.24, 0.56, 4, 7), color: shaggyFur, position: [0, -0.44, 0] },
          { geometry: new THREE.CylinderGeometry(0.24, 0.28, 0.18, 6), color: 0x94a3b8, position: [0, -0.78, 0] },
        ]);
        return {
          body,
          limb,
          limbOffsets: [
            [-0.48, 0.86, 0.58],
            [0.48, 0.86, 0.58],
            [-0.48, 0.86, -0.62],
            [0.48, 0.86, -0.62],
          ],
          hpBarHeight: 2.55,
        };
      }
    }
  }

  private createSlashArcGeometry(): THREE.BufferGeometry {
    const segments = 14;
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

  /** Biome 1: Tapered bark trunk with flared roots (base at y = 0). */
  createMeadowTreeTrunkGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: new THREE.CylinderGeometry(0.2, 0.42, 2.7, 7), color: 0x7a5236, position: [0, 1.35, 0], uvScale: 1.5 },
      { geometry: new THREE.CylinderGeometry(0.11, 0.19, 1.1, 6), color: 0x714b31, position: [0.35, 2.55, 0.12], rotation: [0.12, 0, -0.45], uvScale: 1.2 },
      { geometry: new THREE.CylinderGeometry(0.1, 0.17, 1.0, 6), color: 0x6c462e, position: [-0.32, 2.48, -0.14], rotation: [-0.15, 0, 0.42], uvScale: 1.2 },
    ]);
  }

  /** Biome 1: Lush organically deformed smooth foliage cluster canopy (mobile-tuned smooth SphereGeometry). */
  createMeadowTreeCanopyGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.SphereGeometry(1.48, 8, 6), 0.14, 2.4, 1.1), color: 0x4ca83d, position: [0, 3.25, 0], scale: [1.15, 0.94, 1.08], uvScale: 1.4 },
      { geometry: deformOrganic(new THREE.SphereGeometry(1.06, 7, 5), 0.11, 2.8, 2.7), color: 0x67bf45, position: [0.68, 3.85, 0.34], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.98, 7, 5), 0.1, 2.6, 4.3), color: 0x3e9137, position: [-0.64, 3.6, -0.36], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.84, 7, 5), 0.09, 3.0, 5.9), color: 0x57b542, position: [0.08, 4.18, -0.22], uvScale: 1.1 },
    ]);
  }

  /** Biome 2: Tall tapered pine trunk (base at y = 0). */
  createPineTreeTrunkGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: new THREE.CylinderGeometry(0.16, 0.38, 3.4, 7), color: 0x5c3e2b, position: [0, 1.7, 0], uvScale: 1.8 },
    ]);
  }

  /** Biome 2: Organic layered drooping pine bough clusters (smooth shaded, mobile-optimized). */
  createPineTreeCanopyGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.ConeGeometry(1.82, 2.35, 7, 2), 0.16, 3.2, 1.4), color: 0x245231, position: [0, 2.8, 0], uvScale: 1.6 },
      { geometry: deformOrganic(new THREE.ConeGeometry(1.44, 2.2, 7, 2), 0.13, 3.4, 2.9), color: 0x2d663c, position: [0, 4.15, 0], rotation: [0, 0.5, 0], uvScale: 1.4 },
      { geometry: deformOrganic(new THREE.ConeGeometry(0.96, 1.85, 7, 1), 0.1, 3.8, 4.4), color: 0x387a48, position: [0, 5.4, 0], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.74, 7, 5), 0.08, 3.5, 5.8), color: 0x2b5f38, position: [0.62, 2.55, 0.35], scale: [1.1, 0.65, 1.1] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.7, 7, 5), 0.08, 3.5, 7.1), color: 0x224c2e, position: [-0.58, 2.6, -0.32], scale: [1.1, 0.65, 1.1] },
    ]);
  }

  /** Biome 4 (Snow Sector): Frosted snow-laden pine boughs. */
  createSnowPineCanopyGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.ConeGeometry(1.86, 2.35, 7, 2), 0.15, 3.2, 1.7), color: 0x2a5458, position: [0, 2.8, 0], uvScale: 1.6 },
      { geometry: deformOrganic(new THREE.ConeGeometry(1.56, 1.05, 7, 1), 0.1, 3.6, 2.2), color: 0xe6f3fc, position: [0, 3.35, 0], uvScale: 1.4 },
      { geometry: deformOrganic(new THREE.ConeGeometry(1.46, 2.2, 7, 2), 0.12, 3.4, 3.1), color: 0x34696d, position: [0, 4.18, 0], rotation: [0, 0.5, 0], uvScale: 1.4 },
      { geometry: deformOrganic(new THREE.ConeGeometry(1.18, 0.95, 7, 1), 0.09, 3.8, 3.9), color: 0xf1f8fe, position: [0, 4.65, 0], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.ConeGeometry(0.92, 1.75, 7, 1), 0.08, 4.0, 4.8), color: 0xeaf6ff, position: [0, 5.45, 0], uvScale: 1.2 },
    ]);
  }

  /** Biome 4 (Snow Sector): Sculpted translucent-look crystalline glacier ice spire cluster. */
  createGlacierIceGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.ConeGeometry(1.15, 3.1, 6, 2), 0.12, 2.6, 1.4), color: 0x7dd3fc, position: [0, 1.45, 0], rotation: [0.08, 0.3, -0.06], uvScale: 1.4 },
      { geometry: deformOrganic(new THREE.ConeGeometry(0.78, 2.05, 6, 2), 0.1, 3.0, 3.2), color: 0xbae6fd, position: [0.76, 0.95, 0.24], rotation: [-0.12, 1.1, -0.22], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.84, 7, 5), 0.1, 2.8, 5.1), color: 0x38bdf8, position: [-0.52, 0.45, -0.26], scale: [1.18, 0.68, 1.05] },
    ]);
  }

  /** Biome 3: Dry twisted organic desert/crater deadwood tree (base at y = 0). */
  createDryTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: makeTube([[0, 0, 0], [0.06, 1.1, 0.04], [-0.05, 2.25, -0.02]], 0.24, 6, 6), color: 0x6b4b38, uvScale: 1.6 },
      { geometry: makeTube([[0.02, 1.85, 0.02], [0.46, 2.48, 0.14], [0.82, 2.95, 0.22]], 0.11, 5, 5), color: 0x7b5640, uvScale: 1.2 },
      { geometry: makeTube([[-0.03, 1.75, -0.02], [-0.44, 2.28, -0.18], [-0.76, 2.75, -0.3]], 0.1, 5, 5), color: 0x624331, uvScale: 1.2 },
      { geometry: makeTube([[0, 2.15, -0.02], [0.14, 2.75, -0.26], [0.18, 3.25, -0.42]], 0.075, 5, 5), color: 0x7b5640, uvScale: 1.1 },
    ]);
  }

  /** Organically weathered smooth-shaded boulder cluster (indexed SphereGeometry). */
  createRockGeometry(primaryColor: number, accentColor: number): THREE.BufferGeometry {
    return mergeColoredParts([
      {
        geometry: deformOrganic(new THREE.SphereGeometry(1.0, 7, 5), 0.14, 2.6, 1.3),
        color: primaryColor,
        position: [0, 0.56, 0],
        scale: [1.18, 0.78, 1.02],
        rotation: [0.2, 0.4, 0.1],
        uvScale: 1.3,
      },
      {
        geometry: deformOrganic(new THREE.SphereGeometry(0.62, 6, 5), 0.1, 3.0, 3.7),
        color: accentColor,
        position: [0.58, 0.35, 0.3],
        scale: [1.0, 0.7, 0.92],
        rotation: [0.5, 1.1, 0.2],
        uvScale: 1.1,
      },
    ]);
  }

  /** Biome 3 weathered volcanic canyon monolith (base at y = 0). */
  createCraterSpireGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.ConeGeometry(1.12, 2.85, 7, 2), 0.14, 2.8, 2.1), color: 0x994a30, position: [0, 1.4, 0], rotation: [0.06, 0.2, -0.05], uvScale: 1.5 },
      { geometry: deformOrganic(new THREE.ConeGeometry(0.72, 1.72, 6, 2), 0.1, 3.1, 4.3), color: 0xb55d3b, position: [0.68, 0.85, 0.25], rotation: [-0.08, 1.2, -0.18], uvScale: 1.2 },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.68, 7, 5), 0.1, 2.8, 6.2), color: 0x743928, position: [-0.52, 0.42, -0.3], scale: [1.1, 0.75, 0.95] },
    ]);
  }

  /** Lush organic smooth-shaded shrub cluster (indexed SphereGeometry). */
  createBushGeometry(mainColor: number, highlightColor: number): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.SphereGeometry(0.68, 7, 5), 0.08, 3.4, 1.8), color: mainColor, position: [0, 0.44, 0], scale: [1.15, 0.82, 1.1] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.46, 6, 5), 0.06, 3.6, 3.2), color: highlightColor, position: [0.42, 0.34, 0.24], scale: [1.0, 0.85, 1.0] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.4, 6, 5), 0.05, 3.8, 5.4), color: mainColor, position: [-0.36, 0.3, -0.22] },
    ]);
  }

  /** Fallen mossy tree log lying along local Z (~5.6 units long) with tapered bark trunk & smooth moss pads. */
  createFallenTreeGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: new THREE.CylinderGeometry(0.32, 0.48, 5.5, 8), color: 0x62432f, position: [0, 0.36, 0], rotation: [Math.PI / 2, 0, 0], uvScale: 2.0 },
      { geometry: new THREE.CylinderGeometry(0.38, 0.38, 0.08, 8), color: 0xc29b6e, position: [0, 0.36, -2.74], rotation: [Math.PI / 2, 0, 0] },
      { geometry: new THREE.CylinderGeometry(0.24, 0.24, 0.08, 8), color: 0xb88f60, position: [0, 0.36, 2.74], rotation: [Math.PI / 2, 0, 0] },
      { geometry: new THREE.CylinderGeometry(0.08, 0.17, 1.35, 6), color: 0x543827, position: [0.46, 0.68, 0.85], rotation: [0.35, 0.2, -0.78] },
      { geometry: new THREE.CylinderGeometry(0.07, 0.14, 1.15, 6), color: 0x6a4934, position: [-0.42, 0.62, -0.75], rotation: [-0.25, -0.3, 0.72] },
      { geometry: new THREE.CylinderGeometry(0.06, 0.12, 0.9, 6), color: 0x5a3c29, position: [0.22, 0.74, 1.95], rotation: [0.55, 0.15, -0.42] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.34, 7, 5), 0.04, 4, 1.2), color: 0x4b8f42, position: [0.05, 0.72, -0.95], scale: [1.1, 0.42, 1.8] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.28, 7, 5), 0.035, 4, 2.8), color: 0x5ca64c, position: [-0.08, 0.68, 0.62], scale: [0.95, 0.38, 1.5] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.24, 6, 5), 0.03, 4, 4.1), color: 0x3e7a3b, position: [0.06, 0.64, 1.65], scale: [0.9, 0.35, 1.1] },
    ]);
  }

  /** Weathered organic tree stump with curved root buttresses. */
  createTreeStumpGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: new THREE.CylinderGeometry(0.46, 0.68, 0.85, 8), color: 0x5c3e2b, position: [0, 0.4, 0], uvScale: 1.5 },
      { geometry: new THREE.CylinderGeometry(0.4, 0.4, 0.08, 8), color: 0xc9a374, position: [0, 0.82, 0] },
      { geometry: new THREE.CapsuleGeometry(0.14, 0.36, 3, 6), color: 0x4d3322, position: [0.44, 0.18, 0.22], rotation: [0, 0.6, -0.55] },
      { geometry: new THREE.CapsuleGeometry(0.14, 0.36, 3, 6), color: 0x4d3322, position: [-0.42, 0.18, -0.18], rotation: [0, -0.5, 0.55] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.24, 6, 5), 0.03, 4, 2.1), color: 0x4b8f42, position: [-0.28, 0.58, 0.28], scale: [1.1, 0.5, 1.0] },
    ]);
  }

  /** Ancient weathered crumbling stone wall segment (~4.6 wide x 2.8 tall) with organic erosion. */
  createRuinWallSegmentGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4a3d3c : 0x878b8c;
    const stoneDark = scorched ? 0x332929 : 0x676b6d;
    const stoneLight = scorched ? 0x624d47 : 0x9ea2a0;
    const accent = scorched ? 0x261d1e : 0x4a8244;

    const weatheredBlock = (w: number, h: number, d: number, seed: number): THREE.BufferGeometry =>
      deformOrganic(new THREE.BoxGeometry(w, h, d, 2, 2, 1), 0.055, 2.6, seed);

    return mergeColoredParts([
      { geometry: weatheredBlock(4.65, 0.55, 0.96, 1.1), color: stoneDark, position: [0, 0.25, 0], uvScale: 1.6 },
      { geometry: weatheredBlock(1.75, 2.35, 0.8, 2.2), color: stoneMain, position: [-1.32, 1.45, 0], uvScale: 1.5 },
      { geometry: weatheredBlock(1.45, 1.55, 0.78, 3.3), color: stoneLight, position: [0.18, 1.05, 0.02], uvScale: 1.4 },
      { geometry: weatheredBlock(1.35, 1.95, 0.8, 4.4), color: stoneMain, position: [1.48, 1.25, -0.02], uvScale: 1.4 },
      { geometry: weatheredBlock(0.82, 0.44, 0.72, 5.5), color: stoneLight, position: [-1.55, 2.74, 0.02], rotation: [0.04, 0.08, -0.06] },
      { geometry: weatheredBlock(0.68, 0.38, 0.7, 6.6), color: stoneDark, position: [1.36, 2.32, 0], rotation: [-0.04, -0.1, 0.08] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.42, 7, 5), 0.05, 3.5, 7.7), color: accent, position: [-1.05, 2.52, 0], scale: [1.45, 0.38, 1.1] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.32, 6, 5), 0.04, 3.8, 8.8), color: accent, position: [0.55, 1.28, 0.36], scale: [0.75, 1.65, 0.38] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.44, 6, 5), 0.06, 3.0, 9.9), color: stoneDark, position: [0.15, 0.24, 0.72], scale: [1.2, 0.68, 0.95] },
    ]);
  }

  /** Ancient weathered fluted stone pillar (~3.3 tall). */
  createRuinPillarGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4c3e3c : 0x8d9292;
    const stoneDark = scorched ? 0x322828 : 0x6a6e70;
    const accent = scorched ? 0x261d1e : 0x4f8a48;

    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.BoxGeometry(1.32, 0.48, 1.32, 1, 1, 1), 0.045, 2.5, 1.5), color: stoneDark, position: [0, 0.24, 0] },
      { geometry: deformOrganic(new THREE.CylinderGeometry(0.46, 0.52, 2.45, 8, 2), 0.035, 3.2, 2.7), color: stoneMain, position: [0, 1.65, 0], uvScale: 1.6 },
      { geometry: deformOrganic(new THREE.CylinderGeometry(0.38, 0.46, 0.62, 8, 1), 0.04, 3.5, 3.9), color: stoneDark, position: [0.04, 3.02, -0.02], rotation: [0.14, 0.3, -0.18] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.3, 6, 5), 0.04, 4.0, 4.8), color: accent, position: [-0.36, 0.56, 0.36], scale: [1.1, 0.55, 1.0] },
    ]);
  }

  /** Wide partial weathered stone archway (open clearance ~4.2 wide x 3.7 tall). */
  createRuinArchGeometry(scorched: boolean): THREE.BufferGeometry {
    const stoneMain = scorched ? 0x4c3d3b : 0x8c9091;
    const stoneDark = scorched ? 0x312727 : 0x65696b;
    const stoneLight = scorched ? 0x634d47 : 0xa3a7a5;
    const accent = scorched ? 0x241c1d : 0x4b8644;

    const wb = (w: number, h: number, d: number, s: number): THREE.BufferGeometry =>
      deformOrganic(new THREE.BoxGeometry(w, h, d, 2, 2, 1), 0.05, 2.5, s);

    return mergeColoredParts([
      { geometry: wb(1.35, 0.55, 1.35, 1.1), color: stoneDark, position: [-2.55, 0.25, 0] },
      { geometry: wb(0.98, 3.6, 0.98, 2.2), color: stoneMain, position: [-2.55, 2.25, 0], uvScale: 1.6 },
      { geometry: wb(1.35, 0.55, 1.35, 3.3), color: stoneDark, position: [2.55, 0.25, 0] },
      { geometry: wb(0.98, 3.3, 0.98, 4.4), color: stoneMain, position: [2.55, 2.1, 0], uvScale: 1.6 },
      { geometry: wb(4.15, 0.72, 1.12, 5.5), color: stoneLight, position: [-1.05, 4.18, 0], rotation: [0, 0, -0.04], uvScale: 1.8 },
      { geometry: wb(1.55, 0.66, 1.08, 6.6), color: stoneLight, position: [2.25, 3.88, 0], rotation: [0, 0, 0.08] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.54, 7, 5), 0.05, 3.5, 7.7), color: accent, position: [-2.05, 4.56, 0], scale: [1.55, 0.34, 1.08] },
    ]);
  }

  /** Scattered organically eroded ruin rubble stones on the ground. */
  createRuinRubbleGeometry(scorched: boolean): THREE.BufferGeometry {
    const c1 = scorched ? 0x453837 : 0x808586;
    const c2 = scorched ? 0x332828 : 0x676c6e;
    const c3 = scorched ? 0x5c4842 : 0x9aa09e;

    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.SphereGeometry(0.44, 6, 5), 0.07, 3.2, 1.2), color: c1, position: [0, 0.2, 0], scale: [1.22, 0.65, 0.96] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.34, 6, 5), 0.05, 3.5, 2.6), color: c2, position: [0.64, 0.16, 0.34], scale: [1.15, 0.62, 0.92] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.3, 6, 4), 0.045, 3.8, 4.1), color: c3, position: [-0.52, 0.18, 0.32], scale: [1.1, 0.65, 0.9] },
    ]);
  }

  /** Smooth water-worn river cobbles & wet bank stones. */
  createRiverStoneGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: deformOrganic(new THREE.SphereGeometry(0.68, 7, 5), 0.055, 2.8, 1.5), color: 0x8e9391, position: [0, 0.26, 0], scale: [1.28, 0.56, 1.05] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.42, 6, 5), 0.04, 3.2, 3.1), color: 0xa4a69d, position: [0.56, 0.18, 0.28], scale: [1.15, 0.52, 0.92] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.32, 6, 4), 0.035, 3.5, 4.9), color: 0x767c7c, position: [-0.46, 0.14, -0.22], scale: [1.05, 0.5, 1.1] },
    ]);
  }

  /** Lakeside & riverbank reed / alang-alang grass cluster with organic curved blades & cattail. */
  createReedsGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: makeTube([[0, 0, 0], [0.05, 0.72, 0.04], [0.16, 1.42, 0.08]], 0.035, 4, 4), color: 0x4f9442 },
      { geometry: makeTube([[0.18, 0, 0.1], [0.28, 0.6, 0.18], [0.42, 1.18, 0.24]], 0.03, 4, 4), color: 0x62ab4b },
      { geometry: makeTube([[-0.18, 0, -0.08], [-0.28, 0.66, -0.16], [-0.4, 1.28, -0.22]], 0.03, 4, 4), color: 0x3e7d39 },
      { geometry: makeTube([[0.08, 0, -0.18], [0.12, 0.52, -0.28], [0.18, 1.02, -0.4]], 0.028, 4, 4), color: 0x74b854 },
      { geometry: new THREE.CylinderGeometry(0.024, 0.03, 1.55, 5), color: 0x4c853d, position: [-0.08, 0.78, 0.18], rotation: [0.06, 0, -0.1] },
      { geometry: new THREE.CapsuleGeometry(0.058, 0.18, 3, 6), color: 0x6b4428, position: [-0.13, 1.4, 0.22], rotation: [0.06, 0, -0.1] },
    ]);
  }

  /** Zone 3 glossy volcanic crater crystal formation. */
  createCraterCrystalGeometry(): THREE.BufferGeometry {
    return mergeColoredParts([
      { geometry: new THREE.ConeGeometry(0.42, 2.15, 5), color: 0xc026d3, position: [0, 1.0, 0], rotation: [0.12, 0.2, -0.16] },
      { geometry: new THREE.ConeGeometry(0.32, 1.55, 5), color: 0xe879f9, position: [0.44, 0.72, 0.22], rotation: [-0.18, 0.8, -0.38] },
      { geometry: new THREE.ConeGeometry(0.28, 1.3, 5), color: 0x9333ea, position: [-0.36, 0.6, -0.18], rotation: [0.22, -0.5, 0.34] },
      { geometry: deformOrganic(new THREE.SphereGeometry(0.55, 6, 5), 0.06, 3.0, 2.2), color: 0x423035, position: [0, 0.24, 0], scale: [1.3, 0.55, 1.2] },
    ]);
  }

  /** Zone 3 sun-bleached giant prehistoric curved fossil ribs emerging from desert sand. */
  createFossilBoneGeometry(): THREE.BufferGeometry {
    const bone = 0xe5dcc8;
    const boneShade = 0xc9be9f;
    return mergeColoredParts([
      { geometry: new THREE.CapsuleGeometry(0.18, 2.8, 3, 6), color: boneShade, position: [0, 0.2, 0], rotation: [Math.PI / 2, 0, 0] },
      { geometry: makeTube([[-0.18, 0.18, -0.95], [-0.58, 0.72, -0.95], [-0.42, 1.38, -0.92]], 0.08, 6, 5), color: bone },
      { geometry: makeTube([[0.18, 0.18, -0.95], [0.55, 0.68, -0.95], [0.38, 1.32, -0.92]], 0.08, 6, 5), color: bone },
      { geometry: makeTube([[-0.2, 0.2, 0], [-0.68, 0.88, 0], [-0.48, 1.66, 0.02]], 0.09, 6, 5), color: bone },
      { geometry: makeTube([[0.2, 0.2, 0], [0.64, 0.84, 0], [0.44, 1.56, 0.02]], 0.09, 6, 5), color: bone },
      { geometry: makeTube([[-0.16, 0.18, 0.95], [-0.52, 0.62, 0.95], [-0.36, 1.18, 0.92]], 0.072, 5, 5), color: boneShade },
      { geometry: makeTube([[0.16, 0.18, 0.95], [0.48, 0.58, 0.95], [0.32, 1.1, 0.92]], 0.072, 5, 5), color: boneShade },
    ]);
  }

  dispose(): void {
    const texFactory = TextureFactory.getInstance();
    for (const mat of [
      this.woodPropMaterial,
      this.foliagePropMaterial,
      this.stonePropMaterial,
      this.crystalPropMaterial,
      this.glacierIceMaterial,
    ]) {
      texFactory.unregisterMaterial(mat);
      mat.dispose();
    }
    for (const mat of this.animalMatCache.values()) {
      texFactory.unregisterMaterial(mat);
      mat.dispose();
    }
    this.animalMatCache.clear();
    for (const mat of this.nightEyeMatCache.values()) {
      mat.dispose();
    }
    this.nightEyeMatCache.clear();
    for (const mat of this.bossAoeMatCache.values()) {
      mat.dispose();
    }
    this.bossAoeMatCache.clear();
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
