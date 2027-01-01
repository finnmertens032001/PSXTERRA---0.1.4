/**
 * Pure shoreline-preserving adaptive chunk mesh builder (ZERO Three.js or DOM imports).
 * - Dry coarse cells stay low-poly for 60 FPS on Intel HD 4400.
 * - Any coarse cell touching water or its bank margin subdivides to exact 4 m resolution
 *   matching data.heights, so lower LODs (1 & 2) never cover water or expose its underside.
 * - Boundary edges between detailed and coarse dry cells linearly match the coarse edge
 *   to prevent cracks/T-junctions.
 * - Optional downward chunk-border skirts seal any remaining seams between differing LODs.
 */

import { sampleHeightfieldWorld } from './heightfield';
import type { WaterTile, WaterTileMeta } from './mapTypes';
import { sampleWaterTilesWithMargin, WATER_EDGE_TUCK_M } from './waterTiles';

export interface AdaptiveChunkGeometryData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  triangles: number;
  detailedCellCount: number;
}

export interface AdaptiveChunkOptions {
  heights: Float32Array;
  gridSize: number;
  worldSizeM: number;
  minX: number;
  minZ: number;
  chunkSizeM: number;
  coarseSeg: number;
  waterTileMeta?: WaterTileMeta;
  waterTileMap?: Map<number, WaterTile>;
  /** Target fine cell spacing for wet/shoreline cells (default 4 m). */
  fineStepM?: number;
  /** Vertical downward skirt depth at chunk edges (0 disables skirts). */
  skirtDepthM?: number;
  /**
   * Max allowed vertical deviation (m) between a coarse quad's bilinear corner plane
   * and the underlying heightfield before subdividing to preserve cliffs/gorges/ridges.
   * Defaults to 1.25 m. Set <= 0 to disable relief-based subdivision.
   */
  reliefErrorM?: number;
  /** Minimum cell size (m) for dry relief-based subdivision (default = fineStepM). */
  reliefMinStepM?: number;
}

/**
 * Checks if a cell `[x0, x0+cellM] × [z0, z0+cellM]` deviates from the bilinear surface
 * of its 4 corners by more than `errorThresholdM`, catching steep cliff walls, narrow
 * gorges, sharp ridge crests, and ravines while keeping flat/gently sloped cells coarse.
 */
function cellExceedsReliefError(
  heights: Float32Array,
  gridSize: number,
  worldSizeM: number,
  x0: number,
  z0: number,
  cellM: number,
  errorThresholdM: number,
  sampleStepM: number,
): boolean {
  const x1 = x0 + cellM;
  const z1 = z0 + cellM;
  const h00 = sampleHeightfieldWorld(heights, gridSize, worldSizeM, x0, z0);
  const h10 = sampleHeightfieldWorld(heights, gridSize, worldSizeM, x1, z0);
  const h01 = sampleHeightfieldWorld(heights, gridSize, worldSizeM, x0, z1);
  const h11 = sampleHeightfieldWorld(heights, gridSize, worldSizeM, x1, z1);

  // Fast midpoint checks catch ridges, cliff breaks, and narrow valleys immediately
  const hC = sampleHeightfieldWorld(heights, gridSize, worldSizeM, x0 + cellM * 0.5, z0 + cellM * 0.5);
  const linC = 0.25 * (h00 + h10 + h01 + h11);
  if (Math.abs(hC - linC) > errorThresholdM) return true;

  const steps = Math.min(4, Math.max(2, Math.round(cellM / Math.max(2, sampleStepM))));
  for (let iz = 0; iz <= steps; iz++) {
    const v = iz / steps;
    const wz = z0 + v * cellM;
    const hL = h00 + (h01 - h00) * v;
    const hR = h10 + (h11 - h10) * v;
    for (let ix = 0; ix <= steps; ix++) {
      // Skip the 4 corners (exact error 0) and exact center (already tested above)
      if ((ix === 0 || ix === steps) && (iz === 0 || iz === steps)) continue;
      if (steps % 2 === 0 && ix * 2 === steps && iz * 2 === steps) continue;
      const u = ix / steps;
      const wx = x0 + u * cellM;
      const lin = hL + (hR - hL) * u;
      const h = sampleHeightfieldWorld(heights, gridSize, worldSizeM, wx, wz);
      if (Math.abs(h - lin) > errorThresholdM) return true;
    }
  }
  return false;
}

