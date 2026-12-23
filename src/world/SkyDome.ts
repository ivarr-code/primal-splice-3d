import * as THREE from 'three';
import type { GraphicsMode } from '../core/EventBus';

interface CloudSlot {
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  rotY: number;
  speed: number;
}

const CLOUD_COUNT = 16;
const CLOUD_WRAP_RADIUS = 310;

const SKY_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uZenithColor;
uniform vec3 uMidColor;
uniform vec3 uHorizonColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uNightFactor;
uniform float uStormFactor;
uniform float uTime;

varying vec3 vWorldDir;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = clamp(dir.y, -0.25, 1.0);

  // Smooth Rayleigh-inspired 3-band atmospheric vertical gradient
  float lowBlend = smoothstep(-0.04, 0.24, h);
  float highBlend = smoothstep(0.16, 0.82, h);
  vec3 col = mix(uHorizonColor, uMidColor, lowBlend);
  col = mix(col, uZenithColor, highBlend);

  // Subtle warm atmospheric Mie scatter around the Sun / cool glow around the Moon
  vec3 sunDir = normalize(uSunDir);
  float sunDot = max(dot(dir, sunDir), 0.0);
  float skyClear = 1.0 - uStormFactor * 0.82;

  float halo = pow(sunDot, mix(10.0, 24.0, uNightFactor)) * mix(0.46, 0.22, uNightFactor) * skyClear;
  float discEdge = mix(0.9968, 0.9978, uNightFactor);
  float disc = smoothstep(discEdge - 0.0018, discEdge + 0.0008, sunDot) * skyClear;

  col += uSunColor * (halo + disc * mix(1.35, 0.95, uNightFactor));

  // Lightweight procedural twinkling starfield on upper night dome (0 extra draw calls)
  if (uNightFactor > 0.04 && h > 0.05) {
    vec3 starCell = floor(dir * 135.0);
    float rnd = hash31(starCell);
    if (rnd > 0.992) {
      float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + rnd * 90.0);
      float starMask = smoothstep(0.05, 0.34, h) * uNightFactor * (1.0 - uStormFactor * 0.9);
      col += vec3(0.84, 0.91, 1.0) * (twinkle * starMask * 0.95);
    }
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

