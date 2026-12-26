import * as THREE from 'three';
import {
  ANIMAL_BY_ID,
  resolveSpeciesId,
  type AnimalData,
  type AnimalId,
  type BodyZone,
  type SpeciesId,
} from '../data/animals';
import {
  getSculptedAvianWingGeometries,
  type AvianWingVariant,
  type PlayerRigParts,
  type SocketName,
} from '../core/AssetFactory';
import type { BodyZoneMap } from '../core/EventBus';
import { TextureFactory, type PbrSurfaceKind } from '../core/TextureFactory';

export interface WingRigHandle {
  readonly root: THREE.Group;
  readonly outer: THREE.Group;
  readonly side: -1 | 1;
}

export interface ChimeraAnimHandles {
  wings: Array<[WingRigHandle, WingRigHandle]>;
  arms: Array<[THREE.Group, THREE.Group]>;
  scorpionTail?: THREE.Group;
  scorpionMidPivot?: THREE.Group;
  swayTails: THREE.Group[];
  tailMidPivots: THREE.Group[];
  shellGuardAura?: THREE.Mesh;
}

interface MorphSubParts {
  zone: BodyZone;
  speciesId: SpeciesId;
  targetColor: THREE.Color;
  startTorsoColor: THREE.Color;
  baseColorSnapshots: Map<THREE.MeshStandardMaterial, THREE.Color>;
  // Head
  headRoot?: THREE.Group;
  headReplacesBase: boolean;
  headHornsAndEars: THREE.Object3D[];
  headEyes: THREE.MeshStandardMaterial[];
  // Arms
  armRoots: THREE.Group[];
  armSegments: THREE.Object3D[];
  armClaws: THREE.Object3D[];
  // Legs
  legRoots: THREE.Group[];
  legSegments: THREE.Object3D[];
  legClaws: THREE.Object3D[];
  // Torso
  torsoAccents: THREE.Object3D[];
  // Back & Tail
  wingPivots: Array<[WingRigHandle, WingRigHandle]>;
  backParts: THREE.Object3D[];
  tailSegments: THREE.Object3D[];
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

function getSurfaceForSpecies(id: SpeciesId): PbrSurfaceKind {
  switch (id) {
    case 'tiger':
      return 'tiger';
    case 'panther':
      return 'panther';
    case 'crocodile':
    case 'komodo':
    case 'cobra':
    case 'turtle':
    case 'frog':
      return 'scales';
    case 'scorpion':
      return 'chitin';
    case 'rhino':
    case 'hippo':
    case 'boar':
      return 'hide';
    case 'eagle':
    case 'owl':
    case 'ice_eagle':
      return 'feathers';
    default:
      return 'fur';
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smooth01(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

const TMP_CRIMSON = new THREE.Color(0x9b111e);
const TMP_COLOR = new THREE.Color();
const TMP_VEC = new THREE.Vector3();

/**
 * Universal 24-Species Anti-Clipping Chimera Rig Builder with:
 * - True Limb Swapping (zero double human arms, legs, or heads!)
 * - Free 5-Body-Zone anatomical mounting (any of 24 species in head, arms, legs, torso, back_tail)
 * - Progressive visceral morphing API (`prepareZoneMorph`, `applyProgressiveMorph`, `applyCrimsonPainFlush`)
 * - 3D Zone Highlighting & World-Space Anchor projection for the Full-Body Interactive Selector
 */
export class ChimeraRigBuilder {
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.MeshStandardMaterial[] = [];
  private activeMorph: MorphSubParts | null = null;
  private highlightedOriginals = new Map<
    THREE.MeshStandardMaterial,
    { emissiveHex: number; emissiveIntensity: number }
  >();

  /**
   * Legacy DNA-array rig builder preserved cleanly for RivalChimera & Ghost Rivals.
   */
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
      tailMidPivots: [],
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

    if (armGroup.primary) {
      rig.baseLeftArmVisual.visible = false;
      rig.baseRightArmVisual.visible = false;
      this.buildArmForSpecies(rig.armMutateLeft, -1, resolveSpeciesId(armGroup.primary.id), 1);
      this.buildArmForSpecies(rig.armMutateRight, 1, resolveSpeciesId(armGroup.primary.id), 1);
      for (const sec of armGroup.secondaries) {
        this.attachSecondaryArmAccent(rig.armMutateLeft, -1, sec.id);
        this.attachSecondaryArmAccent(rig.armMutateRight, 1, sec.id);
      }
    }

    if (bodyGroup.primary) {
      rig.baseLeftLegVisual.visible = false;
      rig.baseRightLegVisual.visible = false;
      this.buildLegForSpecies(rig.legMutateLeft, -1, resolveSpeciesId(bodyGroup.primary.id), 1);
      this.buildLegForSpecies(rig.legMutateRight, 1, resolveSpeciesId(bodyGroup.primary.id), 1);
      this.buildTorsoForSpecies(
        rig.sockets.socket_body,
        rig.torsoMaterial,
        resolveSpeciesId(bodyGroup.primary.id),
        1,
        preserveTorsoColor,
        hasAnyTail,
        hasAnyHead,
      );
      for (const sec of bodyGroup.secondaries) {
        this.attachSecondaryBodyAccent(rig.sockets.socket_body, sec.id, hasAnyTail, hasAnyHead);
      }
    }

    const hasBeastFace = faceGroup.primary !== null;
    if (faceGroup.primary) {
      rig.baseHeadVisual.visible = false;
      this.buildHeadForSpecies(rig.sockets.socket_head, resolveSpeciesId(faceGroup.primary.id), 1);
      for (const sec of faceGroup.secondaries) {
        this.attachSecondaryFaceAccent(rig.sockets.socket_head, sec.id);
      }
    }
    if (hasDeer) this.attachDeerAntlers(rig.sockets.socket_head, hasBeastFace);
    if (hasBoar) this.attachBoarTusks(rig.sockets.socket_head, hasBeastFace);

    if (hasTurtle) {
      this.attachTurtleShell(rig.sockets.socket_back);
      handles.shellGuardAura = this.attachShellGuardAura(rig.sockets.socket_body);
    }
    if (wingGroup.primary) {
      handles.wings.push(
        this.buildPrimaryWings(
          rig.sockets.socket_back,
          wingGroup.primary.id,
          hasTurtle,
          wingGroup.secondaries.map((s) => s.id),
        ),
      );
    }

    if (hasScorpion) {
      const scorp = this.attachScorpionTail(rig.sockets.socket_tail, hasTurtle);
      handles.scorpionTail = scorp.pivot;
      handles.scorpionMidPivot = scorp.midPivot;
    }
    if (lowTailGroup.primary) {
      const lowTail = this.buildPrimaryLowTail(
        rig.sockets.socket_tail,
        lowTailGroup.primary.id,
        hasScorpion,
        lowTailGroup.secondaries.map((s) => s.id),
      );
      handles.swayTails.push(lowTail.pivot);
      handles.tailMidPivots.push(lowTail.midPivot);
    }

    return handles;
  }

  /**
   * Phase 17 5-Zone Anatomical Rig Builder:
   * Mounts ANY of the 24 species into ANY of the 5 body zones (`head`, `arms`, `legs`, `torso`, `back_tail`)
   * with True Limb Swapping (zero double human arms/legs/heads!) and Lv.1–Lv.3 visual scaling.
   */
  rebuildRigFromZones(
    rig: PlayerRigParts,
    zoneMap: BodyZoneMap,
    preserveTorsoColor = false,
  ): ChimeraAnimHandles {
    this.activeMorph = null;
    this.clearRig(rig, preserveTorsoColor);

    const handles: ChimeraAnimHandles = {
      wings: [],
      arms: [],
      swayTails: [],
      tailMidPivots: [],
    };

    const headSlot = zoneMap.head;
    const armsSlot = zoneMap.arms;
    const legsSlot = zoneMap.legs;
    const torsoSlot = zoneMap.torso;
    const backSlot = zoneMap.back_tail;

    // 1. ARMS — ALWAYS true limb swap (hide human arms completely!)
    if (armsSlot) {
      rig.baseLeftArmVisual.visible = false;
      rig.baseRightArmVisual.visible = false;
      const sp = resolveSpeciesId(armsSlot.animal.id);
      this.buildArmForSpecies(rig.armMutateLeft, -1, sp, armsSlot.level);
      this.buildArmForSpecies(rig.armMutateRight, 1, sp, armsSlot.level);
    }

    // 2. LEGS — ALWAYS true limb swap (hide human legs completely!)
    if (legsSlot) {
      rig.baseLeftLegVisual.visible = false;
      rig.baseRightLegVisual.visible = false;
      const sp = resolveSpeciesId(legsSlot.animal.id);
      this.buildLegForSpecies(rig.legMutateLeft, -1, sp, legsSlot.level);
      this.buildLegForSpecies(rig.legMutateRight, 1, sp, legsSlot.level);
    }

    // 3. TORSO — skin color/texture shift + chest/shoulder armor/mane/plates
    if (torsoSlot) {
      const sp = resolveSpeciesId(torsoSlot.animal.id);
      this.buildTorsoForSpecies(
        rig.sockets.socket_body,
        rig.torsoMaterial,
        sp,
        torsoSlot.level,
        preserveTorsoColor,
        backSlot !== null,
        headSlot !== null,
      );
      if (sp === 'turtle') {
        handles.shellGuardAura = this.attachShellGuardAura(rig.sockets.socket_body);
      }
    }

    // 4. HEAD — full beast cranium or antlers/tusks/ears/hood
    if (headSlot) {
      const sp = resolveSpeciesId(headSlot.animal.id);
      const replacesFace = this.doesHeadSpeciesReplaceHumanFace(sp);
      if (replacesFace) {
        rig.baseHeadVisual.visible = false;
      }
      this.buildHeadForSpecies(rig.sockets.socket_head, sp, headSlot.level);
    }

    // 5. BACK & TAIL — wings, turtle shell, scorpion stinger, swaying tails, or dorsal spines
    if (backSlot) {
      const sp = resolveSpeciesId(backSlot.animal.id);
      this.buildBackTailForSpecies(rig.sockets.socket_back, rig.sockets.socket_tail, sp, backSlot.level, handles);
      if (sp === 'turtle' && !handles.shellGuardAura) {
        handles.shellGuardAura = this.attachShellGuardAura(rig.sockets.socket_body);
      }
    }

    return handles;
  }

  /**
   * Prepares a non-instant progressive morph for `targetZone`:
   * Keeps the other 4 zones intact while staging the incoming organ for `targetZone`
   * so `applyProgressiveMorph(rig, progress)` can smoothly erupt & grow it from 0 -> 1!
   */
  prepareZoneMorph(
    rig: PlayerRigParts,
    previousZoneMap: BodyZoneMap,
    nextZoneMap: BodyZoneMap,
    targetZone: BodyZone,
  ): ChimeraAnimHandles {
    // Build the unchanged 4 zones first, clearing only targetZone so we can stage its morph parts
    const stagedMap: BodyZoneMap = {
      head: targetZone === 'head' ? null : nextZoneMap.head,
      arms: targetZone === 'arms' ? null : nextZoneMap.arms,
      legs: targetZone === 'legs' ? null : nextZoneMap.legs,
      torso: targetZone === 'torso' ? null : nextZoneMap.torso,
      back_tail: targetZone === 'back_tail' ? null : nextZoneMap.back_tail,
    };

    const startTorsoHex =
      targetZone === 'torso'
        ? previousZoneMap.torso
          ? ANIMAL_BY_ID[previousZoneMap.torso.animal.id].color
          : rig.defaultTorsoColor
        : nextZoneMap.torso
          ? ANIMAL_BY_ID[nextZoneMap.torso.animal.id].color
          : rig.defaultTorsoColor;

    const handles = this.rebuildRigFromZones(rig, stagedMap, true);
    rig.torsoMaterial.color.setHex(startTorsoHex);

    const slot = nextZoneMap[targetZone];
    if (!slot) {
      this.activeMorph = null;
      return handles;
    }

    const sp = resolveSpeciesId(slot.animal.id);
    const morph: MorphSubParts = {
      zone: targetZone,
      speciesId: sp,
      targetColor: new THREE.Color(slot.animal.color),
      startTorsoColor: new THREE.Color(startTorsoHex),
      baseColorSnapshots: new Map(),
      headReplacesBase: this.doesHeadSpeciesReplaceHumanFace(sp),
      headHornsAndEars: [],
      headEyes: [],
      armRoots: [],
      armSegments: [],
      armClaws: [],
      legRoots: [],
      legSegments: [],
      legClaws: [],
      torsoAccents: [],
      wingPivots: [],
      backParts: [],
      tailSegments: [],
    };

    // Snapshot original base human material colors so we can smoothly tint & restore them
    for (const mat of rig.materials) {
      morph.baseColorSnapshots.set(mat, mat.color.clone());
    }

    // Build targetZone organs at initial hidden/embryonic state (progress = 0)
    if (targetZone === 'head') {
      rig.baseHeadVisual.visible = true;
      const headInfo = this.buildHeadForSpecies(rig.sockets.socket_head, sp, slot.level);
      morph.headRoot = headInfo.root;
      morph.headHornsAndEars = headInfo.hornsAndEars;
      morph.headEyes = headInfo.eyeMats;
      headInfo.root.visible = false;
    } else if (targetZone === 'arms') {
      // Keep human arms visible initially so they visibly swell & shift color before beast arms replace them!
      rig.baseLeftArmVisual.visible = true;
      rig.baseRightArmVisual.visible = true;
      const leftInfo = this.buildArmForSpecies(rig.armMutateLeft, -1, sp, slot.level);
      const rightInfo = this.buildArmForSpecies(rig.armMutateRight, 1, sp, slot.level);
      morph.armRoots.push(leftInfo.root, rightInfo.root);
      morph.armSegments.push(...leftInfo.segments, ...rightInfo.segments);
      morph.armClaws.push(...leftInfo.claws, ...rightInfo.claws);
      leftInfo.root.visible = false;
      rightInfo.root.visible = false;
    } else if (targetZone === 'legs') {
      rig.baseLeftLegVisual.visible = true;
      rig.baseRightLegVisual.visible = true;
      const leftInfo = this.buildLegForSpecies(rig.legMutateLeft, -1, sp, slot.level);
      const rightInfo = this.buildLegForSpecies(rig.legMutateRight, 1, sp, slot.level);
      morph.legRoots.push(leftInfo.root, rightInfo.root);
      morph.legSegments.push(...leftInfo.segments, ...rightInfo.segments);
      morph.legClaws.push(...leftInfo.claws, ...rightInfo.claws);
      leftInfo.root.visible = false;
      rightInfo.root.visible = false;
    } else if (targetZone === 'torso') {
      const torsoInfo = this.buildTorsoForSpecies(
        rig.sockets.socket_body,
        rig.torsoMaterial,
        sp,
        slot.level,
        true,
        nextZoneMap.back_tail !== null,
        nextZoneMap.head !== null,
      );
      morph.torsoAccents = torsoInfo.accents;
      for (const acc of morph.torsoAccents) {
        acc.scale.setScalar(0.02);
        acc.visible = false;
      }
      if (sp === 'turtle') {
        handles.shellGuardAura = this.attachShellGuardAura(rig.sockets.socket_body);
      }
    } else if (targetZone === 'back_tail') {
      const backInfo = this.buildBackTailForSpecies(
        rig.sockets.socket_back,
        rig.sockets.socket_tail,
        sp,
        slot.level,
        handles,
      );
      morph.wingPivots = backInfo.wingPivots;
      morph.backParts = backInfo.backParts;
      morph.tailSegments = backInfo.tailSegments;
      for (const [lw, rw] of morph.wingPivots) {
        lw.root.visible = false;
        rw.root.visible = false;
      }
      for (const bp of morph.backParts) {
        bp.visible = false;
      }
      for (const ts of morph.tailSegments) {
        ts.visible = false;
      }
    }

    this.activeMorph = morph;
    return handles;
  }

  /**
   * Phase A painful tissue-rejection crimson flush (0..1) on the target body part before eruption.
   */
  applyCrimsonPainFlush(rig: PlayerRigParts, zone: BodyZone, intensity: number): void {
    const k = clamp01(intensity);
    const pulse = k * (0.65 + Math.sin(performance.now() * 0.024) * 0.25);
    const applyToGroup = (group: THREE.Object3D): void => {
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
          obj.material.emissive.setHex(0xb91c1c);
          obj.material.emissiveIntensity = pulse * 0.72;
        }
      });
    };

    if (zone === 'head') {
      applyToGroup(rig.headGroup);
    } else if (zone === 'arms') {
      applyToGroup(rig.leftArmPivot);
      applyToGroup(rig.rightArmPivot);
    } else if (zone === 'legs') {
      applyToGroup(rig.leftLegPivot);
      applyToGroup(rig.rightLegPivot);
    } else if (zone === 'torso') {
      applyToGroup(rig.baseTorsoVisual);
      applyToGroup(rig.sockets.socket_body);
    } else {
      applyToGroup(rig.baseTorsoVisual);
      applyToGroup(rig.sockets.socket_back);
      applyToGroup(rig.sockets.socket_tail);
    }
  }

