import { PLAYABLE_RADIUS } from '../data/biomes';

export interface CircleCollider {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly tag: string;
}

export interface Position2D {
  x: number;
  z: number;
}

/**
 * Centralized 2D circle collision registry backed by a uniform spatial hash grid.
 * Supports smooth sliding push-out resolution and playable island boundary clamping.
 */
export class CollisionRegistry {
  private readonly cellSize: number;
  private readonly grid = new Map<string, CircleCollider[]>();
  private readonly colliders: CircleCollider[] = [];
  private readonly queryVisited = new Set<number>();
  private nextId = 1;

  constructor(cellSize = 8) {
    this.cellSize = cellSize;
  }

  registerCircle(x: number, z: number, radius: number, tag = 'prop'): CircleCollider {
    const collider: CircleCollider = {
      id: this.nextId++,
      x,
      z,
      radius,
      tag,
    };
    this.colliders.push(collider);

    const minCx = Math.floor((x - radius) / this.cellSize);
    const maxCx = Math.floor((x + radius) / this.cellSize);
    const minCz = Math.floor((z - radius) / this.cellSize);
    const maxCz = Math.floor((z + radius) / this.cellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = `${cx},${cz}`;
        let bucket = this.grid.get(key);
        if (!bucket) {
          bucket = [];
          this.grid.set(key, bucket);
        }
        bucket.push(collider);
      }
    }

    return collider;
  }

  /** Checks whether a circle overlaps any registered collider (useful for prop placement). */
  hasOverlap(x: number, z: number, radius: number, padding = 0): boolean {
    const searchRadius = radius + padding;
    const minCx = Math.floor((x - searchRadius) / this.cellSize);
    const maxCx = Math.floor((x + searchRadius) / this.cellSize);
    const minCz = Math.floor((z - searchRadius) / this.cellSize);
    const maxCz = Math.floor((z + searchRadius) / this.cellSize);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.grid.get(`${cx},${cz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          const minDist = searchRadius + c.radius;
          const dx = x - c.x;
          const dz = z - c.z;
          if (dx * dx + dz * dz < minDist * minDist) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Resolves 2D circle-vs-circle collisions using iterative sliding push-out,
   * and keeps the entity inside the playable shoreline radius.
   */
  resolveCircle(
    x: number,
    z: number,
    entityRadius: number,
    out: Position2D = { x: 0, z: 0 },
  ): Position2D {
    let rx = x;
    let rz = z;
    const maxBoundary = PLAYABLE_RADIUS - entityRadius;

    for (let iter = 0; iter < 3; iter++) {
      this.queryVisited.clear();

      const minCx = Math.floor((rx - entityRadius - 2) / this.cellSize);
      const maxCx = Math.floor((rx + entityRadius + 2) / this.cellSize);
      const minCz = Math.floor((rz - entityRadius - 2) / this.cellSize);
      const maxCz = Math.floor((rz + entityRadius + 2) / this.cellSize);

      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = this.grid.get(`${cx},${cz}`);
          if (!bucket) continue;

          for (let i = 0; i < bucket.length; i++) {
            const c = bucket[i];
            if (this.queryVisited.has(c.id)) continue;
            this.queryVisited.add(c.id);

            const dx = rx - c.x;
            const dz = rz - c.z;
            const minDist = entityRadius + c.radius;
            const distSq = dx * dx + dz * dz;

            if (distSq < minDist * minDist) {
              const dist = Math.sqrt(distSq);
              if (dist > 1e-5) {
                const push = minDist - dist;
                rx += (dx / dist) * push;
                rz += (dz / dist) * push;
              } else {
                rx += minDist;
              }
            }
          }
        }
      }

      // Clamp smoothly to the circular shoreline boundary
      const radialDistSq = rx * rx + rz * rz;
      if (radialDistSq > maxBoundary * maxBoundary) {
        const radialDist = Math.sqrt(radialDistSq);
        rx = (rx / radialDist) * maxBoundary;
        rz = (rz / radialDist) * maxBoundary;
      }
    }

    out.x = rx;
    out.z = rz;
    return out;
  }

  getColliderCount(): number {
    return this.colliders.length;
  }

  clear(): void {
    this.grid.clear();
    this.colliders.length = 0;
    this.nextId = 1;
  }
}