function createCloudClusterGeometry(): THREE.BufferGeometry {
  const puffs: Array<{ pos: [number, number, number]; scale: [number, number, number] }> = [
    { pos: [0, 0, 0], scale: [1.55, 0.62, 1.05] },
    { pos: [-1.15, -0.1, 0.2], scale: [1.05, 0.48, 0.85] },
    { pos: [1.18, -0.12, -0.15], scale: [1.1, 0.5, 0.88] },
    { pos: [0.22, 0.28, -0.12], scale: [0.92, 0.48, 0.78] },
  ];

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vOffset = 0;

  const baseSphere = new THREE.SphereGeometry(4.2, 7, 5);
  const posAttr = baseSphere.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = baseSphere.getAttribute('normal') as THREE.BufferAttribute;
  const idxAttr = baseSphere.getIndex()!;
  const tmpV = new THREE.Vector3();
  const tmpN = new THREE.Vector3();

  for (const puff of puffs) {
    for (let i = 0; i < posAttr.count; i++) {
      tmpV.fromBufferAttribute(posAttr, i);
      tmpV.x = tmpV.x * puff.scale[0] + puff.pos[0] * 3.8;
      tmpV.y = tmpV.y * puff.scale[1] + puff.pos[1] * 3.8;
      tmpV.z = tmpV.z * puff.scale[2] + puff.pos[2] * 3.8;
      positions.push(tmpV.x, tmpV.y, tmpV.z);

      tmpN.fromBufferAttribute(normAttr, i);
      tmpN.x /= puff.scale[0];
      tmpN.y /= puff.scale[1];
      tmpN.z /= puff.scale[2];
      tmpN.normalize();
      normals.push(tmpN.x, tmpN.y, tmpN.z);
    }
    for (let i = 0; i < idxAttr.count; i++) {
      indices.push(idxAttr.getX(i) + vOffset);
    }
    vOffset += posAttr.count;
  }

  baseSphere.dispose();
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setIndex(indices);
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Atmospheric Rayleigh Sky Dome + synchronized Sun/Moon disc + 1-draw-call drifting soft clouds.
 * Keeps mobile fill-rate light (only 2 draw calls total) while matching horizon fog seamlessly.
 */
export class SkyDome {
  private readonly domeGeo: THREE.SphereGeometry;
  private readonly domeMat: THREE.ShaderMaterial;
  private readonly domeMesh: THREE.Mesh;

  private readonly cloudGeo: THREE.BufferGeometry;
  private readonly cloudMat: THREE.MeshBasicMaterial;
  private readonly cloudMesh: THREE.InstancedMesh;
  private readonly clouds: CloudSlot[] = [];
  private readonly dummy = new THREE.Object3D();

  private readonly tmpCloudCol = new THREE.Color();
  private readonly stormCloudCol = new THREE.Color(0x526170);
  private readonly nightCloudCol = new THREE.Color(0x1f2d47);

  readonly uniforms = {
    uZenithColor: { value: new THREE.Color(0x3a8ee0) },
    uMidColor: { value: new THREE.Color(0x7cc4f0) },
    uHorizonColor: { value: new THREE.Color(0xd2eefc) },
    uSunDir: { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() },
    uSunColor: { value: new THREE.Color(0xfff5d6) },
    uNightFactor: { value: 0 },
    uStormFactor: { value: 0 },
    uTime: { value: 0 },
  };

  constructor(private readonly scene: THREE.Scene) {
    this.domeGeo = new THREE.SphereGeometry(560, 20, 14);
    this.domeMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      uniforms: this.uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });

    this.domeMesh = new THREE.Mesh(this.domeGeo, this.domeMat);
    this.domeMesh.name = 'atmospheric_sky_dome';
    this.domeMesh.frustumCulled = false;
    this.domeMesh.renderOrder = -10;
    this.scene.add(this.domeMesh);

    // 16 layered soft drifting clouds rendered in 1 single InstancedMesh draw call
    this.cloudGeo = createCloudClusterGeometry();
    this.cloudMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.76,
      depthWrite: false,
      fog: true,
    });
    this.cloudMesh = new THREE.InstancedMesh(this.cloudGeo, this.cloudMat, CLOUD_COUNT);
    this.cloudMesh.name = 'sky_clouds';
    this.cloudMesh.castShadow = false;
    this.cloudMesh.receiveShadow = false;
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.renderOrder = -5;

    for (let i = 0; i < CLOUD_COUNT; i++) {
      const angle = (i / CLOUD_COUNT) * Math.PI * 2 + (i % 3) * 0.37;
      const dist = 65 + ((i * 53) % 210);
      this.clouds.push({
        x: Math.cos(angle) * dist,
        y: 74 + (i % 5) * 6.5,
        z: Math.sin(angle) * dist,
        scaleX: 1.0 + (i % 4) * 0.32,
        scaleY: 0.78 + (i % 3) * 0.14,
        scaleZ: 0.9 + ((i + 1) % 3) * 0.28,
        rotY: (i * 1.1) % (Math.PI * 2),
        speed: 1.8 + (i % 4) * 0.75,
      });
    }
    this.syncCloudMatrices();
    this.scene.add(this.cloudMesh);
  }

  setGraphicsMode(mode: GraphicsMode): void {
    this.cloudMesh.count = mode === 'high' ? CLOUD_COUNT : mode === 'normal' ? 12 : 6;
  }

  update(
    dt: number,
    anchorPos: THREE.Vector3,
    params: {
      zenithColor: THREE.Color;
      midColor: THREE.Color;
      horizonColor: THREE.Color;
      sunDir: THREE.Vector3;
      sunColor: THREE.Color;
      nightFactor: number;
      stormFactor: number;
    },
  ): void {
    this.uniforms.uTime.value += dt;
    this.uniforms.uZenithColor.value.copy(params.zenithColor);
    this.uniforms.uMidColor.value.copy(params.midColor);
    this.uniforms.uHorizonColor.value.copy(params.horizonColor);
    this.uniforms.uSunDir.value.copy(params.sunDir).normalize();
    this.uniforms.uSunColor.value.copy(params.sunColor);
    this.uniforms.uNightFactor.value = params.nightFactor;
    this.uniforms.uStormFactor.value = params.stormFactor;

    // Keep dome centered around player so horizon never shifts as player crosses the island
    this.domeMesh.position.set(anchorPos.x, 0, anchorPos.z);

    // Drift clouds gently across sky with faster wind during storms
    const windMult = 1.0 + params.stormFactor * 2.1;
    for (let i = 0; i < this.cloudMesh.count; i++) {
      const c = this.clouds[i];
      c.x += c.speed * windMult * dt;
      c.z += c.speed * 0.35 * windMult * dt;
      if (c.x > CLOUD_WRAP_RADIUS) c.x -= CLOUD_WRAP_RADIUS * 2;
      if (c.z > CLOUD_WRAP_RADIUS) c.z -= CLOUD_WRAP_RADIUS * 2;
    }
    this.syncCloudMatrices();

    // Blend cloud color smoothly across day -> sunset/dawn -> night -> storm
    this.tmpCloudCol.setHex(0xffffff).lerp(params.horizonColor, 0.25);
    this.tmpCloudCol.lerp(this.nightCloudCol, params.nightFactor * 0.85);
    this.tmpCloudCol.lerp(this.stormCloudCol, params.stormFactor * 0.72);
    this.cloudMat.color.copy(this.tmpCloudCol);
    this.cloudMat.opacity = (0.74 - params.nightFactor * 0.38) + params.stormFactor * 0.14;
  }

  dispose(): void {
    this.scene.remove(this.domeMesh);
    this.scene.remove(this.cloudMesh);
    this.domeGeo.dispose();
    this.domeMat.dispose();
    this.cloudGeo.dispose();
    this.cloudMat.dispose();
  }

  private syncCloudMatrices(): void {
    for (let i = 0; i < this.cloudMesh.count; i++) {
      const c = this.clouds[i];
      this.dummy.position.set(c.x, c.y, c.z);
      this.dummy.rotation.set(0, c.rotY, 0);
      this.dummy.scale.set(c.scaleX, c.scaleY, c.scaleZ);
      this.dummy.updateMatrix();
      this.cloudMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.cloudMesh.instanceMatrix.needsUpdate = true;
  }
}