  /**
   * Phase B progressive visceral organ growth (`progress`: 0 -> 1) tailored to each of the 5 zones.
   */
  applyProgressiveMorph(rig: PlayerRigParts, rawProgress: number): void {
    const morph = this.activeMorph;
    if (!morph) return;
    const p = clamp01(rawProgress);
    const pulseCrimson = Math.max(0, 1 - p * 1.15) * 0.55;

    if (morph.zone === 'head') {
      // 0.0 - 0.35: human head flushes crimson & trembles
      // 0.35 - 0.75: horns/antlers/snout pierce & extend 0.05 -> 1.0, face color shifts
      // 0.75 - 1.0: glowing eyes ignite, mane/tusks expand fully
      const swell = p < 0.38 ? 1 + smooth01(p / 0.38) * 0.14 : 1.0;
      rig.baseHeadVisual.scale.setScalar(swell);
      this.tintGroupMaterials(rig.baseHeadVisual, morph.baseColorSnapshots, morph.targetColor, smooth01(p / 0.5), pulseCrimson);

      if (morph.headRoot) {
        if (p < 0.32) {
          morph.headRoot.visible = false;
        } else {
          morph.headRoot.visible = true;
          if (morph.headReplacesBase && p >= 0.38) {
            rig.baseHeadVisual.visible = false;
          }
          const growT = smooth01((p - 0.32) / 0.48);
          const s = 0.08 + growT * 0.92;
          morph.headRoot.scale.set(s, s, s);
          for (const horn of morph.headHornsAndEars) {
            const hT = smooth01((p - 0.36) / 0.5);
            horn.scale.setScalar(0.05 + hT * 0.95);
          }
          const eyeT = smooth01((p - 0.72) / 0.28);
          for (const eyeMat of morph.headEyes) {
            eyeMat.emissiveIntensity = 0.1 + eyeT * 1.15;
          }
        }
      }
      return;
    }

    if (morph.zone === 'arms') {
      // 0.0 - 0.35: human arms swell & shift toward animal fur/scale color (never double!)
      // 0.35 - 0.75: beast arms replace human arms cleanly, growing shoulder -> wrist
      // 0.75 - 1.0: claws slowly burst & extend from 0.02 -> 1.0
      if (p < 0.36) {
        const swellT = smooth01(p / 0.36);
        const bulge = 1 + swellT * 0.28 + Math.sin(p * 42) * 0.04;
        rig.baseLeftArmVisual.visible = true;
        rig.baseRightArmVisual.visible = true;
        rig.baseLeftArmVisual.scale.set(bulge, 1 + swellT * 0.08, bulge);
        rig.baseRightArmVisual.scale.set(bulge, 1 + swellT * 0.08, bulge);
        this.tintGroupMaterials(rig.baseLeftArmVisual, morph.baseColorSnapshots, morph.targetColor, swellT * 0.85, pulseCrimson);
        this.tintGroupMaterials(rig.baseRightArmVisual, morph.baseColorSnapshots, morph.targetColor, swellT * 0.85, pulseCrimson);
        for (const r of morph.armRoots) r.visible = false;
      } else {
        // Clean seamless swap: zero human double arms!
        rig.baseLeftArmVisual.visible = false;
        rig.baseRightArmVisual.visible = false;
        rig.baseLeftArmVisual.scale.setScalar(1);
        rig.baseRightArmVisual.scale.setScalar(1);

        const bodyT = smooth01((p - 0.36) / 0.42);
        const clawT = smooth01((p - 0.72) / 0.28);
        for (const r of morph.armRoots) {
          r.visible = true;
          r.scale.set(0.68 + bodyT * 0.32, 0.42 + bodyT * 0.58, 0.68 + bodyT * 0.32);
        }
        for (let i = 0; i < morph.armSegments.length; i++) {
          const segDelay = (i % 4) * 0.08;
          const segT = smooth01((p - 0.36 - segDelay) / 0.34);
          morph.armSegments[i].scale.setScalar(0.18 + segT * 0.82);
        }
        for (const claw of morph.armClaws) {
          claw.visible = clawT > 0.01;
          const cs = 0.02 + clawT * 0.98;
          claw.scale.set(0.4 + clawT * 0.6, cs, 0.4 + clawT * 0.6);
        }
      }
      return;
    }

    if (morph.zone === 'legs') {
      // 0.0 - 0.40: thighs & knees tremble, swell, and shift color
      // 0.40 - 0.80: beast legs replace human legs & elongate/re-shape cleanly
      // 0.80 - 1.0: leg claws/hooves extend & brace
      if (p < 0.4) {
        const swellT = smooth01(p / 0.4);
        const bulge = 1 + swellT * 0.25 + Math.sin(p * 38) * 0.035;
        rig.baseLeftLegVisual.visible = true;
        rig.baseRightLegVisual.visible = true;
        rig.baseLeftLegVisual.scale.set(bulge, 1, bulge);
        rig.baseRightLegVisual.scale.set(bulge, 1, bulge);
        this.tintGroupMaterials(rig.baseLeftLegVisual, morph.baseColorSnapshots, morph.targetColor, swellT * 0.85, pulseCrimson);
        this.tintGroupMaterials(rig.baseRightLegVisual, morph.baseColorSnapshots, morph.targetColor, swellT * 0.85, pulseCrimson);
        for (const r of morph.legRoots) r.visible = false;
      } else {
        rig.baseLeftLegVisual.visible = false;
        rig.baseRightLegVisual.visible = false;
        rig.baseLeftLegVisual.scale.setScalar(1);
        rig.baseRightLegVisual.scale.setScalar(1);

        const bodyT = smooth01((p - 0.4) / 0.42);
        const clawT = smooth01((p - 0.76) / 0.24);
        for (const r of morph.legRoots) {
          r.visible = true;
          r.scale.set(0.65 + bodyT * 0.35, 0.48 + bodyT * 0.52, 0.65 + bodyT * 0.35);
        }
        for (const claw of morph.legClaws) {
          claw.visible = clawT > 0.01;
          claw.scale.setScalar(0.05 + clawT * 0.95);
        }
      }
      return;
    }

    if (morph.zone === 'torso') {
      // 0.0 - 0.45: chest flushes crimson then shifts to species fur/scales/hide
      // 0.45 - 1.0: shoulders & chest widen and chest plates/spikes/fur erupt outward
      if (p < 0.22) {
        const f = smooth01(p / 0.22);
        TMP_COLOR.copy(morph.startTorsoColor).lerp(TMP_CRIMSON, f * 0.65);
        rig.torsoMaterial.color.copy(TMP_COLOR);
      } else {
        const f = smooth01((p - 0.22) / 0.42);
        TMP_COLOR.copy(morph.startTorsoColor).lerp(TMP_CRIMSON, 0.65 * (1 - f)).lerp(morph.targetColor, f);
        rig.torsoMaterial.color.copy(TMP_COLOR);
      }
      rig.torsoMaterial.emissive.setHex(0x991b1b);
      rig.torsoMaterial.emissiveIntensity = pulseCrimson * 0.65;

      const widen = 1 + smooth01((p - 0.35) / 0.65) * 0.12;
      rig.baseTorsoVisual.scale.set(widen, 1 + smooth01((p - 0.35) / 0.65) * 0.05, widen);

      if (p >= 0.42) {
        const accT = smooth01((p - 0.42) / 0.56);
        for (let i = 0; i < morph.torsoAccents.length; i++) {
          const item = morph.torsoAccents[i];
          const localT = smooth01((accT - i * 0.06) / 0.72);
          item.visible = localT > 0.01;
          item.scale.setScalar(0.04 + localT * 0.96);
        }
      }
      return;
    }

    // zone === 'back_tail'
    // 0.0 - 0.32: back flushes crimson as eruption opens
    // 0.32 - 0.85: wings rip & unfold, shell hardens & spreads, OR tail segments grow sequentially
    // 0.85 - 1.0: full flare / tail whip extension
    rig.torsoMaterial.emissive.setHex(0x991b1b);
    rig.torsoMaterial.emissiveIntensity = pulseCrimson * 0.55;

    if (p >= 0.26) {
      // Staged avian wing eruption: shoulder root & inner plumage break out first (0.26->0.56),
      // then outer slotted primaries unfold dramatically from the wrist joint (0.48->0.86),
      // finishing with a full-span downstroke flare (0.86->1.0)!
      const rootT = smooth01((p - 0.26) / 0.34);
      const unfoldT = smooth01((p - 0.46) / 0.4);
      const flareT = p > 0.86 ? Math.sin(((p - 0.86) / 0.14) * Math.PI) : 0;

      for (const [lw, rw] of morph.wingPivots) {
        for (const w of [lw, rw]) {
          w.root.visible = true;
          const s = 0.05 + rootT * 0.95;
          w.root.scale.set(s, s, s);
          // Sweep from tightly folded back (-side * 1.05) -> wide open (-side * 0.14)
          w.root.rotation.y = -w.side * (1.05 * (1 - unfoldT) + 0.14);
          w.root.rotation.z =
            w.side * (-0.42 * (1 - unfoldT) + 0.16 * unfoldT - flareT * 0.48);

          // Articulated outer wing wrist joint unfolds slotted primary feathers dramatically!
          w.outer.scale.setScalar(0.12 + smooth01((p - 0.4) / 0.35) * 0.88);
          w.outer.rotation.y = -w.side * (1.68 * (1 - unfoldT));
          w.outer.rotation.z = w.side * (-0.32 * (1 - unfoldT) - flareT * 0.34);
        }
      }

      const growT = smooth01((p - 0.28) / 0.58);
      for (let i = 0; i < morph.backParts.length; i++) {
        const bp = morph.backParts[i];
        const bpT = smooth01((growT - i * 0.06) / 0.72);
        bp.visible = bpT > 0.01;
        bp.scale.setScalar(0.05 + bpT * 0.95);
      }

      const segCount = morph.tailSegments.length;
      for (let i = 0; i < segCount; i++) {
        const seg = morph.tailSegments[i];
        const startAt = 0.28 + (i / Math.max(1, segCount)) * 0.44;
        const segT = smooth01((p - startAt) / 0.22);
        seg.visible = segT > 0.01;
        seg.scale.setScalar(0.04 + segT * 0.96);
      }
    }
  }

