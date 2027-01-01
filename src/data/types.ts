/**
 * Pure data-layer types. ZERO Three.js imports allowed in src/data/.
 */

export type TileKey = string; // `${z}/${x}/${y}`

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type DemTileSource = 'network' | 'cache' | 'parent' | 'neighbor' | 'fallback';

export interface DemTile {
  key: TileKey;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  heights: Float32Array;
  isFallback?: boolean;
  source?: DemTileSource;
  sourceZoom?: number;
  invalidSampleCount?: number;
}

export interface DemTileDiagnostic {
  key: TileKey;
  z: number;
  x: number;
  y: number;
  source: DemTileSource;
  sourceZoom: number;
  minElev: number;
  maxElev: number;
  invalidCount: number;
}

export interface DemSeamJump {
  fromKey: TileKey;
  toKey: TileKey;
  axis: 'x' | 'y';
  maxJumpM: number;
  meanJumpM: number;
}

export interface DemDiagnostics {
  requested: number;
  downloaded: number;
  cached: number;
  parentFallback: number;
  neighborReconstructed: number;
  generatedFallback: number;
  missing: number;
  invalidSamples: number;
  degraded: boolean;
  minElev: number;
  maxElev: number;
  tiles: DemTileDiagnostic[];
  seamJumps: DemSeamJump[];
}

export interface RoadFeature {
  id: number;
  kind: string;
  points: Array<{ lat: number; lon: number }>;
}

export interface WaterFeature {
  id: number;
  kind: 'river' | 'stream' | 'lake';
  isArea: boolean;
  points: Array<{ lat: number; lon: number }>;
}

export interface BuildingFeature {
  id: number;
  levels?: number;
  heightM?: number;
  polygon: Array<{ lat: number; lon: number }>;
}

export interface ArtificialAreaFeature {
  id: number;
  kind: string;
  polygon: Array<{ lat: number; lon: number }>;
  innerPolygons?: Array<Array<{ lat: number; lon: number }>>;
}

export interface AgriculturalAreaFeature {
  id: number;
  kind: string;
  polygon: Array<{ lat: number; lon: number }>;
  innerPolygons?: Array<Array<{ lat: number; lon: number }>>;
}

export interface RailwayFeature {
  id: number;
  kind: string;
  points: Array<{ lat: number; lon: number }>;
}

export interface WoodlandFeature {
  id: number;
  kind: 'forest' | 'wood' | 'scrub';
  polygon: Array<{ lat: number; lon: number }>;
  innerPolygons?: Array<Array<{ lat: number; lon: number }>>;
}

export interface OsmChunkData {
  key: TileKey;
  roads: RoadFeature[];
  water: WaterFeature[];
  buildings: BuildingFeature[];
  areas?: ArtificialAreaFeature[];
  agricultural?: AgriculturalAreaFeature[];
  railways?: RailwayFeature[];
  woodland?: WoodlandFeature[];
}

/** Injectable image decoder so Node unit tests can bypass DOM/Canvas APIs. */
export interface ImageDecoder {
  decodeImage(blob: Blob): Promise<RgbaImage>;
  decodeUrl(url: string, signal?: AbortSignal): Promise<RgbaImage>;
}