/**
 * Checks if a cell `[x0, x0+cellM] × [z0, z0+cellM]` intersects the water shoreline band.
 * Deep flat submerged interiors (`d < -marginM`) stay coarse so wide rivers stay fast (60 FPS).
 */
function cellTouchesShoreline(
  x0: number,
  z0: number,
  cellM: number,
  marginM: number,
  meta: WaterTileMeta,
  tileMap: Map<number, WaterTile>,
): boolean {
  const step = Math.min(4, cellM);
  const steps = Math.max(1, Math.ceil(cellM / step));
  let sawNeg = false;
  let sawPos = false;
  for (let iz = 0; iz <= steps; iz++) {
    const wz = z0 + (iz / steps) * cellM;
    for (let ix = 0; ix <= steps; ix++) {
      const wx = x0 + (ix / steps) * cellM;
      const d = sampleWaterTilesWithMargin(meta, tileMap, wx, wz, marginM);
      if (Math.abs(d) <= marginM) return true;
      if (d < 0) sawNeg = true;
      else sawPos = true;
      if (sawNeg && sawPos) return true;
    }
  }
  return false;
}

interface QuadLeaf {
  fx: number;
  fz: number;
  s: number;
}

export function buildAdaptiveChunkGeometry(opts: AdaptiveChunkOptions): AdaptiveChunkGeometryData {
  const {
    heights,
    gridSize,
    worldSizeM,
    minX,
    minZ,
    chunkSizeM,
    coarseSeg,
    waterTileMeta,
    waterTileMap,
  } = opts;
  const fineStepM = opts.fineStepM ?? 4;
  const skirtDepthM = opts.skirtDepthM ?? 12;
  const reliefErrorM = opts.reliefErrorM ?? 1.25;
  const reliefMinStepM = Math.max(fineStepM, opts.reliefMinStepM ?? fineStepM);
  const cellM = chunkSizeM / coarseSeg;
  const hasWaterTiles = !!(waterTileMeta && waterTileMap && waterTileMap.size > 0);
  const hasReliefRefine = reliefErrorM > 0;
  const rawSub =
    hasWaterTiles || hasReliefRefine
      ? Math.max(1, Math.round(cellM / fineStepM))
      : 1;
  // Snap subdivision factor to a power of two so quadtree splits hit exact integer coordinates
  let sub = 1;
  while (sub * 2 <= rawSub) sub *= 2;
  const fineGridSeg = coarseSeg * sub;
  const strideFine = fineGridSeg + 1;
  const unitM = chunkSizeM / fineGridSeg;
  // Exact shoreline band around sdf = 0 (covers tucked iso edge WATER_EDGE_TUCK_M with safety pad)
  const marginM = WATER_EDGE_TUCK_M + Math.max(1.5, unitM * 0.45);
  const reliefMinS = Math.max(1, Math.round(reliefMinStepM / unitM));

  const leaves: QuadLeaf[] = [];
  let detailedCellCount = 0;
  const hasTiles = hasWaterTiles && sub > 1;
  const hasRelief = hasReliefRefine && sub > 1;

  const subdivide = (fx: number, fz: number, s: number) => {
    if (s > 1) {
      const x0 = minX + fx * unitM;
      const z0 = minZ + fz * unitM;
      const curCellM = s * unitM;
      const needWaterSplit =
        hasTiles &&
        waterTileMeta &&
        waterTileMap &&
        cellTouchesShoreline(x0, z0, curCellM, marginM, waterTileMeta, waterTileMap);
      const needReliefSplit =
        !needWaterSplit &&
        hasRelief &&
        s > reliefMinS &&
        cellExceedsReliefError(heights, gridSize, worldSizeM, x0, z0, curCellM, reliefErrorM, fineStepM);
      if (needWaterSplit || needReliefSplit) {
        const h = s >> 1;
        subdivide(fx, fz, h);
        subdivide(fx + h, fz, h);
        subdivide(fx, fz + h, h);
        subdivide(fx + h, fz + h, h);
        return;
      }
    }
    leaves.push({ fx, fz, s });
    if (s < sub) detailedCellCount++;
  };

  for (let cz = 0; cz < coarseSeg; cz++) {
    for (let cx = 0; cx < coarseSeg; cx++) {
      subdivide(cx * sub, cz * sub, sub);
    }
  }

  // Mark every leaf corner vertex so coarser neighbors stitch to every finer shared edge vertex
  const isCorner = new Uint8Array(strideFine * strideFine);
  for (let i = 0; i < leaves.length; i++) {
    const l = leaves[i];
    isCorner[l.fz * strideFine + l.fx] = 1;
    isCorner[l.fz * strideFine + (l.fx + l.s)] = 1;
    isCorner[(l.fz + l.s) * strideFine + l.fx] = 1;
    isCorner[(l.fz + l.s) * strideFine + (l.fx + l.s)] = 1;
  }

  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];
  const vCache = new Map<number, number>();
  const eps = Math.max(4, Math.min(cellM, fineStepM));

  const getHeight = (wx: number, wz: number) =>
    sampleHeightfieldWorld(heights, gridSize, worldSizeM, wx, wz);

  const emitVertex = (fx: number, fz: number, hOverride?: number): number => {
    const wx = minX + fx * unitM;
    const wz = minZ + fz * unitM;
    const h = hOverride ?? getHeight(wx, wz);
    const id = pos.length / 3;
    pos.push(wx, h, wz);

    const hL = getHeight(wx - eps, wz);
    const hR = getHeight(wx + eps, wz);
    const hU = getHeight(wx, wz - eps);
    const hD = getHeight(wx, wz + eps);
    const nx = hL - hR;
    const ny = 2 * eps;
    const nz = hU - hD;
    const inv = 1 / Math.max(1e-6, Math.hypot(nx, ny, nz));
    norm.push(nx * inv, ny * inv, nz * inv);
    return id;
  };

  const getCachedVertex = (fx: number, fz: number): number => {
    const key = fz * strideFine + fx;
    const existing = vCache.get(key);
    if (existing !== undefined) return existing;
    const id = emitVertex(fx, fz);
    vCache.set(key, id);
    return id;
  };

  const loopIds: number[] = [];
  for (let i = 0; i < leaves.length; i++) {
    const { fx, fz, s } = leaves[i];
    if (s === 1) {
      const i00 = getCachedVertex(fx, fz);
      const i10 = getCachedVertex(fx + 1, fz);
      const i01 = getCachedVertex(fx, fz + 1);
      const i11 = getCachedVertex(fx + 1, fz + 1);
      idx.push(i00, i01, i10, i10, i01, i11);
      continue;
    }

    // Collect CCW boundary vertices (N->W->S->E order yields +Y upward normals)
    loopIds.length = 0;
    // Top edge: (fx+s, fz) -> (fx, fz)
    for (let x = fx + s; x > fx; x--) {
      if (isCorner[fz * strideFine + x]) loopIds.push(getCachedVertex(x, fz));
    }
    // Left edge: (fx, fz) -> (fx, fz+s)
    for (let z = fz; z < fz + s; z++) {
      if (isCorner[z * strideFine + fx]) loopIds.push(getCachedVertex(fx, z));
    }
    // Bottom edge: (fx, fz+s) -> (fx+s, fz+s)
    for (let x = fx; x < fx + s; x++) {
      if (isCorner[(fz + s) * strideFine + x]) loopIds.push(getCachedVertex(x, fz + s));
    }
    // Right edge: (fx+s, fz+s) -> (fx+s, fz)
    for (let z = fz + s; z > fz; z--) {
      if (isCorner[z * strideFine + (fx + s)]) loopIds.push(getCachedVertex(fx + s, z));
    }

    if (loopIds.length === 4) {
      const i10 = loopIds[0];
      const i00 = loopIds[1];
      const i01 = loopIds[2];
      const i11 = loopIds[3];
      idx.push(i00, i01, i10, i10, i01, i11);
    } else {
      // Watertight center-fan stitch matching EVERY finer neighbor edge vertex with zero cracks
      const cId = emitVertex(fx + s * 0.5, fz + s * 0.5);
      const count = loopIds.length;
      for (let k = 0; k < count; k++) {
        idx.push(cId, loopIds[k], loopIds[(k + 1) % count]);
      }
    }
  }

  // Optional downward skirts along all 4 outer chunk edges matching actual leaf edge vertices
  if (skirtDepthM > 0) {
    const addSkirtStrip = (edge: Array<{ fx: number; fz: number }>, flip: boolean) => {
      for (let i = 0; i < edge.length - 1; i++) {
        const a = edge[i];
        const b = edge[i + 1];
        const ta = getCachedVertex(a.fx, a.fz);
        const tb = getCachedVertex(b.fx, b.fz);
        const ha = pos[ta * 3 + 1];
        const hb = pos[tb * 3 + 1];
        const ba = emitVertex(a.fx, a.fz, ha - skirtDepthM);
        const bb = emitVertex(b.fx, b.fz, hb - skirtDepthM);
        if (flip) {
          idx.push(ta, tb, ba, tb, bb, ba);
        } else {
          idx.push(ta, ba, tb, tb, ba, bb);
        }
      }
    };

    const collectEdge = (side: 'N' | 'S' | 'W' | 'E'): Array<{ fx: number; fz: number }> => {
      const pts: Array<{ fx: number; fz: number }> = [];
      for (let f = 0; f <= fineGridSeg; f++) {
        if (side === 'N' && isCorner[f]) pts.push({ fx: f, fz: 0 });
        else if (side === 'S' && isCorner[fineGridSeg * strideFine + f]) pts.push({ fx: f, fz: fineGridSeg });
        else if (side === 'W' && isCorner[f * strideFine]) pts.push({ fx: 0, fz: f });
        else if (side === 'E' && isCorner[f * strideFine + fineGridSeg]) pts.push({ fx: fineGridSeg, fz: f });
      }
      return pts;
    };

    addSkirtStrip(collectEdge('N'), true);
    addSkirtStrip(collectEdge('S'), false);
    addSkirtStrip(collectEdge('W'), false);
    addSkirtStrip(collectEdge('E'), true);
  }

  const positions = new Float32Array(pos);
  const normals = new Float32Array(norm);
  const indices = new Uint32Array(idx);
  return {
    positions,
    normals,
    indices,
    triangles: indices.length / 3,
    detailedCellCount,
  };
}

/**
 * Evaluates the exact rendered triangle surface height (ignoring downward skirts)
 * of an AdaptiveChunkGeometryData at world position (wx, wz). Used by unit tests
 * to verify zero water violations at LOD 0, LOD 1, and LOD 2.
 */
export function sampleAdaptiveChunkSurfaceHeight(
  geo: AdaptiveChunkGeometryData,
  wx: number,
  wz: number,
): number | null {
  const pos = geo.positions;
  const idx = geo.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    const ax = pos[a]; const az = pos[a + 2];
    const bx = pos[b]; const bz = pos[b + 2];
    const cx = pos[c]; const cz = pos[c + 2];
    // Skip vertical skirt triangles (zero XZ area)
    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-6) continue;
    const l1 = ((bz - cz) * (wx - cx) + (cx - bx) * (wz - cz)) / det;
    const l2 = ((cz - az) * (wx - cx) + (ax - cx) * (wz - cz)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-5 && l2 >= -1e-5 && l3 >= -1e-5) {
      return l1 * pos[a + 1] + l2 * pos[b + 1] + l3 * pos[c + 1];
    }
  }
  return null;
}