  /**
   * Restores any temporary base human material tints/scales after morph finishes or cancels.
   */
  resetMorphOverrides(rig: PlayerRigParts): void {
    if (this.activeMorph) {
      for (const [mat, origColor] of this.activeMorph.baseColorSnapshots) {
        mat.color.copy(origColor);
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
    rig.baseHeadVisual.scale.setScalar(1);
    rig.baseTorsoVisual.scale.setScalar(1);
    rig.baseLeftArmVisual.scale.setScalar(1);
    rig.baseRightArmVisual.scale.setScalar(1);
    rig.baseLeftLegVisual.scale.setScalar(1);
    rig.baseRightLegVisual.scale.setScalar(1);
    this.activeMorph = null;
  }

  /**
   * Highlights ANY of the 5 body zones brightly on the 3D character during Full-Body Selection
   * (Gold #ffc43d for Optimal, Cyan #38e8ff for Adaptive) on BOTH base human meshes and mutated organs,
   * cleanly snapshotting & restoring original emissive values so zero glow ever leaks or sticks!
   */
  setZoneHighlight(
    rig: PlayerRigParts,
    zone: BodyZone | null,
    accentHex = 0x38e8ff,
    pulseStrength = 0.85,
  ): void {
    // Restore previous highlighted materials cleanly to their exact original emissive state
    for (const [m, orig] of this.highlightedOriginals) {
      m.emissive.setHex(orig.emissiveHex);
      m.emissiveIntensity = orig.emissiveIntensity;
    }
    this.highlightedOriginals.clear();
    if (!zone) return;

    const collectAndGlow = (obj: THREE.Object3D): void => {
      obj.traverse((child) => {
        if (!child.visible) return;
        if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
          if (child.name === 'shell_guard_aura') return;
          if (!this.highlightedOriginals.has(child.material)) {
            this.highlightedOriginals.set(child.material, {
              emissiveHex: child.material.emissive.getHex(),
              emissiveIntensity: child.material.emissiveIntensity,
            });
          }
          child.material.emissive.setHex(accentHex);
          child.material.emissiveIntensity = pulseStrength;
        }
      });
    };

    switch (zone) {
      case 'head':
        collectAndGlow(rig.baseHeadVisual);
        collectAndGlow(rig.sockets.socket_head);
        break;
      case 'arms':
        collectAndGlow(rig.baseLeftArmVisual);
        collectAndGlow(rig.baseRightArmVisual);
        collectAndGlow(rig.armMutateLeft);
        collectAndGlow(rig.armMutateRight);
        collectAndGlow(rig.sockets.socket_arms);
        break;
      case 'legs':
        collectAndGlow(rig.baseLeftLegVisual);
        collectAndGlow(rig.baseRightLegVisual);
        collectAndGlow(rig.legMutateLeft);
        collectAndGlow(rig.legMutateRight);
        break;
      case 'torso':
        collectAndGlow(rig.baseTorsoVisual);
        collectAndGlow(rig.sockets.socket_body);
        break;
      case 'back_tail':
        collectAndGlow(rig.sockets.socket_back);
        collectAndGlow(rig.sockets.socket_tail);
        if (
          rig.sockets.socket_back.children.length === 0 &&
          rig.sockets.socket_tail.children.length === 0
        ) {
          // Human without back/tail organ yet: glow torso back clearly while character turns 3/4 rear!
          collectAndGlow(rig.baseTorsoVisual);
        }
        break;
    }
  }

  /**
   * Returns a representative 3D world-space position on the player's body for a given BodyZone
   * (used for SVG selector leader lines AND visceral blood eruption spray points).
   */
  getZoneWorldAnchor(rig: PlayerRigParts, zone: BodyZone, out: THREE.Vector3): THREE.Vector3 {
    rig.root.updateWorldMatrix(true, true);
    switch (zone) {
      case 'head':
        rig.headGroup.getWorldPosition(out);
        out.y += 0.24 * rig.root.scale.y;
        return out;
      case 'arms':
        rig.leftArmPivot.getWorldPosition(out);
        out.y -= 0.22 * rig.root.scale.y;
        return out;
      case 'legs':
        rig.rightLegPivot.getWorldPosition(out);
        out.y -= 0.34 * rig.root.scale.y;
        return out;
      case 'torso':
        rig.torsoGroup.getWorldPosition(out);
        out.y += 0.34 * rig.root.scale.y;
        return out;
      case 'back_tail':
        rig.sockets.socket_back.getWorldPosition(out);
        return out;
    }
  }

  /** Returns 1–2 world-space eruption coordinates (e.g., both elbows for arms, both knees for legs). */
  getZoneEruptionPoints(rig: PlayerRigParts, zone: BodyZone): THREE.Vector3[] {
    rig.root.updateWorldMatrix(true, true);
    const s = rig.root.scale.y;
    const pts: THREE.Vector3[] = [];
    if (zone === 'arms') {
      const l = new THREE.Vector3();
      const r = new THREE.Vector3();
      rig.leftArmPivot.getWorldPosition(l);
      rig.rightArmPivot.getWorldPosition(r);
      l.y -= 0.34 * s;
      r.y -= 0.34 * s;
      pts.push(l, r);
    } else if (zone === 'legs') {
      const l = new THREE.Vector3();
      const r = new THREE.Vector3();
      rig.leftLegPivot.getWorldPosition(l);
      rig.rightLegPivot.getWorldPosition(r);
      l.y -= 0.32 * s;
      r.y -= 0.32 * s;
      pts.push(l, r);
    } else if (zone === 'head') {
      const h = new THREE.Vector3();
      rig.headGroup.getWorldPosition(h);
      h.y += 0.32 * s;
      pts.push(h);
    } else if (zone === 'torso') {
      const t = new THREE.Vector3();
      rig.torsoGroup.getWorldPosition(t);
      t.y += 0.38 * s;
      pts.push(t);
    } else {
      const b = new THREE.Vector3();
      const tail = new THREE.Vector3();
      rig.sockets.socket_back.getWorldPosition(b);
      rig.sockets.socket_tail.getWorldPosition(tail);
      pts.push(b, tail);
    }
    return pts;
  }

  /** Resets all sockets & direct limb mounts cleanly and restores base human anatomy. */
  clearRig(rig: PlayerRigParts, preserveTorsoColor = false): void {
    this.setZoneHighlight(rig, null);
    this.resetMorphOverrides(rig);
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
    this.highlightedOriginals.clear();
    this.activeMorph = null;
    this.disposeOwnedResources();
  }

  private doesHeadSpeciesReplaceHumanFace(sp: SpeciesId): boolean {
    return sp !== 'deer' && sp !== 'boar' && sp !== 'rabbit';
  }

  private tintGroupMaterials(
    group: THREE.Object3D,
    snapshots: Map<THREE.MeshStandardMaterial, THREE.Color>,
    targetColor: THREE.Color,
    colorBlend: number,
    crimsonEmissive: number,
  ): void {
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshStandardMaterial) {
        const orig = snapshots.get(child.material);
        if (orig) {
          child.material.color.copy(orig).lerp(targetColor, colorBlend);
        }
        child.material.emissive.setHex(0xb91c1c);
        child.material.emissiveIntensity = crimsonEmissive;
      }
    });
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
  // 1. ARMS — ALL 24 SPECIES (DEDICATED + ADAPTIVE BEAST ARMS)
  // ===========================================================================
  private buildArmForSpecies(
    mount: THREE.Group,
    side: -1 | 1,
    sp: SpeciesId,
    level: 1 | 2 | 3,
  ): { root: THREE.Group; segments: THREE.Object3D[]; claws: THREE.Object3D[] } {
    const root = new THREE.Group();
    const lvScale = 1 + (level - 1) * 0.07;
    root.scale.setScalar(lvScale);
    const segments: THREE.Object3D[] = [];
    const claws: THREE.Object3D[] = [];

    const addSeg = (m: THREE.Object3D): void => {
      root.add(m);
      segments.push(m);
    };
    const addClaw = (m: THREE.Object3D): void => {
      root.add(m);
      claws.push(m);
    };

    if (sp === 'gorilla') {
      const furBlack = this.createMat(0x262930, { surface: 'fur', roughness: 0.86, bumpScale: 0.1 });
      const silverBack = this.createMat(0xcfd6de, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
      const knuckleDark = this.createMat(0x16181e, { surface: 'hide', roughness: 0.68, bumpScale: 0.1 });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.21, 8, 6), silverBack, [side * 0.04, 0.02, -0.02], [0, 0, 0], [1.14, 1.04, 1.1]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.28, 4, 8), furBlack, [side * 0.06, -0.22, 0.01]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.16, 0.28, 4, 8), knuckleDark, [side * 0.06, -0.54, 0.04]));
      addClaw(this.makeMesh(new THREE.SphereGeometry(0.15, 7, 6), knuckleDark, [side * 0.06, -0.71, 0.07], [0, 0, 0], [1.15, 0.85, 1.2]));
    } else if (sp === 'tiger') {
      const orange = this.createMat(0xe67a22, { surface: 'tiger', roughness: 0.78, bumpScale: 0.1 });
      const stripe = this.createMat(0x1e1b18, { surface: 'fur', roughness: 0.86 });
      const pawCream = this.createMat(0xf5e2c4, { surface: 'fur', roughness: 0.8 });
      const claw = this.createMat(0xf8fafc, { roughness: 0.24 });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.145, 8, 6), orange, [side * 0.02, 0, 0], [0, 0, 0], [1.05, 1.0, 1.05]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.24, 4, 8), orange, [side * 0.03, -0.2, 0]));
      addSeg(this.makeMesh(new THREE.TorusGeometry(0.112, 0.022, 5, 10), stripe, [side * 0.03, -0.2, 0], [Math.PI / 2, 0, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.112, 0.24, 4, 8), orange, [side * 0.035, -0.48, 0.025]));
      addSeg(this.makeMesh(new THREE.TorusGeometry(0.114, 0.022, 5, 10), stripe, [side * 0.035, -0.45, 0.025], [Math.PI / 2, 0, 0]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.115, 7, 6), pawCream, [side * 0.04, -0.63, 0.05], [0, 0, 0], [1.05, 0.78, 1.2]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.032, 0.23, 6), claw, [side * 0.04 - 0.06, -0.69, 0.15], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.035, 0.26, 6), claw, [side * 0.04, -0.7, 0.17], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.032, 0.23, 6), claw, [side * 0.04 + 0.06, -0.69, 0.15], [Math.PI * 0.72, 0, 0]));
    } else if (sp === 'bear' || sp === 'polar_bear') {
      const frosty = sp === 'polar_bear';
      const furMain = this.createMat(frosty ? 0xeef6fc : 0x5d3d28, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
      const furFore = this.createMat(frosty ? 0xcce8fa : 0x8c6244, { surface: 'fur', roughness: 0.78, bumpScale: 0.1 });
      const clawMat = this.createMat(frosty ? 0x38bdf8 : 0xf1eadb, {
        roughness: 0.24,
        emissive: frosty ? 0x0284c7 : 0x000000,
        emissiveIntensity: frosty ? 0.35 : 0,
      });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.185, 8, 6), furMain, [side * 0.03, 0.0, 0], [0, 0, 0], [1.1, 1.0, 1.08]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.13, 0.24, 4, 8), furMain, [side * 0.04, -0.21, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.24, 4, 8), furFore, [side * 0.045, -0.49, 0.03]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.135, 7, 6), furFore, [side * 0.05, -0.64, 0.06], [0, 0, 0], [1.08, 0.8, 1.18]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.038, 0.26, 6), clawMat, [side * 0.05 - 0.08, -0.71, 0.16], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.042, 0.3, 6), clawMat, [side * 0.05, -0.73, 0.19], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.038, 0.26, 6), clawMat, [side * 0.05 + 0.08, -0.71, 0.16], [Math.PI * 0.72, 0, 0]));
    } else if (sp === 'scorpion') {
      // Iconic venomous chitin pincer claws when Scorpion is mutated into Arms!
      const chitin = this.createMat(0x5c2224, { surface: 'chitin', roughness: 0.32, metalness: 0.22, bumpScale: 0.12 });
      const orange = this.createMat(0xe6882e, { surface: 'chitin', roughness: 0.34, metalness: 0.14 });
      const venom = this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.75, roughness: 0.2 });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.16, 7, 6), chitin, [side * 0.03, 0, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.25, 4, 7), chitin, [side * 0.04, -0.22, 0.02]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.16, 8, 6), orange, [side * 0.05, -0.5, 0.06], [0, 0, 0], [1.15, 1.3, 1.2]));
      addClaw(this.makeMesh(makeCurveTube([[side * 0.02, -0.58, 0.1], [side * -0.06, -0.72, 0.24], [side * 0.04, -0.82, 0.28]], 0.042, 7, 5), chitin, [0, 0, 0]));
      addClaw(this.makeMesh(makeCurveTube([[side * 0.09, -0.58, 0.1], [side * 0.18, -0.72, 0.22], [side * 0.09, -0.82, 0.28]], 0.042, 7, 5), venom, [0, 0, 0]));
    } else {
      // Adaptive beast arm tailored to ANY of the remaining 19 species!
      const data = ANIMAL_BY_ID[sp];
      const surface = getSurfaceForSpecies(sp);
      const isArmored = sp === 'turtle' || sp === 'rhino' || sp === 'hippo';
      const isVenom = sp === 'cobra' || sp === 'komodo';
      const mainMat = this.createMat(data.color, {
        surface,
        roughness: surface === 'scales' ? 0.44 : 0.8,
        bumpScale: 0.12,
      });
      const accentMat = this.createMat(data.accentColor, {
        surface,
        roughness: 0.65,
        emissive: isVenom ? 0x65a30d : sp === 'panther' ? 0x6d28d9 : sp === 'ice_eagle' || sp === 'snow_wolf' ? 0x0284c7 : 0x000000,
        emissiveIntensity: isVenom || sp === 'panther' || sp === 'ice_eagle' ? 0.35 : 0,
      });
      const clawMat = this.createMat(isVenom ? 0x84ff3d : isArmored ? 0xd6d3d1 : 0xf8fafc, {
        roughness: 0.25,
        emissive: isVenom ? 0x65f527 : 0x000000,
        emissiveIntensity: isVenom ? 0.55 : 0,
      });
      const bulk = isArmored ? 1.24 : data.tier === 3 ? 1.15 : 1.0;

      addSeg(this.makeMesh(new THREE.SphereGeometry(0.145 * bulk, 8, 6), mainMat, [side * 0.03, 0, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.105 * bulk, 0.24, 4, 8), mainMat, [side * 0.04, -0.21, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.11 * bulk, 0.24, 4, 8), accentMat, [side * 0.045, -0.49, 0.025]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.112 * bulk, 7, 6), mainMat, [side * 0.045, -0.64, 0.05], [0, 0, 0], [1.06, 0.8, 1.15]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.03 * bulk, 0.21 * bulk, 6), clawMat, [side * 0.045 - 0.055, -0.7, 0.14], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.034 * bulk, 0.25 * bulk, 6), clawMat, [side * 0.045, -0.71, 0.17], [Math.PI * 0.72, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.03 * bulk, 0.21 * bulk, 6), clawMat, [side * 0.045 + 0.055, -0.7, 0.14], [Math.PI * 0.72, 0, 0]));
    }

    // Purity Lv.3 glowing shoulder vein/trim
    if (level >= 3) {
      const glow = this.createMat(ANIMAL_BY_ID[sp].accentColor, {
        emissive: ANIMAL_BY_ID[sp].accentColor,
        emissiveIntensity: 0.75,
        roughness: 0.25,
      });
      addSeg(this.makeMesh(new THREE.TorusGeometry(0.135, 0.02, 5, 10), glow, [side * 0.04, -0.34, 0.02], [Math.PI / 2, 0, 0], [1, 1, 1], false));
    }

    mount.add(root);
    return { root, segments, claws };
  }

  private attachSecondaryArmAccent(mount: THREE.Group, side: -1 | 1, id: AnimalId): void {
    if (id === 'gorilla') {
      const silver = this.createMat(0xdbe2ea, { surface: 'fur', roughness: 0.82 });
      mount.add(
        this.makeMesh(new THREE.SphereGeometry(0.14, 7, 5), silver, [side * 0.09, 0.11, -0.04], [0, 0, -side * 0.25], [1.15, 0.65, 1.05]),
      );
    } else if (id === 'tiger') {
      const stripe = this.createMat(0x231d19, { surface: 'fur', roughness: 0.85 });
      const orange = this.createMat(0xf59e0b, { surface: 'tiger', roughness: 0.74 });
      mount.add(
        this.makeMesh(new THREE.TorusGeometry(0.155, 0.024, 5, 10), orange, [side * 0.045, -0.38, 0.02], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.TorusGeometry(0.158, 0.022, 5, 10), stripe, [side * 0.045, -0.46, 0.025], [Math.PI / 2, 0, 0]),
      );
    } else if (id === 'polar_bear') {
      const iceMat = this.createMat(0x7dd3fc, { emissive: 0x0284c7, emissiveIntensity: 0.42, roughness: 0.22 });
      mount.add(
        this.makeMesh(new THREE.ConeGeometry(0.065, 0.24, 5), iceMat, [side * 0.14, 0.12, -0.02], [0.1, 0, -side * 0.55]),
        this.makeMesh(new THREE.ConeGeometry(0.036, 0.26, 5), iceMat, [side * 0.05, -0.76, 0.2], [Math.PI * 0.72, 0, 0]),
      );
    } else if (id === 'bear') {
      const fur = this.createMat(0x6b442a, { surface: 'fur', roughness: 0.86 });
      const bone = this.createMat(0xf5eedc, { roughness: 0.26 });
      mount.add(
        this.makeMesh(new THREE.TorusGeometry(0.155, 0.032, 5, 10), fur, [side * 0.045, -0.52, 0.03], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.036, 0.26, 5), bone, [side * 0.05, -0.74, 0.2], [Math.PI * 0.72, 0, 0]),
      );
    }
  }

  // ===========================================================================
  // 2. LEGS — ALL 24 SPECIES (DEDICATED + ADAPTIVE BEAST LEGS)
  // ===========================================================================
  private buildLegForSpecies(
    mount: THREE.Group,
    side: -1 | 1,
    sp: SpeciesId,
    level: 1 | 2 | 3,
  ): { root: THREE.Group; segments: THREE.Object3D[]; claws: THREE.Object3D[] } {
    const root = new THREE.Group();
    const lvScale = 1 + (level - 1) * 0.065;
    root.scale.setScalar(lvScale);
    const segments: THREE.Object3D[] = [];
    const claws: THREE.Object3D[] = [];

    const addSeg = (m: THREE.Object3D): void => {
      root.add(m);
      segments.push(m);
    };
    const addClaw = (m: THREE.Object3D): void => {
      root.add(m);
      claws.push(m);
    };

    if (sp === 'rabbit') {
      const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
      const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.145, 7, 6), furMain, [side * 0.02, -0.18, -0.02], [0.22, 0, 0], [0.88, 1.25, 1.15]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.078, 0.24, 4, 7), furLight, [side * 0.02, -0.48, -0.04], [-0.15, 0, 0]));
      addClaw(this.makeMesh(new THREE.CapsuleGeometry(0.074, 0.22, 4, 7), furLight, [side * 0.02, -0.66, 0.11], [Math.PI / 2, 0, 0]));
    } else if (sp === 'frog') {
      const green = this.createMat(0x4ca64c, { surface: 'scales', roughness: 0.36, bumpScale: 0.06 });
      const lime = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.22, roughness: 0.32 });
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.135, 7, 6), green, [side * 0.04, -0.18, -0.02], [0.18, 0, side * 0.14], [0.95, 1.2, 1.12]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.072, 0.24, 4, 7), green, [side * 0.04, -0.48, -0.02]));
      addClaw(this.makeMesh(new THREE.SphereGeometry(0.13, 7, 5), lime, [side * 0.04, -0.66, 0.09], [0, 0, 0], [1.18, 0.28, 1.42]));
    } else if (sp === 'panther') {
      const obsidian = this.createMat(0x181a26, { surface: 'panther', roughness: 0.46, metalness: 0.16 });
      const violet = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.35, roughness: 0.3 });
      const claw = this.createMat(0xe2e8f0, { roughness: 0.25 });
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.26, 4, 8), obsidian, [0, -0.2, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.082, 0.24, 4, 8), obsidian, [0, -0.5, -0.02]));
      addSeg(this.makeMesh(new THREE.TorusGeometry(0.086, 0.018, 5, 10), violet, [0, -0.56, -0.01], [Math.PI / 2, 0, 0]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.095, 7, 5), obsidian, [0, -0.66, 0.06], [0, 0, 0], [0.95, 0.65, 1.35]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.025, 0.14, 5), claw, [-0.04, -0.69, 0.18], [Math.PI / 2, 0, 0]));
      addClaw(this.makeMesh(new THREE.ConeGeometry(0.025, 0.14, 5), claw, [0.04, -0.69, 0.18], [Math.PI / 2, 0, 0]));
    } else if (sp === 'rhino') {
      const stone = this.createMat(0x6d747d, { surface: 'hide', roughness: 0.84, bumpScale: 0.16 });
      const plate = this.createMat(0x9ca3af, { surface: 'stone', roughness: 0.82, bumpScale: 0.18 });
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.13, 0.24, 4, 8), stone, [side * 0.02, -0.2, 0]));
      addSeg(this.makeMesh(new THREE.CylinderGeometry(0.115, 0.135, 0.34, 8), plate, [side * 0.02, -0.5, 0]));
      addClaw(this.makeMesh(new THREE.CylinderGeometry(0.145, 0.155, 0.12, 8), stone, [side * 0.02, -0.67, 0.02]));
    } else {
      // Adaptive digitigrade/muscular beast legs for all other 20 species
      const data = ANIMAL_BY_ID[sp];
      const surface = getSurfaceForSpecies(sp);
      const isHeavy = sp === 'bear' || sp === 'polar_bear' || sp === 'hippo' || sp === 'gorilla' || sp === 'turtle';
      const isHoof = sp === 'deer' || sp === 'boar';
      const mainMat = this.createMat(data.color, { surface, roughness: surface === 'scales' ? 0.45 : 0.82, bumpScale: 0.1 });
      const accentMat = this.createMat(data.accentColor, { surface, roughness: 0.72 });
      const clawMat = this.createMat(isHoof ? 0x26211d : 0xf1f5f9, { roughness: 0.28 });
      const bulk = isHeavy ? 1.18 : 1.0;

      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.112 * bulk, 0.24, 4, 8), mainMat, [side * 0.02, -0.19, 0.02], [0.16, 0, 0]));
      addSeg(this.makeMesh(new THREE.CapsuleGeometry(0.088 * bulk, 0.25, 4, 8), accentMat, [side * 0.02, -0.49, -0.03], [-0.14, 0, 0]));
      addSeg(this.makeMesh(new THREE.SphereGeometry(0.105 * bulk, 7, 5), mainMat, [side * 0.02, -0.66, 0.06], [0, 0, 0], [0.98, 0.65, 1.32]));
      if (isHoof) {
        addClaw(this.makeMesh(new THREE.CylinderGeometry(0.09, 0.105, 0.11, 7), clawMat, [side * 0.02, -0.69, 0.09]));
      } else {
        addClaw(this.makeMesh(new THREE.ConeGeometry(0.026 * bulk, 0.15, 5), clawMat, [side * 0.02 - 0.045, -0.69, 0.18], [Math.PI / 2, 0, 0]));
        addClaw(this.makeMesh(new THREE.ConeGeometry(0.028 * bulk, 0.17, 5), clawMat, [side * 0.02, -0.69, 0.2], [Math.PI / 2, 0, 0]));
        addClaw(this.makeMesh(new THREE.ConeGeometry(0.026 * bulk, 0.15, 5), clawMat, [side * 0.02 + 0.045, -0.69, 0.18], [Math.PI / 2, 0, 0]));
      }
    }

    if (level >= 3) {
      const glow = this.createMat(ANIMAL_BY_ID[sp].accentColor, {
        emissive: ANIMAL_BY_ID[sp].accentColor,
        emissiveIntensity: 0.72,
        roughness: 0.25,
      });
      addSeg(this.makeMesh(new THREE.TorusGeometry(0.1, 0.018, 5, 10), glow, [side * 0.02, -0.52, -0.01], [Math.PI / 2, 0, 0], [1, 1, 1], false));
    }

    mount.add(root);
    return { root, segments, claws };
  }

  // ===========================================================================
  // 3. TORSO — SKIN/FUR/SCALE/PLATE TRANSFORMATION FOR ALL 24 SPECIES
  // ===========================================================================
  private buildTorsoForSpecies(
    socket: THREE.Group,
    torsoMaterial: THREE.MeshStandardMaterial,
    sp: SpeciesId,
    level: 1 | 2 | 3,
    preserveTorsoColor: boolean,
    hasAnyTail: boolean,
    hasAnyHead: boolean,
  ): { accents: THREE.Object3D[] } {
    const data = ANIMAL_BY_ID[sp];
    const accents: THREE.Object3D[] = [];
    const addAcc = (m: THREE.Object3D): void => {
      socket.add(m);
      accents.push(m);
    };

    if (!preserveTorsoColor) {
      torsoMaterial.color.setHex(data.color);
    }

    const lvScale = 1 + (level - 1) * 0.07;

    if (sp === 'rhino' || sp === 'turtle') {
      const stonePlate = this.createMat(sp === 'turtle' ? 0x556b52 : 0x9ca3af, {
        surface: 'stone',
        roughness: 0.82,
        bumpScale: 0.18,
      });
      const hornIvory = this.createMat(0xebe3d0, { roughness: 0.4 });
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.32 * lvScale, 8, 6), stonePlate, [0, 0.1, 0.06], [0, 0, 0], [1.08, 0.9, 0.85]));
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.22 * lvScale, 7, 6), stonePlate, [-0.33, 0.26, 0.02], [0, 0, 0.2], [1.1, 0.82, 0.96]));
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.22 * lvScale, 7, 6), stonePlate, [0.33, 0.26, 0.02], [0, 0, -0.2], [1.1, 0.82, 0.96]));
      if (sp === 'rhino') {
        addAcc(this.makeMesh(makeCurveTube([[-0.3, 0.34, 0.06], [-0.4, 0.52, 0.14], [-0.44, 0.68, 0.22]], 0.056, 7, 6), hornIvory, [0, 0, 0]));
        addAcc(this.makeMesh(makeCurveTube([[0.3, 0.34, 0.06], [0.4, 0.52, 0.14], [0.44, 0.68, 0.22]], 0.056, 7, 6), hornIvory, [0, 0, 0]));
      }
    } else if (sp === 'panther') {
      const violetSheen = this.createMat(0x7c3aed, { emissive: 0x6d28d9, emissiveIntensity: 0.42, roughness: 0.32 });
      addAcc(this.makeMesh(new THREE.ConeGeometry(0.075, 0.26, 6), violetSheen, [0, 0.28, -0.22], [-0.55, 0, 0]));
      addAcc(this.makeMesh(new THREE.ConeGeometry(0.065, 0.22, 6), violetSheen, [0, 0.04, -0.24], [-0.55, 0, 0]));
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.26, 8, 6), this.createMat(0x181a26, { surface: 'panther', roughness: 0.48 }), [0, 0.12, 0.05], [0, 0, 0], [1.05, 0.82, 0.72]));
    } else if (sp === 'frog') {
      const limeGlow = this.createMat(0xb7f25c, { emissive: 0x65a30d, emissiveIntensity: 0.26, roughness: 0.32 });
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.18 * lvScale, 7, 6), limeGlow, [0, 0.22, 0.18], [0, 0, 0], [1.18, 0.72, 0.62]));
    } else if (sp === 'rabbit') {
      const furLight = this.createMat(0xfaf5ec, { surface: 'fur', roughness: 0.88 });
      const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
      const innerPink = this.createMat(0xe8a5ad, { roughness: 0.72 });
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.24, 7, 6), furLight, [0, 0.1, 0.12], [0, 0, 0], [0.95, 0.95, 0.55]));
      if (!hasAnyTail) {
        addAcc(this.makeMesh(new THREE.SphereGeometry(0.16, 7, 6), furLight, [0, -0.28, -0.26]));
      }
      if (!hasAnyHead) {
        addAcc(this.makeMesh(new THREE.CapsuleGeometry(0.05, 0.42, 4, 7), furMain, [-0.12, 0.88, -0.06], [-0.26, 0, 0.22], [1, 1, 0.6]));
        addAcc(this.makeMesh(new THREE.CapsuleGeometry(0.028, 0.32, 3, 6), innerPink, [-0.12, 0.88, -0.035], [-0.26, 0, 0.22], [1, 1, 0.45], false));
        addAcc(this.makeMesh(new THREE.CapsuleGeometry(0.05, 0.42, 4, 7), furMain, [0.12, 0.88, -0.06], [-0.26, 0, -0.22], [1, 1, 0.6]));
        addAcc(this.makeMesh(new THREE.CapsuleGeometry(0.028, 0.32, 3, 6), innerPink, [0.12, 0.88, -0.035], [-0.26, 0, -0.22], [1, 1, 0.45], false));
      }
    } else {
      // Adaptive torso armor/fur/scales/carapace for any other species!
      const surface = getSurfaceForSpecies(sp);
      const mainMat = this.createMat(data.color, { surface, roughness: surface === 'scales' || surface === 'chitin' ? 0.38 : 0.84, bumpScale: 0.14 });
      const accentMat = this.createMat(data.accentColor, {
        surface,
        roughness: 0.68,
        emissive: sp === 'scorpion' || sp === 'cobra' ? 0x65a30d : sp === 'polar_bear' || sp === 'ice_eagle' ? 0x0284c7 : 0x000000,
        emissiveIntensity: sp === 'scorpion' || sp === 'cobra' || sp === 'polar_bear' ? 0.28 : 0,
      });
      // Broadened chest/pectoral plate or ruff + twin shoulder pauldrons
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.28 * lvScale, 8, 6), accentMat, [0, 0.14, 0.1], [0, 0, 0], [1.05, 0.82, 0.64]));
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.19 * lvScale, 7, 6), mainMat, [-0.31, 0.25, 0.01], [0, 0, 0.22], [1.1, 0.78, 0.94]));
      addAcc(this.makeMesh(new THREE.SphereGeometry(0.19 * lvScale, 7, 6), mainMat, [0.31, 0.25, 0.01], [0, 0, -0.22], [1.1, 0.78, 0.94]));
      if (data.tier >= 2) {
        addAcc(this.makeMesh(new THREE.ConeGeometry(0.065 * lvScale, 0.22 * lvScale, 5), accentMat, [-0.33, 0.38, -0.02], [0, 0, 0.38]));
        addAcc(this.makeMesh(new THREE.ConeGeometry(0.065 * lvScale, 0.22 * lvScale, 5), accentMat, [0.33, 0.38, -0.02], [0, 0, -0.38]));
      }
    }

    return { accents };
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
  // 4. HEAD — ALL 24 SPECIES (ICONIC FULL HEADS, ANTLERS, TUSKS, BEAKS, HOODS)
  // ===========================================================================
  private buildHeadForSpecies(
    socket: THREE.Group,
    sp: SpeciesId,
    level: 1 | 2 | 3,
  ): { root: THREE.Group; hornsAndEars: THREE.Object3D[]; eyeMats: THREE.MeshStandardMaterial[] } {
    const group = new THREE.Group();
    const lvScale = 1 + (level - 1) * 0.07;
    group.scale.setScalar(lvScale);
    const hornsAndEars: THREE.Object3D[] = [];
    const eyeMats: THREE.MeshStandardMaterial[] = [];

    if (sp === 'deer') {
      const antlerGroup = this.attachDeerAntlers(group, false);
      hornsAndEars.push(antlerGroup);
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    if (sp === 'boar') {
      const tuskGroup = this.attachBoarTusks(group, false);
      hornsAndEars.push(tuskGroup);
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    if (sp === 'rabbit') {
      const furMain = this.createMat(0xe7d6bd, { surface: 'fur', roughness: 0.86 });
      const innerPink = this.createMat(0xe8a5ad, { roughness: 0.72 });
      const earL = this.makeMesh(new THREE.CapsuleGeometry(0.056, 0.46, 4, 7), furMain, [-0.13, 0.18, -0.04], [-0.22, 0, 0.2], [1, 1, 0.6]);
      const earR = this.makeMesh(new THREE.CapsuleGeometry(0.056, 0.46, 4, 7), furMain, [0.13, 0.18, -0.04], [-0.22, 0, -0.2], [1, 1, 0.6]);
      group.add(
        earL,
        earR,
        this.makeMesh(new THREE.CapsuleGeometry(0.03, 0.34, 3, 6), innerPink, [-0.13, 0.18, -0.01], [-0.22, 0, 0.2], [1, 1, 0.45], false),
        this.makeMesh(new THREE.CapsuleGeometry(0.03, 0.34, 3, 6), innerPink, [0.13, 0.18, -0.01], [-0.22, 0, -0.2], [1, 1, 0.45], false),
      );
      hornsAndEars.push(earL, earR);
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    if (sp === 'lion') {
      const maneGold = this.createMat(0x9a4b1f, { surface: 'fur', roughness: 0.86, bumpScale: 0.12 });
      const maneDark = this.createMat(0x6b2f12, { surface: 'fur', roughness: 0.9, bumpScale: 0.12 });
      const furTawny = this.createMat(0xd99b38, { surface: 'fur', roughness: 0.8 });
      const darkNose = this.createMat(0x241812, { roughness: 0.32 });
      const eyeGold = this.createMat(0xfacc15, { emissive: 0xf59e0b, emissiveIntensity: 0.75, roughness: 0.2 });
      eyeMats.push(eyeGold);

      const mane1 = this.makeMesh(new THREE.SphereGeometry(0.38, 9, 7), maneGold, [0, -0.2, -0.05], [0, 0, 0], [1.18, 1.12, 0.78]);
      const mane2 = this.makeMesh(new THREE.SphereGeometry(0.34, 8, 7), maneDark, [0, -0.24, -0.13], [0, 0.4, 0], [1.24, 1.16, 0.72]);
      hornsAndEars.push(mane1, mane2);

      group.add(
        this.makeMesh(new THREE.CylinderGeometry(0.13, 0.16, 0.22, 8), furTawny, [0, -0.34, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.24, 8, 7), furTawny, [0, -0.18, 0.04], [0, 0, 0], [0.96, 0.96, 1.06]),
        mane1,
        mane2,
        this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.16, 4, 7), furTawny, [0, -0.22, 0.24], [Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), darkNose, [0, -0.19, 0.38]),
        this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGold, [-0.11, -0.12, 0.23], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.036, 6, 5), eyeGold, [0.11, -0.12, 0.23], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), furTawny, [-0.2, 0.06, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
        this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), furTawny, [0.2, 0.06, 0.04], [0, 0, 0], [1.0, 1.05, 0.65]),
      );
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    if (sp === 'hippo') {
      const skin = this.createMat(0x6e5f75, { surface: 'hide', roughness: 0.74, bumpScale: 0.14 });
      const inner = this.createMat(0xd4b8c7, { roughness: 0.62 });
      const tusk = this.createMat(0xf5f0e1, { roughness: 0.3 });
      const eyeMat = this.createMat(0xfacc15, { emissive: 0xca8a04, emissiveIntensity: 0.55, roughness: 0.22 });
      eyeMats.push(eyeMat);
      const tL = this.makeMesh(makeCurveTube([[-0.16, -0.28, 0.34], [-0.2, -0.17, 0.4], [-0.18, -0.06, 0.4]], 0.036, 6, 5), tusk, [0, 0, 0]);
      const tR = this.makeMesh(makeCurveTube([[0.16, -0.28, 0.34], [0.2, -0.17, 0.4], [0.18, -0.06, 0.4]], 0.036, 6, 5), tusk, [0, 0, 0]);
      hornsAndEars.push(tL, tR);
      group.add(
        this.makeMesh(new THREE.CylinderGeometry(0.16, 0.19, 0.24, 8), skin, [0, -0.34, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.25, 8, 7), skin, [0, -0.18, 0.02], [0, 0, 0], [1.06, 0.96, 1.08]),
        this.makeMesh(new THREE.CapsuleGeometry(0.16, 0.22, 4, 8), skin, [0, -0.24, 0.24], [0, 0, Math.PI / 2], [0.88, 1.0, 1.15]),
        this.makeMesh(new THREE.SphereGeometry(0.13, 7, 5), inner, [0, -0.3, 0.28], [0, 0, 0], [1.3, 0.34, 0.92]),
        tL,
        tR,
        this.makeMesh(new THREE.SphereGeometry(0.035, 6, 5), eyeMat, [-0.13, -0.09, 0.21], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.035, 6, 5), eyeMat, [0.13, -0.09, 0.21], [0, 0, 0], [1, 1, 1], false),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), skin, [-0.18, 0.04, -0.02]),
        this.makeMesh(new THREE.SphereGeometry(0.055, 6, 5), skin, [0.18, 0.04, -0.02]),
      );
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    if (sp === 'wolf' || sp === 'snow_wolf' || sp === 'fox' || sp === 'arctic_fox') {
      const data = ANIMAL_BY_ID[sp];
      const frosty = sp === 'snow_wolf' || sp === 'arctic_fox';
      const furMain = this.createMat(data.color, { surface: 'fur', roughness: 0.84 });
      const furLight = this.createMat(data.accentColor, { surface: 'fur', roughness: 0.86 });
      const darkNose = this.createMat(0x1e242c, { roughness: 0.32 });
      const fangWhite = this.createMat(frosty ? 0xe0f2fe : 0xf8fafc, { roughness: 0.28 });
      const eyeCol = frosty ? 0x38bdf8 : 0xf59e0b;
      const eyeGlow = this.createMat(eyeCol, { emissive: eyeCol, emissiveIntensity: 0.8, roughness: 0.22 });
      eyeMats.push(eyeGlow);

      const earL = this.makeMesh(new THREE.ConeGeometry(0.082, 0.28, 6), furMain, [-0.15, 0.09, -0.02], [-0.1, 0, 0.22]);
      const earR = this.makeMesh(new THREE.ConeGeometry(0.082, 0.28, 6), furMain, [0.15, 0.09, -0.02], [-0.1, 0, -0.22]);
      hornsAndEars.push(earL, earR);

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
        earL,
        earR,
        this.makeMesh(new THREE.SphereGeometry(0.24, 8, 6), furLight, [0, -0.33, -0.11], [0, 0, 0], [1.2, 0.72, 0.84]),
      );
      socket.add(group);
      return { root: group, hornsAndEars, eyeMats };
    }

    // All remaining species get rich species-authentic full beast heads (beaks, rhino horn, cobra hood, feline/bear/reptile heads)!
    const data = ANIMAL_BY_ID[sp];
    const surface = getSurfaceForSpecies(sp);
    const mainMat = this.createMat(data.color, { surface, roughness: surface === 'scales' || surface === 'chitin' ? 0.38 : 0.82, bumpScale: 0.12 });
    const accentMat = this.createMat(data.accentColor, { surface, roughness: 0.68 });
    const eyeHex =
      sp === 'panther' ? 0xa78bfa : sp === 'scorpion' || sp === 'cobra' ? 0x84ff3d : sp === 'ice_eagle' || sp === 'polar_bear' ? 0x38bdf8 : 0xfacc15;
    const eyeMat = this.createMat(eyeHex, { emissive: eyeHex, emissiveIntensity: 0.8, roughness: 0.2 });
    eyeMats.push(eyeMat);

    group.add(
      this.makeMesh(new THREE.CylinderGeometry(0.13, 0.16, 0.22, 8), mainMat, [0, -0.34, -0.02]),
      this.makeMesh(new THREE.SphereGeometry(0.235, 8, 7), mainMat, [0, -0.18, 0.03], [0, 0, 0], [1.0, 0.96, 1.08]),
      this.makeMesh(new THREE.SphereGeometry(0.038, 6, 5), eyeMat, [-0.115, -0.13, 0.22], [0, 0, 0], [1, 1, 1], false),
      this.makeMesh(new THREE.SphereGeometry(0.038, 6, 5), eyeMat, [0.115, -0.13, 0.22], [0, 0, 0], [1, 1, 1], false),
    );

    if (sp === 'eagle' || sp === 'owl' || sp === 'ice_eagle') {
      const beakMat = this.createMat(sp === 'ice_eagle' ? 0x38bdf8 : 0xf59e0b, { roughness: 0.32 });
      const beak = this.makeMesh(new THREE.ConeGeometry(0.082, 0.28, 6), beakMat, [0, -0.2, 0.32], [Math.PI * 0.56, 0, 0]);
      const crest = this.makeMesh(new THREE.ConeGeometry(0.1, 0.24, 6), accentMat, [0, 0.08, -0.08], [-0.45, 0, 0]);
      group.add(beak, crest);
      hornsAndEars.push(beak, crest);
    } else if (sp === 'rhino') {
      const hornMat = this.createMat(0xebe3d0, { roughness: 0.35 });
      const mainHorn = this.makeMesh(makeCurveTube([[0, -0.18, 0.28], [0, -0.02, 0.48], [0, 0.2, 0.56]], 0.068, 8, 6), hornMat, [0, 0, 0]);
      const subHorn = this.makeMesh(new THREE.ConeGeometry(0.048, 0.18, 6), hornMat, [0, -0.02, 0.24], [0.3, 0, 0]);
      group.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.13, 0.2, 4, 7), mainMat, [0, -0.22, 0.24], [Math.PI / 2, 0, 0]),
        mainHorn,
        subHorn,
      );
      hornsAndEars.push(mainHorn, subHorn);
    } else if (sp === 'cobra') {
      const hood = this.makeMesh(new THREE.SphereGeometry(0.38, 9, 7), mainMat, [0, -0.24, -0.06], [0, 0, 0], [1.25, 1.05, 0.28]);
      const hoodTrim = this.makeMesh(new THREE.TorusGeometry(0.32, 0.042, 6, 12), accentMat, [0, -0.24, -0.02], [0, 0, 0], [1.18, 0.96, 0.4]);
      const fangs = this.makeMesh(new THREE.ConeGeometry(0.026, 0.14, 5), this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.7 }), [-0.07, -0.32, 0.32], [Math.PI, 0, 0]);
      const fangs2 = this.makeMesh(new THREE.ConeGeometry(0.026, 0.14, 5), this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.7 }), [0.07, -0.32, 0.32], [Math.PI, 0, 0]);
      group.add(hood, hoodTrim, fangs, fangs2);
      hornsAndEars.push(hood, hoodTrim, fangs, fangs2);
    } else if (sp === 'crocodile' || sp === 'komodo') {
      const snout = this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.34, 4, 7), mainMat, [0, -0.22, 0.32], [Math.PI / 2, 0, 0], [1.15, 1, 0.72]);
      const ridge = this.makeMesh(new THREE.ConeGeometry(0.055, 0.16, 5), accentMat, [0, 0.05, -0.05], [-0.2, 0, 0]);
      group.add(snout, ridge);
      hornsAndEars.push(snout, ridge);
    } else if (sp === 'scorpion') {
      const mandL = this.makeMesh(makeCurveTube([[-0.1, -0.26, 0.24], [-0.16, -0.24, 0.38], [-0.06, -0.24, 0.44]], 0.032, 6, 5), accentMat, [0, 0, 0]);
      const mandR = this.makeMesh(makeCurveTube([[0.1, -0.26, 0.24], [0.16, -0.24, 0.38], [0.06, -0.24, 0.44]], 0.032, 6, 5), accentMat, [0, 0, 0]);
      const crest = this.makeMesh(new THREE.ConeGeometry(0.09, 0.2, 5), accentMat, [0, 0.06, -0.04], [-0.35, 0, 0]);
      group.add(mandL, mandR, crest);
      hornsAndEars.push(mandL, mandR, crest);
    } else {
      // Tiger, Panther, Bear, Polar Bear, Gorilla, Frog, Turtle
      const snout = this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.18, 4, 7), accentMat, [0, -0.22, 0.24], [Math.PI / 2, 0, 0]);
      const earL = this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), mainMat, [-0.19, 0.05, 0.02]);
      const earR = this.makeMesh(new THREE.SphereGeometry(0.075, 6, 5), mainMat, [0.19, 0.05, 0.02]);
      group.add(snout, earL, earR);
      hornsAndEars.push(snout, earL, earR);
    }

    socket.add(group);
    return { root: group, hornsAndEars, eyeMats };
  }

  private attachSecondaryFaceAccent(socket: THREE.Group, id: AnimalId): void {
    if (id === 'lion') {
      const maneGold = this.createMat(0x9a4b1f, { surface: 'fur', roughness: 0.86 });
      socket.add(this.makeMesh(new THREE.TorusGeometry(0.32, 0.085, 6, 12), maneGold, [0, -0.2, -0.08], [0, 0, 0], [1.08, 1.05, 0.75]));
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
      socket.add(this.makeMesh(new THREE.SphereGeometry(0.11, 6, 5), crest, [0, 0.04, -0.06], [0, 0, 0], [1.4, 0.55, 1.1]));
    }
  }

  private attachDeerAntlers(socket: THREE.Group, elevated: boolean): THREE.Group {
    const group = new THREE.Group();
    const antlerMat = this.createMat(0xe0cfa9, { surface: 'bark', roughness: 0.72, bumpScale: 0.1 });
    const yLift = elevated ? 0.14 : 0.02;
    const xSpread = elevated ? 0.18 : 0.11;

    for (const side of [-1, 1] as const) {
      const branch = new THREE.Group();
      branch.position.set(side * xSpread, yLift, -0.02);
      branch.add(
        this.makeMesh(makeCurveTube([[0, 0, 0], [side * 0.16, 0.28, -0.02], [side * 0.3, 0.62, 0.04], [side * 0.36, 0.84, 0.08]], 0.034, 8, 6), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.14, 0.26, 0], [side * 0.22, 0.38, 0.22]], 0.024, 5, 5), antlerMat, [0, 0, 0]),
        this.makeMesh(makeCurveTube([[side * 0.26, 0.48, 0.02], [side * 0.48, 0.56, -0.08]], 0.022, 5, 5), antlerMat, [0, 0, 0]),
      );
      group.add(branch);
    }
    socket.add(group);
    return group;
  }

  private attachBoarTusks(socket: THREE.Group, hasBeastFace: boolean): THREE.Group {
    const group = new THREE.Group();
    const tuskIvory = this.createMat(0xf4ead5, { roughness: 0.32 });
    const sideX = hasBeastFace ? 0.21 : 0.14;
    const frontZ = hasBeastFace ? 0.32 : 0.21;
    const baseY = -0.3;

    group.add(
      this.makeMesh(makeCurveTube([[-sideX * 0.72, baseY, frontZ - 0.04], [-sideX * 1.18, baseY + 0.1, frontZ + 0.06], [-sideX * 1.02, baseY + 0.26, frontZ + 0.08]], 0.034, 7, 5), tuskIvory, [0, 0, 0]),
      this.makeMesh(makeCurveTube([[sideX * 0.72, baseY, frontZ - 0.04], [sideX * 1.18, baseY + 0.1, frontZ + 0.06], [sideX * 1.02, baseY + 0.26, frontZ + 0.08]], 0.034, 7, 5), tuskIvory, [0, 0, 0]),
    );
    socket.add(group);
    return group;
  }

  // ===========================================================================
  // 5. BACK & TAIL — ALL 24 SPECIES (WINGS, SHELL, STINGER, TAILS, SPINES)
  // ===========================================================================
  private buildBackTailForSpecies(
    backSocket: THREE.Group,
    tailSocket: THREE.Group,
    sp: SpeciesId,
    level: 1 | 2 | 3,
    handles: ChimeraAnimHandles,
  ): {
    wingPivots: Array<[WingRigHandle, WingRigHandle]>;
    backParts: THREE.Object3D[];
    tailSegments: THREE.Object3D[];
  } {
    const wingPivots: Array<[WingRigHandle, WingRigHandle]> = [];
    const backParts: THREE.Object3D[] = [];
    const tailSegments: THREE.Object3D[] = [];
    const lvScale = 1 + (level - 1) * 0.07;

    if (sp === 'eagle' || sp === 'owl' || sp === 'ice_eagle') {
      const pair = this.buildPrimaryWings(backSocket, sp, false, []);
      pair[0].root.scale.setScalar(lvScale);
      pair[1].root.scale.setScalar(lvScale);
      handles.wings.push(pair);
      wingPivots.push(pair);
      return { wingPivots, backParts, tailSegments };
    }

    if (sp === 'turtle') {
      const shellGroup = this.attachTurtleShell(backSocket);
      shellGroup.scale.setScalar(lvScale);
      backParts.push(...shellGroup.children);
      return { wingPivots, backParts, tailSegments };
    }

    if (sp === 'scorpion') {
      const scorp = this.attachScorpionTail(tailSocket, false);
      scorp.pivot.scale.setScalar(lvScale);
      handles.scorpionTail = scorp.pivot;
      handles.scorpionMidPivot = scorp.midPivot;
      tailSegments.push(...scorp.pivot.children);
      return { wingPivots, backParts, tailSegments };
    }

    if (sp === 'crocodile' || sp === 'komodo' || sp === 'cobra' || sp === 'fox' || sp === 'arctic_fox') {
      const lowTail = this.buildPrimaryLowTail(tailSocket, sp, false, []);
      lowTail.pivot.scale.setScalar(lvScale);
      handles.swayTails.push(lowTail.pivot);
      handles.tailMidPivots.push(lowTail.midPivot);
      tailSegments.push(...lowTail.pivot.children);
      return { wingPivots, backParts, tailSegments };
    }

    // Adaptive back/tail organs for remaining species (lion/tiger/panther/wolf tail OR bear/rhino/gorilla dorsal spikes!)
    const data = ANIMAL_BY_ID[sp];
    const surface = getSurfaceForSpecies(sp);
    const mainMat = this.createMat(data.color, { surface, roughness: 0.78, bumpScale: 0.12 });
    const accentMat = this.createMat(data.accentColor, {
      surface,
      roughness: 0.6,
      emissive: sp === 'polar_bear' ? 0x0284c7 : sp === 'panther' ? 0x6d28d9 : 0x000000,
      emissiveIntensity: sp === 'polar_bear' || sp === 'panther' ? 0.38 : 0,
    });

    if (sp === 'lion' || sp === 'tiger' || sp === 'panther' || sp === 'wolf' || sp === 'snow_wolf') {
      const pivot = new THREE.Group();
      pivot.position.set(0, -0.06, -0.06);
      pivot.scale.setScalar(lvScale);
      const s1 = this.makeMesh(new THREE.CapsuleGeometry(0.08, 0.42, 4, 7), mainMat, [0, -0.04, -0.32], [Math.PI / 2 - 0.15, 0, 0]);
      const midPivot = new THREE.Group();
      midPivot.position.set(0, -0.06, -0.56);
      const s2 = this.makeMesh(new THREE.CapsuleGeometry(0.065, 0.44, 4, 7), mainMat, [0, -0.02, -0.22], [Math.PI / 2 + 0.12, 0, 0]);
      const tip = this.makeMesh(new THREE.SphereGeometry(0.11, 7, 6), accentMat, [0, 0.03, -0.58], [0, 0, 0], [0.95, 0.95, 1.45]);
      midPivot.add(s2, tip);
      pivot.add(s1, midPivot);
      tailSocket.add(pivot);
      handles.swayTails.push(pivot);
      handles.tailMidPivots.push(midPivot);
      tailSegments.push(s1, midPivot);
    } else {
      // Heavy brute dorsal bone/stone/ice spine ridge along back!
      const spineGroup = new THREE.Group();
      spineGroup.scale.setScalar(lvScale);
      for (let i = 0; i < 4; i++) {
        const yPos = 0.24 - i * 0.18;
        const size = (1 - i * 0.12) * 0.24;
        const spike = this.makeMesh(
          new THREE.ConeGeometry(size * 0.46, size * 1.45, 6),
          i % 2 === 0 ? accentMat : mainMat,
          [0, yPos, -0.22 - (i === 1 ? 0.04 : 0)],
          [-Math.PI * 0.44, 0, 0],
        );
        spineGroup.add(spike);
        backParts.push(spike);
      }
      backSocket.add(spineGroup);
    }

    return { wingPivots, backParts, tailSegments };
  }

  private attachTurtleShell(socket: THREE.Group): THREE.Group {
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
    return group;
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
  ): [WingRigHandle, WingRigHandle] {
    const variant: AvianWingVariant =
      primaryId === 'ice_eagle' ? 'ice_eagle' : primaryId === 'owl' ? 'owl' : 'eagle';
    const isIce = variant === 'ice_eagle' || secondaryWingIds.includes('ice_eagle');

    // Single shared feather PBR material using vertex colors from cached sculpted wing geometry (2 draw calls/wing!)
    const texFactory = TextureFactory.getInstance();
    const featherSet = texFactory.getSurfaceSet('feathers');
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      map: featherSet.map,
      bumpMap: featherSet.bumpMap,
      bumpScale: isIce ? 0.08 : 0.12,
      roughnessMap: featherSet.roughnessMap,
      roughness: isIce ? 0.3 : variant === 'owl' ? 0.82 : 0.74,
      metalness: isIce ? 0.16 : 0.04,
      emissive: isIce ? 0x0369a1 : 0x000000,
      emissiveIntensity: isIce ? 0.2 : 0,
      side: THREE.DoubleSide,
    });
    texFactory.registerMaterial(wingMat, featherSet.bumpMap, isIce ? 0.08 : 0.12);
    texFactory.applyCreatureRimLighting(wingMat);
    this.ownedMaterials.push(wingMat);

    // Wide scapula mounts (±0.44 when shell active, ±0.24 otherwise) angled cleanly backward-outward
    const rootX = hasTurtleShell ? 0.44 : 0.24;
    const rootZ = hasTurtleShell ? -0.22 : -0.09;

    const buildWing = (side: -1 | 1): WingRigHandle => {
      const geoPair = getSculptedAvianWingGeometries(variant, side);

      const root = new THREE.Group();
      root.position.set(side * rootX, 0.1, rootZ);

      // Shared cached BufferGeometry (intentionally NOT added to ownedGeometries so cache lives safely!)
      const innerMesh = new THREE.Mesh(geoPair.innerGeo, wingMat);
      innerMesh.castShadow = true;
      innerMesh.receiveShadow = true;
      root.add(innerMesh);

      const outer = new THREE.Group();
      outer.position.set(
        geoPair.wristOffset[0],
        geoPair.wristOffset[1],
        geoPair.wristOffset[2],
      );
      const outerMesh = new THREE.Mesh(geoPair.outerGeo, wingMat);
      outerMesh.castShadow = true;
      outerMesh.receiveShadow = true;
      outer.add(outerMesh);
      root.add(outer);

      socket.add(root);
      return { root, outer, side };
    };

    return [buildWing(-1), buildWing(1)];
  }

  private attachScorpionTail(
    socket: THREE.Group,
    hasTurtleShell: boolean,
  ): { pivot: THREE.Group; midPivot: THREE.Group } {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.04, hasTurtleShell ? -0.24 : -0.04);

    const chitinMain = this.createMat(0x5c2224, { surface: 'chitin', roughness: 0.34, metalness: 0.18, bumpScale: 0.12 });
    const chitinDark = this.createMat(0x3b1418, { surface: 'chitin', roughness: 0.3, metalness: 0.2, bumpScale: 0.12 });
    const accentOrange = this.createMat(0xe6882e, { surface: 'chitin', roughness: 0.32, metalness: 0.15 });
    const venomGlow = this.createMat(0x84ff3d, { emissive: 0x65f527, emissiveIntensity: 0.95, roughness: 0.2 });

    const midPivot = new THREE.Group();
    midPivot.position.set(0, 0.84, -0.38);
    midPivot.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.098, 0.36, 4, 7), chitinMain, [0, 0.22, 0.02], [0.35, 0, 0]),
      this.makeMesh(new THREE.CapsuleGeometry(0.092, 0.34, 4, 7), accentOrange, [0, 0.54, 0.28], [0.95, 0, 0]),
      this.makeMesh(new THREE.SphereGeometry(0.14, 8, 6), accentOrange, [0, 0.7, 0.64], [0, 0, 0], [0.95, 0.95, 1.18]),
      this.makeMesh(new THREE.ConeGeometry(0.068, 0.34, 6), venomGlow, [0, 0.64, 0.88], [Math.PI / 2 + 0.35, 0, 0]),
    );

    // Segmented sequential pieces with midPivot so tail curls smoothly inward during 360° dodge-roll!
    pivot.add(
      this.makeMesh(new THREE.CapsuleGeometry(0.11, 0.32, 4, 7), chitinMain, [0, 0.2, -0.18], [-0.72, 0, 0]),
      this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.36, 4, 7), chitinDark, [0, 0.62, -0.4], [-0.25, 0, 0]),
      midPivot,
    );
    socket.add(pivot);
    return { pivot, midPivot };
  }

  private buildPrimaryLowTail(
    socket: THREE.Group,
    primaryId: AnimalId,
    hasScorpion: boolean,
    secondaryTailIds: readonly AnimalId[],
  ): { pivot: THREE.Group; midPivot: THREE.Group } {
    const pivot = new THREE.Group();
    pivot.position.set(0, hasScorpion ? -0.18 : -0.06, hasScorpion ? -0.14 : -0.06);
    const midPivot = new THREE.Group();

    if (primaryId === 'crocodile') {
      const olive = this.createMat(0x3b5c36, { surface: 'scales', roughness: 0.46, bumpScale: 0.14 });
      const ridge = this.createMat(0x243b22, { surface: 'scales', roughness: 0.52, bumpScale: 0.14 });
      midPivot.position.set(0, -0.06, -0.62);
      midPivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.135, 1.22, 7), ridge, [0, -0.03, -0.6], [-Math.PI / 2, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.052, 0.14, 6), ridge, [0, 0.12, -0.22]),
      );
      pivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.145, 0.52, 4, 8), olive, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.1, 1.0, 0.72]),
        this.makeMesh(new THREE.ConeGeometry(0.06, 0.16, 6), ridge, [0, 0.12, -0.38]),
        midPivot,
      );
    } else if (primaryId === 'komodo') {
      const scale = this.createMat(0x5d5743, { surface: 'scales', roughness: 0.5, bumpScale: 0.15 });
      const crest = this.createMat(0xd97706, { roughness: 0.45 });
      midPivot.position.set(0, -0.06, -0.6);
      midPivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.145, 1.06, 7), scale, [0, -0.04, -0.54], [-Math.PI / 2 + 0.06, 0, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.052, 0.15, 6), crest, [0, 0.12, -0.18]),
      );
      pivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.14, 0.54, 4, 8), scale, [0, -0.04, -0.34], [Math.PI / 2, 0, 0], [1.05, 1.0, 0.82]),
        this.makeMesh(new THREE.ConeGeometry(0.06, 0.18, 6), crest, [0, 0.13, -0.34]),
        midPivot,
      );
    } else if (primaryId === 'cobra') {
      const scaleGreen = this.createMat(0x265c3a, { surface: 'scales', roughness: 0.4, bumpScale: 0.14 });
      const stripeNeon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.35, roughness: 0.35 });
      midPivot.position.set(0, -0.13, -0.6);
      midPivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.09, 0.5, 4, 7), scaleGreen, [-0.04, -0.04, -0.28], [Math.PI / 2 + 0.1, -0.18, 0]),
        this.makeMesh(new THREE.ConeGeometry(0.085, 0.52, 6), scaleGreen, [0.03, -0.1, -0.88], [-Math.PI / 2, 0.12, 0]),
      );
      pivot.add(
        this.makeMesh(new THREE.CapsuleGeometry(0.105, 0.44, 4, 7), scaleGreen, [0.04, -0.06, -0.32], [Math.PI / 2 + 0.12, 0.15, 0]),
        this.makeMesh(new THREE.TorusGeometry(0.108, 0.02, 5, 10), stripeNeon, [0.04, -0.12, -0.56], [0, 0.2, 0], [1, 1, 1], false),
        midPivot,
      );
    } else {
      const frosty = primaryId === 'arctic_fox';
      const fur = this.createMat(frosty ? 0xeef6fc : 0xd96827, { surface: 'fur', roughness: 0.84, bumpScale: 0.1 });
      const tip = this.createMat(frosty ? 0x7dd3fc : 0xfaf0e6, {
        surface: 'fur',
        roughness: 0.72,
        emissive: frosty ? 0x0284c7 : 0x000000,
        emissiveIntensity: frosty ? 0.25 : 0,
      });
      midPivot.position.set(0, 0.03, -0.56);
      midPivot.add(
        this.makeMesh(new THREE.ConeGeometry(0.16, 0.44, 7), tip, [0, 0.01, -0.24], [-Math.PI / 2 + 0.1, 0, 0]),
      );
      pivot.add(
        this.makeMesh(new THREE.SphereGeometry(0.21, 8, 7), fur, [0, 0.02, -0.34], [0.1, 0, 0], [0.95, 0.9, 1.72]),
        midPivot,
      );
    }

    for (const sec of secondaryTailIds) {
      if (sec === 'cobra') {
        const neon = this.createMat(0x84cc16, { emissive: 0x65a30d, emissiveIntensity: 0.45, roughness: 0.3 });
        pivot.add(this.makeMesh(new THREE.TorusGeometry(0.125, 0.022, 5, 10), neon, [0, -0.05, -0.55], [0, 0, 0], [1, 1, 1], false));
      } else if (sec === 'arctic_fox') {
        const frost = this.createMat(0x7dd3fc, { emissive: 0x0284c7, emissiveIntensity: 0.4, roughness: 0.28 });
        midPivot.add(this.makeMesh(new THREE.ConeGeometry(0.11, 0.32, 6), frost, [0, 0, -0.55], [-Math.PI / 2, 0, 0]));
      } else if (sec === 'crocodile' || sec === 'komodo') {
        const fin = this.createMat(sec === 'komodo' ? 0xd97706 : 0x243b22, { surface: 'scales', roughness: 0.5 });
        pivot.add(this.makeMesh(new THREE.ConeGeometry(0.055, 0.18, 5), fin, [0, 0.14, -0.45]));
        midPivot.add(this.makeMesh(new THREE.ConeGeometry(0.045, 0.15, 5), fin, [0, 0.16, -0.2]));
      }
    }

    socket.add(pivot);
    return { pivot, midPivot };
  }
}

export { TMP_VEC };
