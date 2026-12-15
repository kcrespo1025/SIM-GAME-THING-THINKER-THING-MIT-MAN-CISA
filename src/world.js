// Outdoor world: rolling terrain, an open spawn meadow, a dense forest ring,
// instanced trees/grass/ferns/rocks, procedural PBR-ish textures, dynamic sky.
import * as THREE from 'three';
import { FBXLoader } from '../vendor/loaders/FBXLoader.js';
import { GLTFLoader } from '../vendor/loaders/GLTFLoader.js';
import { mergeGeometries } from '../vendor/utils/BufferGeometryUtils.js';
import { cloneSkinned } from './avatar.js';

const WORLD_SIZE = 620;
const TERRAIN_SEG = 220;
const TOWN_CENTER_Z = -60;
const TOWN_CLEARING_X = 32;
const TOWN_CLEARING_Z = 31;
const RIVER_TREE_CLEARANCE = 14;
const RIVER_GROUND_CLEARANCE = 9;
export const RIVER_WIDTH = 14.5;
export const RIVER_BED_DEPTH = 1.2;
const RIVER_SHORE_LIP = 0.18;
const RIVER_BANK_BLEND = 5.0;
const RIVER_PROFILE_MARGIN = 0.5;
const RIVER_MIN_GRADE = 0.0015;
const RIVER_MAX_GRADE = 0.045;
const RIVER_PROFILE_SEGMENTS = 160;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const inTownClearing = (x, z) =>
  (x / TOWN_CLEARING_X) ** 2 + ((z - TOWN_CENTER_Z) / TOWN_CLEARING_Z) ** 2 < 1;

// ---------------------------------------------------------------- noise / rng
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iz) {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function radicalInverse(index, base) {
  let value = 0;
  let fraction = 1 / base;
  while (index > 0) {
    value += (index % base) * fraction;
    index = Math.floor(index / base);
    fraction /= base;
  }
  return value;
}

function valueNoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}

function fbm(x, z, oct = 4) {
  let sum = 0, amp = 0.5, freq = 1;
  for (let i = 0; i < oct; i++) {
    sum += amp * valueNoise(x * freq, z * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

// Flat meadow around the spawn point, rolling hills and forest benches outside.
export const RIVER_POINTS = [
  [-55,  85], [-62,  52], [-70,  18], [-66, -8],
  [-59, -28], [-53, -50], [-48, -72], [-42, -96],
  [-36, -118],
];
let riverSurfaceLevels = null;
let riverCenterlineSamples = null;

function buildRiverSurfaceLevels() {
  if (riverSurfaceLevels) return riverSurfaceLevels;

  const candidates = RIVER_POINTS.map(([x, z], i) => {
    const before = RIVER_POINTS[Math.max(0, i - 1)];
    const after = RIVER_POINTS[Math.min(RIVER_POINTS.length - 1, i + 1)];
    const tangentX = after[0] - before[0];
    const tangentZ = after[1] - before[1];
    const length = Math.hypot(tangentX, tangentZ) || 1;
    const sideX = -tangentZ / length;
    const sideZ = tangentX / length;
    const bankProbe = RIVER_WIDTH * 0.5 + 1.5;
    const left = baseTerrainHeightAt(x + sideX * bankProbe, z + sideZ * bankProbe);
    const right = baseTerrainHeightAt(x - sideX * bankProbe, z - sideZ * bankProbe);
    return Math.min(left, right) - RIVER_PROFILE_MARGIN;
  });

  riverSurfaceLevels = candidates.map((level, i) => {
    const previous = candidates[Math.max(0, i - 1)];
    const next = candidates[Math.min(candidates.length - 1, i + 1)];
    const smoothed = (previous + level * 2 + next) * 0.25;
    return Math.min(level, smoothed);
  });
  for (let i = riverSurfaceLevels.length - 2; i >= 0; i--) {
    const [x0, z0] = RIVER_POINTS[i];
    const [x1, z1] = RIVER_POINTS[i + 1];
    const distance = Math.hypot(x1 - x0, z1 - z0);
    riverSurfaceLevels[i] = Math.min(
      riverSurfaceLevels[i],
      riverSurfaceLevels[i + 1] + distance * RIVER_MAX_GRADE
    );
  }
  for (let i = 1; i < riverSurfaceLevels.length; i++) {
    const [x0, z0] = RIVER_POINTS[i - 1];
    const [x1, z1] = RIVER_POINTS[i];
    const distance = Math.hypot(x1 - x0, z1 - z0);
    riverSurfaceLevels[i] = Math.min(
      riverSurfaceLevels[i],
      riverSurfaceLevels[i - 1] - distance * RIVER_MIN_GRADE
    );
  }
  const path = new THREE.CatmullRomCurve3(
    RIVER_POINTS.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    false,
    'centripetal'
  );
  riverCenterlineSamples = path.getSpacedPoints(RIVER_PROFILE_SEGMENTS);
  for (let i = 0; i <= RIVER_PROFILE_SEGMENTS; i++) {
    const t = path.getUtoTmapping(i / RIVER_PROFILE_SEGMENTS);
    const pointIndex = Math.min(t * (RIVER_POINTS.length - 1), riverSurfaceLevels.length - 1);
    const segment = Math.min(Math.floor(pointIndex), riverSurfaceLevels.length - 2);
    const fraction = pointIndex - segment;
    riverCenterlineSamples[i].y = riverSurfaceLevels[segment]
      + (riverSurfaceLevels[segment + 1] - riverSurfaceLevels[segment]) * fraction;
  }
  return riverSurfaceLevels;
}

function riverProfileAt(x, z) {
  buildRiverSurfaceLevels();
  let bestDistanceSq = Infinity;
  let surfaceY = riverCenterlineSamples[0].y;
  for (let i = 0; i < RIVER_PROFILE_SEGMENTS; i++) {
    const a = riverCenterlineSamples[i];
    const b = riverCenterlineSamples[i + 1];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minZ = Math.min(a.z, b.z), maxZ = Math.max(a.z, b.z);
    const boxDx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
    const boxDz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
    if (boxDx * boxDx + boxDz * boxDz >= bestDistanceSq) continue;

    const dx = b.x - a.x, dz = b.z - a.z;
    const lengthSq = dx * dx + dz * dz || 1;
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / lengthSq, 0, 1);
    const offsetX = x - (a.x + dx * t);
    const offsetZ = z - (a.z + dz * t);
    const distanceSq = offsetX * offsetX + offsetZ * offsetZ;
    if (distanceSq < bestDistanceSq) {
      bestDistanceSq = distanceSq;
      surfaceY = a.y + (b.y - a.y) * t;
    }
  }
  return { distance: Math.sqrt(bestDistanceSq), surfaceY };
}

export function riverSurfaceHeightAt(x, z) {
  return riverProfileAt(x, z).surfaceY;
}

function riverDistance(x, z) {
  if (x < -85 || x > -20 || z < -132 || z > 100) return Infinity;
  return riverProfileAt(x, z).distance;
}

function baseTerrainHeightAt(x, z) {
  const r = Math.hypot(x, z);
  if (r < 23) return 0;
  const blend = smoothstep(23, 62, r);
  let h = 0;
  h += (fbm(x * 0.0062 + 11.7, z * 0.0062 - 4.1, 4) - 0.5) * 17.5;
  h += (fbm(x * 0.021 - 3.3, z * 0.021 + 7.8, 3) - 0.5) * 3.6;
  h += (fbm(x * 0.085 + 1.1, z * 0.085 - 2.2, 2) - 0.5) * 0.55;
  h *= blend;

  const townEdge = Math.max(Math.abs(x) / 29, Math.abs(z - TOWN_CENTER_Z) / 27);
  const townFlatten = 1 - smoothstep(0.88, 1.18, townEdge);
  h = h + (-1.6 - h) * townFlatten;
  return h;
}

function terrainHeightAt(x, z) {
  const groundY = baseTerrainHeightAt(x, z);
  if (x < -85 || x > -20 || z < -132 || z > 100) return groundY;

  const { distance, surfaceY } = riverProfileAt(x, z);
  const bedY = surfaceY - RIVER_BED_DEPTH;
  const shoreY = surfaceY + RIVER_SHORE_LIP;
  const bedRadius = RIVER_WIDTH * 0.32;
  const waterRadius = RIVER_WIDTH * 0.5;
  const outerRadius = waterRadius + RIVER_BANK_BLEND;
  let channelY = groundY;

  if (distance < bedRadius) {
    channelY = bedY;
  } else if (distance < waterRadius) {
    const t = smoothstep(bedRadius, waterRadius, distance);
    channelY = bedY + (shoreY - bedY) * t;
  } else if (distance < outerRadius) {
    const t = smoothstep(waterRadius, outerRadius, distance);
    channelY = shoreY + (groundY - shoreY) * t;
  }

  return Math.min(groundY, channelY);
}

// ------------------------------------------------------------------ textures
function canvasTexture(canvas, repeat = 1, srgb = true) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeGrassTexture() {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(1337);

  g.fillStyle = '#5b6f3c';
  g.fillRect(0, 0, S, S);

  // large soft patches of lighter / darker grass
  for (let i = 0; i < 70; i++) {
    const x = rnd() * S, y = rnd() * S, r = 60 + rnd() * 190;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    const light = rnd() > 0.5;
    grd.addColorStop(0, light ? 'rgba(126,146,74,0.20)' : 'rgba(32,45,23,0.20)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // fine blade strokes
  g.lineCap = 'round';
  for (let i = 0; i < 24000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const len = 2 + rnd() * 9;
    const lean = (rnd() - 0.5) * 3.5;
    const v = 44 + rnd() * 72;
    const r = 54 + rnd() * 34;
    const b = 32 + rnd() * 24;
    g.strokeStyle = `rgba(${r | 0},${(v + 45) | 0},${b | 0},${0.30 + rnd() * 0.45})`;
    g.lineWidth = 0.7 + rnd() * 1.2;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + lean * 0.5, y - len * 0.55, x + lean, y - len);
    g.stroke();
  }

  // tiny dry flecks and earth
  for (let i = 0; i < 1600; i++) {
    const x = rnd() * S, y = rnd() * S;
    g.fillStyle = rnd() > 0.55 ? 'rgba(128,108,62,0.32)' : 'rgba(78,65,44,0.30)';
    g.beginPath();
    g.arc(x, y, 0.6 + rnd() * 1.8, 0, Math.PI * 2);
    g.fill();
  }

  return canvasTexture(c, 90, true);
}

function makeBarkTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(42);
  g.fillStyle = '#5d4a32';
  g.fillRect(0, 0, S, S);

  for (let i = 0; i < 850; i++) {
    const x = rnd() * S;
    const w = 1 + rnd() * 7;
    const y = rnd() * S;
    const h = 30 + rnd() * 260;
    const v = 34 + rnd() * 58;
    g.strokeStyle = `rgba(${(v + 20) | 0},${(v + 5) | 0},${(v * 0.72) | 0},${0.18 + rnd() * 0.4})`;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x, y);
    g.bezierCurveTo(x + (rnd() - 0.5) * 16, y + h * 0.33, x + (rnd() - 0.5) * 20, y + h * 0.66, x + (rnd() - 0.5) * 12, y + h);
    g.stroke();
  }

  // knots / fissures
  for (let i = 0; i < 26; i++) {
    const x = rnd() * S, y = rnd() * S;
    g.strokeStyle = 'rgba(24,17,12,0.55)';
    g.lineWidth = 1 + rnd() * 2.5;
    g.beginPath();
    g.ellipse(x, y, 5 + rnd() * 16, 2 + rnd() * 7, rnd() * Math.PI, 0, Math.PI * 2);
    g.stroke();
  }

  return canvasTexture(c, 1, true);
}

function makeRockTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(909);
  g.fillStyle = '#777b78';
  g.fillRect(0, 0, S, S);

  for (let i = 0; i < 9000; i++) {
    const x = rnd() * S, y = rnd() * S;
    const v = 76 + rnd() * 74;
    g.fillStyle = `rgba(${v | 0},${(v + 3) | 0},${(v - 2) | 0},${0.1 + rnd() * 0.25})`;
    g.beginPath();
    g.arc(x, y, 0.5 + rnd() * 3.2, 0, Math.PI * 2);
    g.fill();
  }
  for (let i = 0; i < 38; i++) {
    const x = rnd() * S, y = rnd() * S;
    g.strokeStyle = 'rgba(42,46,43,0.45)';
    g.lineWidth = 0.7 + rnd() * 2;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (rnd() - 0.5) * 130, y + (rnd() - 0.5) * 130);
    g.stroke();
  }
  // moss speckles
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${54 + rnd() * 30 | 0},${78 + rnd() * 36 | 0},${38 + rnd() * 24 | 0},${0.16 + rnd() * 0.3})`;
    g.beginPath();
    g.arc(rnd() * S, rnd() * S, 1 + rnd() * 3.5, 0, Math.PI * 2);
    g.fill();
  }
  return canvasTexture(c, 2, true);
}

function makeDirtTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(771);
  g.clearRect(0, 0, S, S);
  g.fillStyle = 'rgba(116,82,52,0.96)';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 4200; i++) {
    const x = rnd() * S, y = rnd() * S;
    const v = 70 + rnd() * 74;
    g.fillStyle = `rgba(${(v + 28) | 0},${(v + 8) | 0},${(v * 0.68) | 0},${0.2 + rnd() * 0.42})`;
    g.beginPath();
    g.arc(x, y, 0.5 + rnd() * 2.4, 0, Math.PI * 2);
    g.fill();
  }
  // pebbles
  for (let i = 0; i < 100; i++) {
    const x = rnd() * S, y = rnd() * S, r = 1 + rnd() * 4;
    g.fillStyle = `rgba(${132 + rnd() * 48 | 0},${104 + rnd() * 38 | 0},${74 + rnd() * 30 | 0},0.68)`;
    g.beginPath(); g.ellipse(x, y, r, r * 0.7, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
  }
  // fade the outer edges so the ribbon blends into grass
  const grd = g.createLinearGradient(0, 0, S, 0);
  grd.addColorStop(0, 'rgba(0,0,0,1)');
  grd.addColorStop(0.16, 'rgba(0,0,0,0)');
  grd.addColorStop(0.84, 'rgba(0,0,0,0)');
  grd.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = grd;
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'source-over';

  const tex = canvasTexture(c, 1, true);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeLeafTexture(seed = 7, hue = 0) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(seed);
  g.clearRect(0, 0, S, S);

  const leafColors = [
    [72 + hue, 112 + hue, 52], [88 + hue, 132 + hue, 58], [62 + hue, 96 + hue, 44],
    [106 + hue, 142 + hue, 66], [54 + hue, 84 + hue, 40], [120 + hue, 150 + hue, 74],
  ];

  for (let i = 0; i < 340; i++) {
    const x = S * 0.5 + (rnd() - 0.5) * S * 0.96;
    const y = S * 0.5 + (rnd() - 0.5) * S * 0.96;
    const rx = 3.5 + rnd() * 11;
    const ry = rx * (0.42 + rnd() * 0.45);
    const col = leafColors[(rnd() * leafColors.length) | 0];
    const a = 0.65 + rnd() * 0.35;
    g.save();
    g.translate(x, y);
    g.rotate(rnd() * Math.PI * 2);
    g.fillStyle = `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${a})`;
    g.beginPath();
    g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    // midrib
    g.strokeStyle = `rgba(${(col[0] - 20) | 0},${(col[1] - 18) | 0},${(col[2] - 10) | 0},0.45)`;
    g.lineWidth = 0.6;
    g.beginPath(); g.moveTo(-rx, 0); g.lineTo(rx, 0); g.stroke();
    g.restore();
  }
  // a few darker inner leaves
  for (let i = 0; i < 60; i++) {
    const x = S * 0.5 + (rnd() - 0.5) * S * 0.7;
    const y = S * 0.5 + (rnd() - 0.5) * S * 0.7;
    const rx = 4 + rnd() * 8;
    g.fillStyle = `rgba(${44 + hue | 0},${72 + hue | 0},${34 | 0},${0.55 + rnd() * 0.3})`;
    g.beginPath(); g.ellipse(x, y, rx, rx * 0.5, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
  }
  return canvasTexture(c, 1, true);
}

function makeTuftTexture() {
  const W = 128, H = 256;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const rnd = mulberry32(2024);
  g.clearRect(0, 0, W, H);
  g.lineCap = 'round';
  for (let i = 0; i < 34; i++) {
    const x = W * 0.5 + (rnd() - 0.5) * W * 0.56;
    const h = 80 + rnd() * 150;
    const lean = (rnd() - 0.5) * 52;
    const v = 70 + rnd() * 74;
    g.strokeStyle = `rgba(${(v * 0.62) | 0},${(v + 34) | 0},${(v * 0.48) | 0},${0.55 + rnd() * 0.45})`;
    g.lineWidth = 1.2 + rnd() * 2.3;
    g.beginPath();
    g.moveTo(x, H);
    g.quadraticCurveTo(x + lean * 0.4, H - h * 0.55, x + lean, H - h);
    g.stroke();
  }
  const tex = canvasTexture(c, 1, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeFernTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(611);
  g.clearRect(0, 0, S, S);
  g.lineCap = 'round';
  for (let f = 0; f < 9; f++) {
    const baseX = S * 0.5 + (rnd() - 0.5) * 60;
    const baseY = S * 0.98;
    const tipX = baseX + (rnd() - 0.5) * 180;
    const tipY = 30 + rnd() * 90;
    g.strokeStyle = `rgba(${54 + rnd() * 22 | 0},${93 + rnd() * 34 | 0},${44 + rnd() * 20 | 0},0.9)`;
    g.lineWidth = 1.2 + rnd();
    g.beginPath(); g.moveTo(baseX, baseY); g.quadraticCurveTo((baseX + tipX) / 2 + (rnd() - 0.5) * 40, (baseY + tipY) / 2, tipX, tipY); g.stroke();
    for (let i = 1; i < 14; i++) {
      const t = i / 14;
      const x = baseX + (tipX - baseX) * t;
      const y = baseY + (tipY - baseY) * t;
      const s = (1 - t) * 22 + 4;
      g.strokeStyle = `rgba(${62 + rnd() * 28 | 0},${112 + rnd() * 40 | 0},${52 + rnd() * 22 | 0},0.85)`;
      g.lineWidth = 1 + rnd() * 1.4;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - s, y + s * 0.5); g.stroke();
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + s, y + s * 0.5); g.stroke();
    }
  }
  const tex = canvasTexture(c, 1, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeFlowerTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const rnd = mulberry32(88);
  g.clearRect(0, 0, S, S);
  g.lineCap = 'round';
  for (let f = 0; f < 9; f++) {
    const x = 14 + rnd() * (S - 28);
    const y = 10 + rnd() * (S - 40);
    const h = 28 + rnd() * 90;
    g.strokeStyle = `rgba(${54 + rnd() * 18 | 0},${106 + rnd() * 30 | 0},${48 + rnd() * 18 | 0},0.9)`;
    g.lineWidth = 1.1 + rnd();
    g.beginPath(); g.moveTo(x, y + h); g.quadraticCurveTo(x + (rnd() - 0.5) * 10, y + h * 0.5, x, y); g.stroke();
    const petal = rnd() > 0.42 ? [244, 236, 196] : (rnd() > 0.5 ? [236, 208, 112] : [206, 154, 212]);
    const r = 2.2 + rnd() * 3.2;
    for (let p = 0; p < 5; p++) {
      const a = (p / 5) * Math.PI * 2;
      g.fillStyle = `rgba(${petal[0]},${petal[1]},${petal[2]},0.95)`;
      g.beginPath();
      g.ellipse(x + Math.cos(a) * r, y + Math.sin(a) * r, r * 0.9, r * 0.55, a, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = 'rgba(236,198,78,1)';
    g.beginPath(); g.arc(x, y, r * 0.45, 0, Math.PI * 2); g.fill();
  }
  const tex = canvasTexture(c, 1, true);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeSignTexture() {
  const W = 512, H = 224;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const rnd = mulberry32(31);
  g.fillStyle = '#6a4d31';
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 230; i++) {
    g.strokeStyle = `rgba(${60 + rnd() * 70 | 0},${38 + rnd() * 48 | 0},${20 + rnd() * 28 | 0},${0.18 + rnd() * 0.3})`;
    g.lineWidth = 1 + rnd() * 3;
    g.beginPath(); g.moveTo(0, rnd() * H); g.lineTo(W, rnd() * H); g.stroke();
  }
  g.strokeStyle = 'rgba(40,26,16,0.65)';
  g.lineWidth = 9;
  g.strokeRect(7, 7, W - 14, H - 14);
  g.fillStyle = '#f0dfbd';
  g.font = 'bold 60px Georgia, serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('FOREST TRAIL', W / 2, H / 2 - 16);
  g.font = 'bold 48px Georgia, serif';
  g.fillText('→', W / 2, H / 2 + 56);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ------------------------------------------------------------------ geometry
function crossedCards(w, h, baseY, tint = 1) {
  const geos = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const g = new THREE.PlaneGeometry(w, h);
    g.translate(0, h * 0.5, 0);
    g.applyMatrix4(new THREE.Matrix4().makeRotationY(a));
    g.translate(0, baseY, 0);
    if (tint !== 1) {
      const count = g.attributes.position.count;
      const colors = new Float32Array(count * 3);
      for (let j = 0; j < count; j++) { colors[j * 3] = tint; colors[j * 3 + 1] = tint; colors[j * 3 + 2] = tint; }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    geos.push(g);
  }
  return mergeGeometries(geos, false);
}

function makeLeafBladeTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const fill = g.createLinearGradient(10, 112, 54, 12);
  fill.addColorStop(0, '#315a2b');
  fill.addColorStop(0.42, '#6d9a43');
  fill.addColorStop(1, '#a3bf62');
  g.fillStyle = fill;
  g.beginPath();
  g.moveTo(32, 126);
  g.bezierCurveTo(8, 92, 3, 42, 32, 4);
  g.bezierCurveTo(61, 42, 56, 92, 32, 126);
  g.fill();
  g.strokeStyle = 'rgba(32,72,29,0.82)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(32, 122);
  g.quadraticCurveTo(35, 57, 32, 9);
  g.stroke();
  g.strokeStyle = 'rgba(225,237,157,0.48)';
  g.lineWidth = 1;
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const y = 31 + i * 13;
      const x = 32 + side * (8 + Math.sin(i / 6 * Math.PI) * 12);
      g.beginPath();
      g.moveTo(32, y + 9);
      g.quadraticCurveTo((32 + x) * 0.5, y + 5, x, y);
      g.stroke();
    }
  }
  const texture = canvasTexture(c, 1, true);
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
}

function addBranch(parts, start, end, startRadius, endRadius, radialSegments = 7) {
  const direction = new THREE.Vector3().subVectors(end, start);
  const length = direction.length();
  if (length < 0.02) return;
  const geometry = new THREE.CylinderGeometry(endRadius, startRadius, length, radialSegments, 1);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.multiplyScalar(1 / length)
  ));
  geometry.translate(
    (start.x + end.x) * 0.5,
    (start.y + end.y) * 0.5,
    (start.z + end.z) * 0.5
  );
  parts.push(geometry);
}

function mergeTreeParts(parts) {
  const geometry = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function appendLeafBlade(data, base, direction, length, width, shade) {
  direction.normalize();
  const rotation = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction
  ).multiply(new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    shade.roll
  ));
  const shape = [
    [0, 0, 0],
    [-0.38, 0.48, 0.015],
    [0, 1, 0.04],
    [0.38, 0.48, 0.015],
  ];
  const uvs = [[0.5, 0], [0.08, 0.48], [0.5, 1], [0.92, 0.48]];
  const first = data.positions.length / 3;
  for (let i = 0; i < shape.length; i++) {
    const [x, y, z] = shape[i];
    const point = new THREE.Vector3(x * width, y * length, z * width)
      .applyQuaternion(rotation)
      .add(base);
    data.positions.push(point.x, point.y, point.z);
    data.uvs.push(uvs[i][0], uvs[i][1]);
    data.colors.push(0.72 * shade.green, 0.84 * shade.green, 0.58 * shade.green);
  }
  data.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
}

function finishLeafGeometry(data) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.colors, 3));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function makeBroadleafTree(seed, form) {
  const rnd = mulberry32(seed);
  const wood = [];
  const leaves = { positions: [], uvs: [], colors: [], indices: [] };
  const height = 8.6;
  const trunkSegments = 9;
  let trunkBase = new THREE.Vector3(0, 0, 0);
  for (let i = 0; i < trunkSegments; i++) {
    const y0 = i / trunkSegments * 7.15;
    const y1 = (i + 1) / trunkSegments * 7.15;
    const bendX = Math.sin(i * 0.52 + seed) * 0.06;
    const bendZ = Math.cos(i * 0.41 + seed) * 0.05;
    const start = new THREE.Vector3(trunkBase.x, y0, trunkBase.z);
    const end = new THREE.Vector3(bendX, y1, bendZ);
    addBranch(wood, start, end, 0.34 * (1 - i / 13), 0.34 * (1 - (i + 1) / 13), 9);
    trunkBase.set(bendX, y1, bendZ);
  }
  for (let i = 0; i < 5; i++) {
    const angle = i / 5 * Math.PI * 2 + rnd() * 0.4;
    addBranch(
      wood,
      new THREE.Vector3(0, 0.18, 0),
      new THREE.Vector3(Math.cos(angle) * 0.62, 0.04, Math.sin(angle) * 0.62),
      0.16, 0.035, 6
    );
  }

  const tierYs = [3.0, 3.8, 4.55, 5.25, 5.85];
  for (let tier = 0; tier < tierYs.length; tier++) {
    const count = 4 + (tier % 2);
    for (let branch = 0; branch < count; branch++) {
      const angle = branch / count * Math.PI * 2 + tier * 0.83 + rnd() * 0.18;
      const length = (2.15 - tier * 0.19) * form.width * (0.82 + rnd() * 0.32);
      const start = new THREE.Vector3(0, tierYs[tier], 0);
      const end = new THREE.Vector3(
        Math.cos(angle) * length,
        tierYs[tier] + 0.8 + rnd() * 0.45,
        Math.sin(angle) * length
      );
      addBranch(wood, start, end, 0.105 - tier * 0.012, 0.025, 6);
      for (const t of [0.48, 0.76]) {
        const forkStart = start.clone().lerp(end, t);
        const side = angle + (rnd() > 0.5 ? 1 : -1) * (0.55 + rnd() * 0.3);
        const forkEnd = forkStart.clone().add(new THREE.Vector3(
          Math.cos(side) * length * (0.24 + rnd() * 0.08),
          0.35 + rnd() * 0.3,
          Math.sin(side) * length * (0.24 + rnd() * 0.08)
        ));
        addBranch(wood, forkStart, forkEnd, 0.042, 0.008, 5);
      }
    }
  }

  const clusterCount = 6 + form.clusters;
  for (let cluster = 0; cluster < clusterCount; cluster++) {
    const angle = cluster / clusterCount * Math.PI * 2 + form.phase;
    const ring = cluster === clusterCount - 1 ? 0 : 1;
    const center = new THREE.Vector3(
      Math.cos(angle) * ring * 0.82 * form.width,
      cluster === clusterCount - 1 ? 7.05 : 5.8 + rnd() * 0.9,
      Math.sin(angle) * ring * 0.82 * form.width
    );
    const rx = (cluster === clusterCount - 1 ? 1.05 : 1.2) * form.width;
    const ry = cluster === clusterCount - 1 ? 1.45 : 1.15;
    const rz = rx * (0.82 + rnd() * 0.28);
    const count = Math.round(180 * form.density);
    for (let i = 0; i < count; i++) {
      const y = rnd() * 2 - 1;
      const a = rnd() * Math.PI * 2;
      const radial = Math.cbrt(rnd());
      const offset = new THREE.Vector3(
        Math.cos(a) * Math.sqrt(1 - y * y) * radial * rx,
        y * radial * ry,
        Math.sin(a) * Math.sqrt(1 - y * y) * radial * rz
      );
      const base = center.clone().add(offset);
      const direction = offset.clone().normalize().multiplyScalar(0.65)
        .add(new THREE.Vector3((rnd() - 0.5) * 0.55, 0.25 + rnd() * 0.65, (rnd() - 0.5) * 0.55));
      appendLeafBlade(leaves, base, direction, 0.27 + rnd() * 0.2, 0.06 + rnd() * 0.045, {
        green: 0.78 + rnd() * 0.3,
        roll: rnd() * Math.PI * 2,
      });
    }
  }

  return {
    trunk: mergeTreeParts(wood),
    foliage: finishLeafGeometry(leaves),
    height,
  };
}

function makePineTree(seed, form) {
  const rnd = mulberry32(seed);
  const wood = [];
  const needles = { positions: [], uvs: [], colors: [], indices: [] };
  const height = 9.2;
  const trunkSegments = 11;
  for (let i = 0; i < trunkSegments; i++) {
    const y0 = i / trunkSegments * 8.1;
    const y1 = (i + 1) / trunkSegments * 8.1;
    const lean = Math.sin(i * 0.37 + seed) * 0.035;
    addBranch(
      wood,
      new THREE.Vector3(Math.sin((i / trunkSegments) * 2 + seed) * 0.045, y0, 0),
      new THREE.Vector3(lean, y1, Math.cos(i * 0.43 + seed) * 0.035),
      0.29 * (1 - i / 13),
      0.29 * (1 - (i + 1) / 13),
      8
    );
  }

  const tiers = 8;
  for (let tier = 0; tier < tiers; tier++) {
    const fraction = tier / (tiers - 1);
    const y = 1.45 + fraction * 6.05;
    const reach = (2.2 * Math.pow(1 - fraction, 0.82) + 0.18) * form.width;
    const branchCount = tier < 2 ? 8 : 7;
    for (let branch = 0; branch < branchCount; branch++) {
      const angle = branch / branchCount * Math.PI * 2 + tier * 0.57 + form.phase;
      const start = new THREE.Vector3(0, y, 0);
      const end = new THREE.Vector3(
        Math.cos(angle) * reach,
        y - (0.42 - fraction * 0.3),
        Math.sin(angle) * reach
      );
      addBranch(wood, start, end, 0.09 * (1 - fraction * 0.65), 0.012, 6);

      for (const t of [0.32, 0.58, 0.82]) {
        const twigBase = start.clone().lerp(end, t);
        const twigEnd = twigBase.clone().add(new THREE.Vector3(
          Math.cos(angle) * 0.28,
          0.1 + rnd() * 0.14,
          Math.sin(angle) * 0.28
        ));
        addBranch(wood, twigBase, twigEnd, 0.025, 0.006, 5);
        for (let needle = 0; needle < 7; needle++) {
          const side = angle + (needle / 7) * Math.PI * 2;
          const direction = new THREE.Vector3(
            Math.cos(side) * 0.72 + Math.cos(angle) * 0.4,
            0.28 + rnd() * 0.55,
            Math.sin(side) * 0.72 + Math.sin(angle) * 0.4
          );
          appendLeafBlade(needles, twigEnd, direction, 0.22 + rnd() * 0.17, 0.028 + rnd() * 0.018, {
            green: 0.72 + rnd() * 0.34,
            roll: rnd() * Math.PI * 2,
          });
        }
      }
    }
  }

  return {
    trunk: mergeTreeParts(wood),
    foliage: finishLeafGeometry(needles),
    height,
  };
}

function makeRockGeometry(seed) {
  const rnd = mulberry32(seed);
  const geo = new THREE.SphereGeometry(1, 14, 9);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = 0.78 + hash2((v.x * 100) | 0, (v.z * 137 + i) | 0) * 0.42;
    v.multiplyScalar(n);
    v.y *= 0.72;
    if (v.y < -0.55) v.y = -0.55;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

// --------------------------------------------------------------------- world
export class World {
  constructor(scene) {
    this.scene = scene;
    this.colliders = [];
    this.windUniform = { value: 0 };
    this.clock = 0;
    this.groundCover = [];
    this._treeSets = [];
    this._quality = 'high';
    this._density = 1;
    this._grassFactor = 1;
    this._shadows = true;
    this._build();
  }

  _addBoxCollider(x, z, halfX, halfZ, minY, maxY) {
    this.colliders.push({
      min: new THREE.Vector3(x - halfX, minY, z - halfZ),
      max: new THREE.Vector3(x + halfX, maxY, z + halfZ),
    });
  }

  _build() {
    const scene = this.scene;
    scene.background = new THREE.Color(0xa9c4d4);
    scene.fog = new THREE.FogExp2(0xc8d6d4, 0.0030);

    this._buildLights();
    this._buildSky();
    this._buildTerrain();
    this._buildPath();
    this._buildForest();
    this._buildGroundCover();
    this._buildRocksAndLogs();
    this._buildMountains();
    this._buildSign();
    this._buildBirds();
  }

  async loadTown(onProgress = () => {}) {
    const buildingTypes = ['House_1', 'House_2', 'House_3', 'Blacksmith', 'Inn', 'Stable'];
    const propTypes = ['Cart', 'Barrel', 'Bench_1', 'MarketStand_1', 'Well', 'Hay', 'Crate'];
    const characterTypes = ['Ranger', 'Rogue', 'Cleric', 'Monk', 'Warrior', 'Wizard'];
    const total = buildingTypes.length + propTypes.length + characterTypes.length + 1;
    const fbxLoader = new FBXLoader();
    const gltfLoader = new GLTFLoader();
    let completed = 0;
    const reportProgress = () => onProgress(++completed / total);
    const loadFbx = async (folder, type) => {
      const model = await fbxLoader.loadAsync(`./assets/quaternius-medieval/${folder}/${type}.fbx`);
      reportProgress();
      return [type, model];
    };
    const loadCharacter = async (type) => {
      const gltf = await gltfLoader.loadAsync(`./assets/quaternius-medieval/characters/${type}.gltf`);
      reportProgress();
      return [type, gltf];
    };
    const [buildingEntries, propEntries, characterEntries, quizHostGltf] = await Promise.all([
      Promise.all(buildingTypes.map(type => loadFbx('buildings', type))),
      Promise.all(propTypes.map(type => loadFbx('props', type))),
      Promise.all(characterTypes.map(loadCharacter)),
      gltfLoader.loadAsync('./random salesman/businessman_rigged.glb').then((gltf) => {
        reportProgress();
        return gltf;
      }),
    ]);

    const buildings = new Map(buildingEntries);
    const props = new Map(propEntries);
    const characters = new Map(characterEntries);
    this.townBuildings = [];
    this.villageProps = [];
    this.villageNpcs = [];

    const plots = [
      { type: 'House_1', x: -12, z: -46, rotation: Math.PI / 2, scale: 0.02475 },
      { type: 'House_2', x: 12, z: -46, rotation: -Math.PI / 2, scale: 0.02475 },
      { type: 'House_3', x: -12, z: -60, rotation: Math.PI / 2, scale: 0.02475 },
      { type: 'Blacksmith', x: 12, z: -60, rotation: -Math.PI / 2, scale: 0.02475 },
      { type: 'Inn', x: -12, z: -74, rotation: Math.PI / 2, scale: 0.02475 },
      { type: 'Stable', x: 12, z: -74, rotation: -Math.PI / 2, scale: 0.02475 },
    ];

    for (const plot of plots) {
      const model = this._placeVillageModel(
        buildings.get(plot.type), plot.x, plot.z, plot.scale, plot.rotation
      );
      this.townBuildings.push(model);
    }

    const propPlacements = [
      { type: 'MarketStand_1', x: -6.8, z: -56.8, rotation: 0, scale: 0.018 },
      { type: 'Barrel', x: -8.7, z: -54.5, rotation: 0.5, scale: 0.036 },
      { type: 'Crate', x: -5.3, z: -56, rotation: -0.25, scale: 0.024 },
      { type: 'Bench_1', x: 7.8, z: -51, rotation: Math.PI / 2, scale: 0.028 },
      { type: 'Well', x: 6.5, z: -70, rotation: 0, scale: 0.014 },
      { type: 'Hay', x: 20, z: -77, rotation: -0.3, scale: 0.036 },
      { type: 'Barrel', x: 19, z: -78, rotation: 0.9, scale: 0.036 },
    ];
    for (const placement of propPlacements) {
      const model = this._placeVillageModel(
        props.get(placement.type),
        placement.x,
        placement.z,
        placement.scale,
        placement.rotation
      );
      this.villageProps.push(model);
    }
    this._buildVillageDetails();
    this._buildQuizStage();
    this._placeQuizHost(quizHostGltf);

    this.villageCart = this._placeVillageModel(props.get('Cart'), 0, -44, 0.03, 0, false);
    this.villageCart.scale.x *= 0.8;
    this.villageCart.updateMatrixWorld(true);
    const cartBounds = new THREE.Box3().setFromObject(this.villageCart);
    const cartSize = cartBounds.getSize(new THREE.Vector3());
    const initialCartY = terrainHeightAt(0, -44);
    this._cartPositionOffset = this.villageCart.position.clone()
      .sub(new THREE.Vector3(0, initialCartY, -44));
    this._cartHalfX = cartSize.x * 0.5 + 0.12;
    this._cartHalfZ = cartSize.z * 0.5 + 0.12;
    this._cartColliderHeight = cartSize.y;
    this.villageCartCollider = {
      min: new THREE.Vector3(),
      max: new THREE.Vector3(),
    };
    this.colliders.push(this.villageCartCollider);

    this.villagePusher = this._placeVillageNpc(
      'Ranger', characters.get('Ranger'), 0, -43, 'Walk', Math.PI
    );
    const marketWalker = this._placeVillageNpc(
      'Rogue', characters.get('Rogue'), -4.3, -53.5, 'Walk', Math.PI
    );
    marketWalker.route = new THREE.CatmullRomCurve3([
      [-4.3, -53.5], [-0.8, -55.4], [-0.8, -61.1], [-4.8, -63],
    ].map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
    marketWalker.routeLength = marketWalker.route.getLength();
    marketWalker.walkSpeed = 0.68;
    marketWalker.dialogue = 'The trail loops past the market and the old stable.';
    this.villageSeller = this._placeVillageNpc(
      'Market Seller',
      this._cloneVillageCharacter(characters.get('Rogue')),
      -8.7, -56.7, 'PickUp', Math.PI / 2
    );
    this.villageSeller.dialogue = 'Fresh goods from the valley. Have a look around!';
    this.villageTalkers = [
      {
        first: this._placeVillageNpc(
          'Cleric', characters.get('Cleric'), 5.8, -51, 'Idle', Math.PI / 2
        ),
        second: this._placeVillageNpc(
          'Monk', characters.get('Monk'), 9, -51, 'Idle', -Math.PI / 2
        ),
      },
    ];
    this.villageTalkers[0].first.dialogue = 'The village is peaceful today.';
    this.villageTalkers[0].second.dialogue = 'I heard there is a prize at the end of the trail.';
    const stableWalker = this._placeVillageNpc(
      'Warrior', characters.get('Warrior'), 8, -78, 'Walk', Math.PI
    );
    stableWalker.route = new THREE.CatmullRomCurve3([
      [8, -78], [5.4, -77], [5.4, -72.5], [8, -71.5],
    ].map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
    stableWalker.routeLength = stableWalker.route.getLength();
    stableWalker.walkSpeed = 0.62;
    stableWalker.dialogue = 'I am bringing firewood back to the village.';
    this._attachFirewoodBundle(stableWalker);
    this.villageBlacksmith = this._placeVillageNpc(
      'Blacksmith',
      this._cloneVillageCharacter(characters.get('Warrior')),
      7.3, -60.2, 'Punch', Math.PI / 2
    );
    this.villageBlacksmith.dialogue = 'The forge is hot. I am working on a new horseshoe.';
    this.villageWorker = this._placeVillageNpc(
      'Wizard', characters.get('Wizard'), 4.8, -70, 'PickUp', Math.PI / 2
    );
    this.villageWorker.dialogue = 'I am gathering a few things from the old well.';
    this.villagePusher.dialogue = 'Mind the cart! I am taking these goods down the trail.';
    this._villageRouteStart = this._pathParameterAtZ(-44);
    this._villageRouteEnd = this._pathParameterAtZ(-76);

    for (const npc of this.villageNpcs) {
      npc.mixer.update(0.001);
    }
    this._updateVillageLife(0, 0);
  }

  _placeVillageModel(source, x, z, scale, rotation = 0, collidable = true) {
    const model = source.clone(true);
    model.scale.setScalar(scale);
    model.rotation.y = rotation;
    model.updateMatrixWorld(true);

    const localBounds = new THREE.Box3().setFromObject(model);
    const center = localBounds.getCenter(new THREE.Vector3());
    const groundY = terrainHeightAt(x, z);
    model.position.set(x - center.x, groundY - localBounds.min.y, z - center.z);
    model.traverse((object) => {
      if (!object.isMesh) return;
      object.castShadow = true;
      object.receiveShadow = true;
      const sourceMaterials = Array.isArray(object.material)
        ? object.material
        : [object.material];
      const materials = sourceMaterials.map(material => material.clone());
      for (const material of materials) {
        if (material.color && !/window/i.test(material.name)) {
          material.color.multiplyScalar(4);
        }
      }
      object.material = Array.isArray(object.material) ? materials : materials[0];
    });
    model.updateMatrixWorld(true);
    this.scene.add(model);

    if (collidable) {
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      if (size.x > 5 && size.z > 5 && size.y > 3) {
        this._addBuildingColliders(bounds, rotation);
      } else {
        this._addBoxCollider(
          (bounds.min.x + bounds.max.x) * 0.5,
          (bounds.min.z + bounds.max.z) * 0.5,
          size.x * 0.5 + 0.08,
          size.z * 0.5 + 0.08,
          bounds.min.y - 0.05,
          bounds.max.y
        );
      }
    }
    return model;
  }

  _addBuildingColliders(bounds, rotation) {
    const minX = bounds.min.x, maxX = bounds.max.x;
    const minZ = bounds.min.z, maxZ = bounds.max.z;
    const centerX = (minX + maxX) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;
    const halfX = (maxX - minX) * 0.5;
    const halfZ = (maxZ - minZ) * 0.5;
    const minY = bounds.min.y - 0.05;
    const maxY = bounds.max.y;
    const wall = 0.48;
    const doorHalf = 0.9;
    const add = (x, z, hx, hz) => {
      if (hx > 0.02 && hz > 0.02) this._addBoxCollider(x, z, hx, hz, minY, maxY);
    };

    add(centerX, minZ + wall * 0.5, Math.max(0.02, halfX - wall * 0.5), wall * 0.5);
    add(centerX, maxZ - wall * 0.5, Math.max(0.02, halfX - wall * 0.5), wall * 0.5);

    if (Math.abs(Math.sin(rotation)) >= Math.abs(Math.cos(rotation))) {
      const frontSign = Math.sin(rotation) >= 0 ? 1 : -1;
      const frontX = frontSign > 0 ? maxX - wall * 0.5 : minX + wall * 0.5;
      const backX = frontSign > 0 ? minX + wall * 0.5 : maxX - wall * 0.5;
      add(backX, centerZ, wall * 0.5, halfZ);
      const sideLength = Math.max(0, halfZ - doorHalf);
      add(frontX, minZ + sideLength * 0.5, wall * 0.5, sideLength * 0.5);
      add(frontX, maxZ - sideLength * 0.5, wall * 0.5, sideLength * 0.5);
    } else {
      const frontSign = Math.cos(rotation) >= 0 ? 1 : -1;
      const frontZ = frontSign > 0 ? maxZ - wall * 0.5 : minZ + wall * 0.5;
      const backZ = frontSign > 0 ? minZ + wall * 0.5 : maxZ - wall * 0.5;
      add(centerX, backZ, halfX, wall * 0.5);
      const sideLength = Math.max(0, halfX - doorHalf);
      add(minX + sideLength * 0.5, frontZ, sideLength * 0.5, wall * 0.5);
      add(maxX - sideLength * 0.5, frontZ, sideLength * 0.5, wall * 0.5);
    }
  }

  _cloneVillageCharacter(source) {
    return { ...source, scene: cloneSkinned(source.scene) };
  }

  _attachFirewoodBundle(npc) {
    const bundle = new THREE.Group();
    bundle.position.set(0, 1.36, -0.22);
    const logMaterials = [
      new THREE.MeshStandardMaterial({ color: 0x765034, roughness: 1 }),
      new THREE.MeshStandardMaterial({ color: 0x9b7049, roughness: 1 }),
    ];
    for (let i = 0; i < 4; i++) {
      const log = new THREE.Mesh(
        new THREE.CylinderGeometry(0.105, 0.12, 0.82, 7),
        logMaterials[i % logMaterials.length]
      );
      log.rotation.z = Math.PI / 2;
      log.position.set(0, (i % 2) * 0.16 - 0.08, (i - 1.5) * 0.095);
      log.castShadow = true;
      bundle.add(log);
    }
    const strap = new THREE.Mesh(
      new THREE.BoxGeometry(0.86, 0.07, 0.06),
      new THREE.MeshStandardMaterial({ color: 0x493326, roughness: 1 })
    );
    strap.position.set(0, 0, 0.2);
    bundle.add(strap);
    npc.root.add(bundle);
    npc.cargo = bundle;
  }

  _buildVillageDetails() {
    this.villageLanterns = [];
    this.villageSmoke = [];
    this.villageAnimals = [];

    const fenceMaterial = new THREE.MeshStandardMaterial({ color: 0x725336, roughness: 1 });
    this._addVillageFence(-21, -53, -16, -53, fenceMaterial);
    this._addVillageFence(-21, -53, -21, -58, fenceMaterial);
    this._addVillageFence(-21, -58, -16, -58, fenceMaterial);
    this._addVillageFence(18, -68, 23, -68, fenceMaterial);
    this._addVillageFence(23, -68, 23, -73, fenceMaterial);

    this._addVillageWoodpile(6.1, -62.1);
    this._addVillageForge(8.05, -60.4);
    this._addVillagePlanter(-17.2, -52.1);
    this._addVillagePlanter(-17.2, -57.2);
    this._addVillagePlanter(17, -63.8);

    this._addVillageLantern(-2.2, -53);
    this._addVillageLantern(3.2, -65);
    this._addVillageLantern(-2.8, -79);

    this._addVillageSmoke(12.6, -60.4, 8.5);
    this._addVillageSmoke(-11.1, -74, 8.4);

    this._addVillageChicken(-8.2, -52.2, 0.3);
    this._addVillageChicken(-4.1, -63.7, 2.2);
    this._addVillageChicken(18.5, -77, 4.1);
    this._addVillageDog(10.3, -65.2);
    this._updateVillageLanterns(this._daylight ?? 1);
  }

  _addVillageFence(x1, z1, x2, z2, material) {
    const group = new THREE.Group();
    const dx = x2 - x1;
    const dz = z2 - z1;
    const length = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    const ground = terrainHeightAt((x1 + x2) * 0.5, (z1 + z2) * 0.5);
    const postCount = Math.max(2, Math.ceil(length / 2) + 1);
    for (let i = 0; i < postCount; i++) {
      const t = i / (postCount - 1);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.92, 0.16), material);
      post.position.set(x1 + dx * t, terrainHeightAt(x1 + dx * t, z1 + dz * t) + 0.46, z1 + dz * t);
      post.castShadow = true;
      group.add(post);
    }
    for (const y of [0.34, 0.68]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.13, length), material);
      rail.position.set((x1 + x2) * 0.5, ground + y, (z1 + z2) * 0.5);
      rail.rotation.y = yaw;
      rail.castShadow = true;
      group.add(rail);
    }
    this.scene.add(group);
  }

  _addVillagePlanter(x, z) {
    const ground = terrainHeightAt(x, z);
    const planter = new THREE.Group();
    planter.position.set(x, ground, z);
    const wood = new THREE.MeshStandardMaterial({ color: 0x6c4a31, roughness: 1 });
    const soil = new THREE.MeshStandardMaterial({ color: 0x30271c, roughness: 1 });
    const stem = new THREE.MeshStandardMaterial({ color: 0x4e7338, roughness: 1 });
    const flowers = [
      new THREE.MeshStandardMaterial({ color: 0xe7bd65, roughness: 0.9 }),
      new THREE.MeshStandardMaterial({ color: 0xc7685c, roughness: 0.9 }),
      new THREE.MeshStandardMaterial({ color: 0xd8d2ba, roughness: 0.9 }),
    ];
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.3, 0.62), wood);
    base.position.y = 0.15;
    planter.add(base);
    const earth = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.05, 0.47), soil);
    earth.position.y = 0.31;
    planter.add(earth);
    for (let i = 0; i < 5; i++) {
      const px = (i - 2) * 0.17;
      const pz = i % 2 ? -0.11 : 0.11;
      const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.025, 0.31, 5), stem);
      stalk.position.set(px, 0.48, pz);
      planter.add(stalk);
      const bloom = new THREE.Mesh(new THREE.SphereGeometry(0.095, 7, 5), flowers[i % flowers.length]);
      bloom.position.set(px, 0.65 + (i % 2) * 0.04, pz);
      planter.add(bloom);
    }
    this.scene.add(planter);
  }

  _addVillageWoodpile(x, z) {
    const ground = terrainHeightAt(x, z);
    const wood = new THREE.MeshStandardMaterial({ color: 0x825c3b, roughness: 1 });
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 3; i++) {
        const log = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 1.15, 8), wood);
        log.rotation.z = Math.PI / 2;
        log.position.set(x, ground + 0.15 + row * 0.27, z + (i - 1) * 0.3);
        log.castShadow = true;
        this.scene.add(log);
      }
    }
  }

  _addVillageForge(x, z) {
    const ground = terrainHeightAt(x, z);
    const stone = new THREE.MeshStandardMaterial({ color: 0x554c42, roughness: 1 });
    const iron = new THREE.MeshStandardMaterial({ color: 0x373a38, metalness: 0.38, roughness: 0.68 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.62, 0.5), stone);
    base.position.set(x, ground + 0.31, z);
    base.castShadow = true;
    this.scene.add(base);
    const anvil = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.24, 0.58), iron);
    anvil.position.set(x, ground + 0.74, z);
    anvil.castShadow = true;
    this.scene.add(anvil);
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.48, 6), iron);
    horn.rotation.z = Math.PI / 2;
    horn.position.set(x + 0.66, ground + 0.76, z);
    this.scene.add(horn);
    const ember = new THREE.PointLight(0xff792e, 0.75, 5.5, 2);
    ember.position.set(x - 0.7, ground + 0.62, z - 0.45);
    this.scene.add(ember);
  }

  _addVillageLantern(x, z) {
    const group = new THREE.Group();
    group.position.set(x, terrainHeightAt(x, z), z);
    const wood = new THREE.MeshStandardMaterial({ color: 0x493727, roughness: 1 });
    const glow = new THREE.MeshStandardMaterial({
      color: 0xffd790,
      emissive: 0xffa93b,
      emissiveIntensity: 0,
      roughness: 0.45,
    });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.09, 2.65, 7), wood);
    post.position.y = 1.325;
    group.add(post);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.58), wood);
    arm.position.set(0, 2.5, 0.22);
    group.add(arm);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.32), glow);
    lamp.position.set(0, 2.25, 0.48);
    group.add(lamp);
    const light = new THREE.PointLight(0xffbb60, 0, 8, 2);
    light.position.copy(lamp.position);
    group.add(light);
    this.scene.add(group);
    this.villageLanterns.push({ light, glow });
  }

  _addVillageSmoke(x, z, roofHeight) {
    const baseY = terrainHeightAt(x, z) + roofHeight;
    for (let i = 0; i < 5; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xb8b8b0,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
      });
      const puff = new THREE.Mesh(new THREE.SphereGeometry(0.3, 8, 6), material);
      puff.position.set(x, baseY, z);
      this.scene.add(puff);
      this.villageSmoke.push({ mesh: puff, material, x, z, baseY, phase: i / 5 });
    }
  }

  _addVillageChicken(x, z, phase) {
    const root = new THREE.Group();
    const feather = new THREE.MeshStandardMaterial({ color: 0xe9e0ca, roughness: 0.95 });
    const wing = new THREE.MeshStandardMaterial({ color: 0xb6a17e, roughness: 0.95 });
    const comb = new THREE.MeshStandardMaterial({ color: 0xa54233, roughness: 0.9 });
    const beak = new THREE.MeshStandardMaterial({ color: 0xd79842, roughness: 0.8 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.3, 9, 7), feather);
    body.scale.set(1, 0.76, 1.18);
    body.position.y = 0.34;
    root.add(body);
    const wingMesh = new THREE.Mesh(new THREE.SphereGeometry(0.19, 8, 6), wing);
    wingMesh.scale.set(0.46, 0.8, 1.15);
    wingMesh.position.set(-0.2, 0.37, 0.02);
    root.add(wingMesh);
    const head = new THREE.Group();
    head.position.set(0, 0.48, 0.25);
    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), feather);
    head.add(headMesh);
    const beakMesh = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.18, 5), beak);
    beakMesh.rotation.x = Math.PI / 2;
    beakMesh.position.z = 0.16;
    head.add(beakMesh);
    const combMesh = new THREE.Mesh(new THREE.SphereGeometry(0.075, 6, 5), comb);
    combMesh.position.set(0, 0.13, 0);
    head.add(combMesh);
    root.add(head);
    const legMat = new THREE.MeshStandardMaterial({ color: 0xb56d38, roughness: 0.9 });
    for (const side of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.22, 5), legMat);
      leg.position.set(side * 0.12, 0.1, 0);
      root.add(leg);
    }
    this.scene.add(root);
    this.villageAnimals.push({
      kind: 'chicken',
      root,
      head,
      center: new THREE.Vector3(x, 0, z),
      radius: 0.85,
      speed: 0.28,
      phase,
    });
  }

  _addVillageDog(x, z) {
    const root = new THREE.Group();
    const fur = new THREE.MeshStandardMaterial({ color: 0x8c6441, roughness: 0.95 });
    const darkFur = new THREE.MeshStandardMaterial({ color: 0x493326, roughness: 0.95 });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.38, 9, 7), fur);
    body.scale.set(1, 0.76, 1.45);
    body.position.y = 0.48;
    root.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 9, 7), fur);
    head.position.set(0, 0.64, 0.49);
    root.add(head);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.28, 5), darkFur);
      ear.position.set(side * 0.16, 0.88, 0.47);
      ear.rotation.z = side * -0.18;
      root.add(ear);
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.055, 0.42, 6), darkFur);
      leg.position.set(side * 0.24, 0.21, 0.2);
      root.add(leg);
      const rearLeg = leg.clone();
      rearLeg.position.z = -0.3;
      root.add(rearLeg);
    }
    const tail = new THREE.Group();
    tail.position.set(0, 0.62, -0.48);
    const tailMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 0.48, 6), fur);
    tailMesh.position.z = -0.2;
    tailMesh.rotation.x = Math.PI / 2.5;
    tail.add(tailMesh);
    root.add(tail);
    this.scene.add(root);
    this.villageAnimals.push({
      kind: 'dog',
      root,
      tail,
      center: new THREE.Vector3(x, 0, z),
      radius: 1.8,
      speed: 0.18,
      phase: 1.2,
    });
  }

  _updateVillageLanterns(daylight) {
    const night = 1 - daylight;
    for (const lantern of this.villageLanterns || []) {
      lantern.light.intensity = night * 1.8;
      lantern.glow.emissiveIntensity = night * 2.4;
    }
  }

  _updateVillageAmbience(elapsed) {
    for (const puff of this.villageSmoke || []) {
      const t = (elapsed * 0.12 + puff.phase) % 1;
      puff.mesh.position.set(
        puff.x + Math.sin(elapsed * 0.7 + puff.phase * 6) * 0.15,
        puff.baseY + t * 2.3,
        puff.z + Math.cos(elapsed * 0.5 + puff.phase * 5) * 0.1
      );
      puff.mesh.scale.setScalar(0.35 + t * 0.75);
      puff.material.opacity = (1 - t) * 0.2;
    }
    for (const animal of this.villageAnimals || []) {
      const angle = elapsed * animal.speed + animal.phase;
      const x = animal.center.x + Math.cos(angle) * animal.radius;
      const z = animal.center.z + Math.sin(angle) * animal.radius * 0.65;
      animal.root.position.set(x, terrainHeightAt(x, z), z);
      animal.root.rotation.y = Math.atan2(
        -Math.sin(angle) * animal.speed,
        Math.cos(angle) * animal.speed * 0.65
      );
      if (animal.kind === 'chicken') {
        const peck = Math.max(0, Math.sin(elapsed * 2.4 + animal.phase) - 0.72);
        animal.head.rotation.x = peck * 1.8;
      } else {
        animal.tail.rotation.x = Math.sin(elapsed * 5 + animal.phase) * 0.35;
      }
    }
  }

  _buildQuizStage() {
    const x = 0, z = -92, ground = terrainHeightAt(x, z);
    const stage = new THREE.Group();
    stage.position.set(x, ground, z);
    this.scene.add(stage);
    this.quizStage = stage;
    this.quizStagePosition = new THREE.Vector3(x, ground, z);

    const wood = new THREE.MeshStandardMaterial({ color: 0x68462e, roughness: 0.93 });
    const planks = new THREE.MeshStandardMaterial({ color: 0x8a6240, roughness: 0.9 });
    const darkWood = new THREE.MeshStandardMaterial({ color: 0x3e2d22, roughness: 0.95 });
    const gold = new THREE.MeshStandardMaterial({
      color: 0xe5bd67, metalness: 0.4, roughness: 0.46,
      emissive: 0x7d4e14, emissiveIntensity: 0.25,
    });
    const curtain = new THREE.MeshStandardMaterial({ color: 0x762d2d, roughness: 0.88 });
    const trim = new THREE.MeshStandardMaterial({ color: 0xb68349, roughness: 0.72 });
    const addBox = (parent, material, width, height, depth, px, py, pz) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
      mesh.position.set(px, py, pz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    addBox(stage, darkWood, 12.5, 0.85, 8, 0, 0.43, 0);
    addBox(stage, planks, 12.25, 0.12, 7.8, 0, 0.91, 0);
    for (let i = -5; i <= 5; i++) {
      addBox(stage, wood, 0.055, 0.025, 7.65, i * 1.1, 0.99, 0);
    }
    addBox(stage, trim, 12.35, 0.12, 0.16, 0, 0.97, 3.96);
    for (const px of [-5.7, 5.7]) {
      addBox(stage, darkWood, 0.45, 5.8, 0.5, px, 3.75, -3.2);
      addBox(stage, trim, 0.55, 0.22, 0.6, px, 6.7, -3.2);
    }
    addBox(stage, curtain, 2.2, 4.7, 0.28, -4.5, 3.55, -3.3);
    addBox(stage, curtain, 2.2, 4.7, 0.28, 4.5, 3.55, -3.3);
    addBox(stage, curtain, 6.4, 0.7, 0.35, 0, 6.1, -3.3);
    addBox(stage, darkWood, 9.8, 0.18, 0.26, 0, 7.3, -3.25);
    for (let i = -4; i <= 4; i++) {
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), gold);
      bulb.position.set(i * 1.08, 7.12, -3.08);
      stage.add(bulb);
    }

    const signCanvas = document.createElement('canvas');
    signCanvas.width = 768;
    signCanvas.height = 192;
    const ctx = signCanvas.getContext('2d');
    ctx.fillStyle = '#251a13';
    ctx.fillRect(0, 0, signCanvas.width, signCanvas.height);
    ctx.strokeStyle = '#e2b85f';
    ctx.lineWidth = 12;
    ctx.strokeRect(10, 10, signCanvas.width - 20, signCanvas.height - 20);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f2d48e';
    ctx.font = 'bold 62px Georgia';
    ctx.fillText('VILLAGE QUIZ', 384, 88);
    ctx.fillStyle = '#eee1c4';
    ctx.font = '28px Georgia';
    ctx.fillText('4 QUESTIONS  ·  WIN JUAN BEEL', 384, 144);
    const signTexture = new THREE.CanvasTexture(signCanvas);
    signTexture.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(8.6, 2.15),
      new THREE.MeshBasicMaterial({ map: signTexture, side: THREE.DoubleSide })
    );
    sign.position.set(0, 7.3, -3.05);
    stage.add(sign);

    for (const [step, height] of [[5.1, 0.25], [4.67, 0.5], [4.24, 0.75]]) {
      const stair = addBox(stage, planks, 3.5, 0.25, 0.5, 0, height / 2, step);
      this._addBoxCollider(x, z + step, 1.8, 0.27, ground, ground + height);
      stair.receiveShadow = true;
    }
    this._addBoxCollider(x, z, 6.3, 4.1, ground, ground + 0.98);

    const crate = new THREE.Group();
    crate.position.set(0, 0.98, -0.55);
    stage.add(crate);
    addBox(crate, darkWood, 2.45, 0.22, 2.05, 0, 0.11, 0);
    for (const px of [-1.12, 1.12]) {
      for (const pz of [-0.9, 0.9]) {
        addBox(crate, wood, 0.2, 3.15, 0.2, px, 1.66, pz);
      }
    }
    addBox(crate, darkWood, 2.45, 0.2, 2.05, 0, 3.18, 0);
    for (let i = -3; i <= 3; i++) {
      const px = i * 0.31;
      addBox(crate, planks, 0.27, 2.78, 0.1, px, 1.69, -0.91);
      addBox(crate, planks, 0.1, 2.78, 0.27, -1.11, 1.69, i * 0.25);
      addBox(crate, planks, 0.1, 2.78, 0.27, 1.11, 1.69, i * 0.25);
    }
    const crateDoor = new THREE.Group();
    crateDoor.position.set(0, 0.12, 0.94);
    crate.add(crateDoor);
    for (let i = -3; i <= 3; i++) {
      addBox(crateDoor, planks, 0.28, 2.78, 0.11, i * 0.31, 1.42, 0);
    }
    for (const py of [0.2, 2.64]) {
      addBox(crateDoor, darkWood, 2.25, 0.2, 0.15, 0, py, 0.02);
    }
    addBox(crateDoor, trim, 0.22, 0.5, 0.18, 0, 1.4, 0.03);
    this.prizeCrateDoor = crateDoor;
    this.prizeCrateLight = new THREE.PointLight(0xffc15c, 0, 7, 2);
    this.prizeCrateLight.position.set(0, 2.4, -0.55);
    stage.add(this.prizeCrateLight);
    this._prizeBoxOpen = false;
    this._prizeDoorTarget = 0;
    this._prizeRevealElapsed = null;
    this._prizeRevealComplete = null;
    this.juanPrizeAvatar = null;

    for (const px of [-4.6, 4.6]) {
      const spot = new THREE.SpotLight(0xffd79c, 45, 28, Math.PI / 5, 0.6, 1.5);
      spot.position.set(px, 7.7, 2.6);
      spot.target.position.set(px * 0.55, 0.9, 0);
      stage.add(spot);
      stage.add(spot.target);
    }
  }

  _placeQuizHost(gltf) {
    const model = gltf.scene;
    model.traverse((object) => {
      if (object.isMesh || object.isSkinnedMesh) {
        object.castShadow = true;
        object.receiveShadow = true;
        object.frustumCulled = false;
      }
    });

    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const scale = 1.92 / Math.max(0.001, size.y);
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

    const root = new THREE.Group();
    root.name = 'quiz-host-businessman';
    root.position.set(-3.2, 0.99, -0.25);
    root.rotation.y = 0.35;
    root.add(model);
    this.quizStage.add(root);

    const bones = {};
    model.traverse((object) => {
      if (object.isBone) bones[object.name] = object;
    });

    const mic = new THREE.Group();
    const handleMaterial = new THREE.MeshStandardMaterial({
      color: 0x292a2b, metalness: 0.72, roughness: 0.32,
    });
    const grilleMaterial = new THREE.MeshStandardMaterial({
      color: 0x8e8d87, metalness: 0.82, roughness: 0.28,
    });
    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.042, 0.2, 10),
      handleMaterial
    );
    handle.position.y = 0.1;
    mic.add(handle);
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.072, 12, 8),
      grilleMaterial
    );
    head.position.y = 0.235;
    mic.add(head);
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.058, 0.058, 0.025, 12),
      handleMaterial
    );
    band.position.y = 0.195;
    mic.add(band);
    mic.traverse((object) => {
      if (object.isMesh) object.castShadow = true;
    });
    this.quizStage.add(mic);

    this.quizHost = {
      root,
      model,
      bones,
      mic,
      elapsed: 0,
      asking: false,
      basePose: {
        head: bones.Head_3?.rotation.clone(),
        rightArm: bones.RightArm_51?.rotation.clone(),
        rightForeArm: bones.RightForeArm_50?.rotation.clone(),
        leftArm: bones.LeftArm_27?.rotation.clone(),
        leftForeArm: bones.LeftForeArm_26?.rotation.clone(),
      },
    };
    if (bones.RightArm_51 && this.quizHost.basePose.rightArm) {
      bones.RightArm_51.rotation.z = this.quizHost.basePose.rightArm.z - 1.1;
    }
    if (bones.RightForeArm_50 && this.quizHost.basePose.rightForeArm) {
      bones.RightForeArm_50.rotation.z = this.quizHost.basePose.rightForeArm.z - 1.0;
    }
    this._animateQuizHost(0);
  }

  setQuizHostAsking(asking) {
    if (this.quizHost) this.quizHost.asking = asking;
  }

  _animateQuizHost(dt) {
    const host = this.quizHost;
    if (!host) return;
    host.elapsed += dt;
    const gesture = host.asking
      ? (Math.sin(host.elapsed * 2.6) + 1) * 0.5
      : 0;
    const { bones, basePose } = host;
    if (bones.Head_3 && basePose.head) {
      bones.Head_3.rotation.x = basePose.head.x + Math.sin(host.elapsed * 2.4) * 0.035;
    }
    if (bones.LeftArm_27 && basePose.leftArm) {
      bones.LeftArm_27.rotation.x = basePose.leftArm.x + 0.45 - gesture * 0.9;
    }
    if (bones.LeftForeArm_26 && basePose.leftForeArm) {
      bones.LeftForeArm_26.rotation.x = basePose.leftForeArm.x + 0.5 + gesture * 0.12;
    }

    const hand = bones.RightHand_49;
    if (hand) {
      host.model.updateMatrixWorld(true);
      const handPosition = hand.getWorldPosition(new THREE.Vector3());
      this.quizStage.worldToLocal(handPosition);
      host.mic.position.copy(handPosition);
      host.mic.position.y -= 0.18;
    }
  }

  _placeVillageNpc(name, gltf, x, z, clipName, facing) {
    const model = gltf.scene;
    model.traverse((object) => {
      if (/bow|weapon|sword|dagger|shield|arrow|staff/i.test(object.name)) {
        object.visible = false;
      }
      if (object.isMesh || object.isSkinnedMesh) {
        object.castShadow = true;
        object.receiveShadow = false;
        object.frustumCulled = false;
      }
    });

    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const scale = 1.92 / Math.max(0.001, size.y);
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

    const root = new THREE.Group();
    root.name = `villager:${name}`;
    root.position.set(x, terrainHeightAt(x, z), z);
    root.rotation.y = facing;
    root.add(model);
    this.scene.add(root);

    const mixer = new THREE.AnimationMixer(model);
    const clip = gltf.animations.find(animation => animation.name === clipName);
    if (!clip) throw new Error(`Missing ${clipName} animation in ${name}.gltf`);
    const action = mixer.clipAction(clip);
    if (clipName === 'Walk') action.setEffectiveTimeScale(0.55);
    if (clipName === 'PickUp') action.setEffectiveTimeScale(0.65);
    action.play();

    const bones = {};
    model.traverse((object) => {
      if (object.isBone) bones[object.name] = object;
    });
    const npc = { name, root, model, mixer, bones };
    this.villageNpcs.push(npc);
    return npc;
  }

  _updateVillageLife(dt, elapsed) {
    if (!this.villageCart || !this.villagePusher) return;

    const cycle = (elapsed * 0.72) % 64;
    const distance = cycle <= 32 ? cycle : 64 - cycle;
    const direction = cycle < 32 ? 1 : -1;
    const routeT = this._villageRouteStart
      + (this._villageRouteEnd - this._villageRouteStart) * (distance / 32);
    const cartPoint = this.pathCurve.getPoint(routeT);
    const tangent = this.pathCurve.getTangent(routeT).normalize();
    const cartX = cartPoint.x;
    const cartZ = cartPoint.z;
    const cartY = terrainHeightAt(cartX, cartZ);

    this.villageCart.position.set(
      cartX + this._cartPositionOffset.x,
      cartY + this._cartPositionOffset.y,
      cartZ + this._cartPositionOffset.z
    );
    const cartForward = tangent.clone().multiplyScalar(direction);
    const yaw = Math.atan2(cartForward.x, cartForward.z);
    this.villageCart.rotation.y = yaw + Math.PI;
    const halfX = Math.abs(Math.cos(yaw)) * this._cartHalfX
      + Math.abs(Math.sin(yaw)) * this._cartHalfZ;
    const halfZ = Math.abs(Math.sin(yaw)) * this._cartHalfX
      + Math.abs(Math.cos(yaw)) * this._cartHalfZ;
    this.villageCartCollider.min.set(
      cartX - halfX,
      cartY,
      cartZ - halfZ
    );
    this.villageCartCollider.max.set(
      cartX + halfX,
      cartY + this._cartColliderHeight,
      cartZ + halfZ
    );

    const pusher = this.villagePusher;
    const pusherPoint = cartPoint.clone().addScaledVector(cartForward, -1.92);
    pusher.root.position.set(
      pusherPoint.x,
      terrainHeightAt(pusherPoint.x, pusherPoint.z),
      pusherPoint.z
    );
    pusher.root.rotation.y = yaw;

    for (const npc of this.villageNpcs) {
      npc.mixer.update(dt);
    }
    this._updateVillageActivities(elapsed);
    this._poseCartPusher(pusher);
  }

  _updateVillageActivities(elapsed) {
    for (const npc of this.villageNpcs) {
      if (!npc.route) continue;
      const progress = (elapsed * npc.walkSpeed % npc.routeLength) / npc.routeLength;
      const point = npc.route.getPointAt(progress);
      const tangent = npc.route.getTangentAt(progress);
      npc.root.position.set(point.x, terrainHeightAt(point.x, point.z), point.z);
      npc.root.rotation.y = Math.atan2(tangent.x, tangent.z);
    }

    for (const pair of this.villageTalkers) {
      const { first, second } = pair;
      const firstYaw = Math.atan2(
        second.root.position.x - first.root.position.x,
        second.root.position.z - first.root.position.z
      );
      first.root.rotation.y = firstYaw;
      second.root.rotation.y = firstYaw + Math.PI;
      for (const [npc, phase] of [[first, 0], [second, Math.PI]]) {
        const head = npc.bones.Head;
        if (head) {
          head.rotation.x += Math.sin(elapsed * 1.8 + phase) * 0.1;
          head.rotation.y += Math.sin(elapsed * 0.8 + phase) * 0.08;
        }
      }
    }

  }

  getNearbyInteraction(position) {
    if (this.quizStagePosition) {
      const stageDistance = Math.hypot(
        position.x - this.quizStagePosition.x,
        position.z - this.quizStagePosition.z
      );
      if (stageDistance < 7.5 && !this._prizeBoxOpen) {
        return {
          type: 'quiz',
          label: 'Start the village quiz',
        };
      }
    }

    let nearest = null;
    let nearestDistance = 3.2;
    for (const npc of this.villageNpcs || []) {
      const distance = Math.hypot(
        position.x - npc.root.position.x,
        position.z - npc.root.position.z
      );
      if (distance < nearestDistance) {
        nearest = npc;
        nearestDistance = distance;
      }
    }
    return nearest
      ? { type: 'villager', label: `Talk to ${nearest.name}`, message: nearest.dialogue }
      : null;
  }

  setJuanPrizeAvatar(avatar, alreadyWon = false) {
    if (!this.quizStage || !avatar) return;
    this.juanPrizeAvatar = avatar;
    this.quizStage.add(avatar.root);
    avatar.root.position.set(0, 0.99, -0.55);
    avatar.root.rotation.y = 0;
    avatar.root.visible = false;
    if (!alreadyWon) return;

    this._prizeBoxOpen = true;
    this._prizeDoorTarget = Math.PI / 2;
    this.prizeCrateDoor.rotation.x = this._prizeDoorTarget;
    this.prizeCrateLight.intensity = 2.2;
    avatar.root.position.set(0, 0.99, 2.05);
    avatar.root.visible = true;
    avatar.update(0.001, { speed: 0, grounded: true });
  }

  resetJuanPrize() {
    this._prizeBoxOpen = false;
    this._prizeDoorTarget = 0;
    this._prizeRevealElapsed = null;
    this._prizeRevealComplete = null;
    if (this.prizeCrateDoor) this.prizeCrateDoor.rotation.x = 0;
    if (this.prizeCrateLight) this.prizeCrateLight.intensity = 0;
    if (this.juanPrizeAvatar) {
      this.juanPrizeAvatar.root.visible = false;
      this.juanPrizeAvatar.root.position.set(0, 0.99, -0.55);
      this.juanPrizeAvatar.root.rotation.y = 0;
    }
  }

  revealJuanPrize(onComplete) {
    if (!this.juanPrizeAvatar || this._prizeBoxOpen) return;
    this._prizeBoxOpen = true;
    this._prizeDoorTarget = Math.PI / 2;
    this._prizeRevealElapsed = 0;
    this._prizeRevealComplete = onComplete;
    this.prizeCrateLight.intensity = 2.2;
  }

  _animatePrizeBox(dt) {
    if (this.prizeCrateDoor) {
      const difference = this._prizeDoorTarget - this.prizeCrateDoor.rotation.x;
      this.prizeCrateDoor.rotation.x += difference * Math.min(1, dt * 4);
    }
    if (this._prizeRevealElapsed === null || !this.juanPrizeAvatar) return;

    this._prizeRevealElapsed += dt;
    const elapsed = this._prizeRevealElapsed;
    const walkProgress = Math.max(0, Math.min(1, (elapsed - 0.55) / 1.8));
    const easedProgress = walkProgress * walkProgress * (3 - 2 * walkProgress);
    this.juanPrizeAvatar.root.visible = elapsed >= 0.3;
    this.juanPrizeAvatar.root.position.z = -0.55 + 2.6 * easedProgress;
    this.juanPrizeAvatar.update(dt, {
      speed: walkProgress > 0 && walkProgress < 1 ? 1.8 : 0,
      grounded: true,
    });

    if (walkProgress === 1) {
      this._prizeRevealElapsed = null;
      const onComplete = this._prizeRevealComplete;
      this._prizeRevealComplete = null;
      onComplete?.();
    }
  }

  _poseCartPusher(npc) {
    for (const side of ['L', 'R']) {
      const shoulder = npc.bones[`Shoulder${side}`];
      const upper = npc.bones[`UpperArm${side}`];
      const lower = npc.bones[`LowerArm${side}`];
      if (!shoulder || !upper || !lower) continue;
      shoulder.rotation.set(0, 0, 0);
      upper.rotation.set(1.65, 0, side === 'L' ? -0.4 : 0.4);
      lower.rotation.set(1.36, 0, 0);
    }
  }

  _buildLights() {
    const scene = this.scene;

    this.hemi = new THREE.HemisphereLight(0xbcd7e8, 0x3c4a2c, 1.15);
    scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff0d2, 2.5);
    this.sun.position.set(55, 80, 40);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 260;
    this.sun.shadow.camera.left = -60;
    this.sun.shadow.camera.right = 60;
    this.sun.shadow.camera.top = 60;
    this.sun.shadow.camera.bottom = -60;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.035;
    scene.add(this.sun);
    scene.add(this.sun.target);

    // cool sky bounce from the opposite side, no shadows
    this.rim = new THREE.DirectionalLight(0x9ec4e0, 0.42);
    this.rim.position.set(-60, 35, -55);
    scene.add(this.rim);

    this.sunDir = new THREE.Vector3(0.55, 0.62, 0.42).normalize();
    this.exposure = 1.06;
  }

  _buildSky() {
    const uniforms = {
      uZenith:  { value: new THREE.Color(0x3f78b8) },
      uHorizon: { value: new THREE.Color(0xd8e6ea) },
      uGround:  { value: new THREE.Color(0x85906e) },
      uSunColor:{ value: new THREE.Color(0xfff2d6) },
      uSunDir:  { value: new THREE.Vector3(0.55, 0.62, 0.42).normalize() },
      uCloudCover: { value: 0.72 },
      uTime:    { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec3 vDir;
        uniform vec3 uZenith, uHorizon, uGround, uSunColor, uSunDir;
        uniform float uCloudCover;
        uniform float uTime;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i), b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }
        float fbm(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 5; i++) {
            v += a * noise(p);
            p = p * 2.03 + vec2(17.3, 9.1);
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55));
          col = mix(uGround, col, smoothstep(-0.14, 0.025, h));

          float sd = max(dot(d, normalize(uSunDir)), 0.0);
          col += uSunColor * pow(sd, 1400.0) * 3.4;
          col += uSunColor * pow(sd, 18.0) * 0.14;
          col += uSunColor * pow(sd, 4.0) * 0.025;

          vec2 uv = d.xz / max(d.y + 0.16, 0.05) * 0.9;
          float n = fbm(uv * 1.35 + vec2(uTime * 0.0014, uTime * 0.0008));
          float cloud = smoothstep(0.52, 0.79, n) * smoothstep(0.02, 0.20, h);
          vec3 cloudCol = mix(vec3(0.88, 0.91, 0.94), uSunColor, 0.18);
          col = mix(col, cloudCol, cloud * 0.68 * uCloudCover);

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const sky = new THREE.Mesh(new THREE.SphereGeometry(760, 48, 32), mat);
    sky.frustumCulled = false;
    this.scene.add(sky);
    this.sky = sky;
    this.skyUniforms = uniforms;
  }

  _buildTerrain() {
    const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, TERRAIN_SEG, TERRAIN_SEG);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    const riverBedColor = new THREE.Color(0x665d46);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = terrainHeightAt(x, z);
      pos.setY(i, y);

      const n = fbm(x * 0.035 + 5.0, z * 0.035 - 8.0, 3);
      const dry = smoothstep(0.58, 0.75, fbm(x * 0.012 + 9.0, z * 0.012 + 3.0, 3));
      const shade = 0.86 + n * 0.26;
      c.setRGB(shade, shade * (0.99 + n * 0.02), shade * 0.92);
      if (dry > 0.001) c.lerp(new THREE.Color(0xc9bb86), dry * 0.30);
      const riverBed = 1 - smoothstep(4.5, 7.0, riverDistance(x, z));
      if (riverBed > 0) c.lerp(riverBedColor, riverBed * 0.82);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const grassTex = makeGrassTexture();
    const mat = new THREE.MeshStandardMaterial({
      map: grassTex,
      bumpMap: grassTex,
      bumpScale: 0.10,
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
    });

    const ground = new THREE.Mesh(geo, mat);
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.ground = ground;

    // seamless underlay beyond the detailed terrain
    const under = new THREE.Mesh(
      new THREE.PlaneGeometry(1400, 1400, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x46542f, roughness: 1 })
    );
    under.rotation.x = -Math.PI / 2;
    under.position.y = -12;
    this.scene.add(under);
  }

  _pathCurve() {
    // A gentle dirt trail from the spawn meadow down toward the village.
    return new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.4, 0, 28),
      new THREE.Vector3(1.6, 0, 10),
      new THREE.Vector3(-0.8, 0, -6),
      new THREE.Vector3(1.2, 0, -24),
      new THREE.Vector3(0.0, 0, -42),
      new THREE.Vector3(0.6, 0, -58),
      new THREE.Vector3(-1.4, 0, -74),
      new THREE.Vector3(0.0, 0, -92),
    ]);
  }

  _pathParameterAtZ(z) {
    // Map a world Z to an approximate curve parameter t (used for village NPC routing).
    const curve = this.pathCurve || this._pathCurve();
    let bestT = 0;
    let bestDist = Infinity;
    const samples = 240;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const p = curve.getPoint(t);
      const d = Math.abs(p.z - z);
      if (d < bestDist) { bestDist = d; bestT = t; }
    }
    return bestT;
  }

  _buildPath() {
    const curve = this._pathCurve();
    this.pathCurve = curve;
    const N = 110;
    const positions = [];
    const uvs = [];
    const indices = [];
    let prevL = null, prevR = null;

    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const p = curve.getPoint(t);
      const tg = curve.getTangent(t);
      const side = new THREE.Vector3(-tg.z, 0, tg.x).normalize();
      const width = 2.45 + Math.sin(t * 8.3) * 0.25 + Math.sin(t * 21.7) * 0.12;
      const l = p.clone().addScaledVector(side, width);
      const r = p.clone().addScaledVector(side, -width);
      l.y = terrainHeightAt(l.x, l.z) + 0.055;
      r.y = terrainHeightAt(r.x, r.z) + 0.055;

      positions.push(l.x, l.y, l.z, r.x, r.y, r.z);
      uvs.push(0, t * 10, 1, t * 10);

      if (prevL) {
        const a = (i - 1) * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      prevL = l; prevR = r;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      map: makeDirtTexture(),
      transparent: true,
      alphaTest: 0.08,
      roughness: 1,
      metalness: 0,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
    const path = new THREE.Mesh(geo, mat);
    path.receiveShadow = true;
    this.scene.add(path);
    this.path = path;
  }

  _buildForest() {
    const rnd = mulberry32(90210);
    const treeTypes = [
      makeBroadleafTree(71, { width: 0.92, density: 0.92, clusters: 0, phase: 0 }),
      makeBroadleafTree(83, { width: 1.08, density: 1.0, clusters: 1, phase: 0.7 }),
      makeBroadleafTree(97, { width: 1.2, density: 0.84, clusters: 2, phase: 1.4 }),
      makePineTree(113, { width: 0.92, phase: 0.35 }),
      makePineTree(127, { width: 1.12, phase: 1.2 }),
    ].map((tree, i) => ({
      trunk: tree.trunk,
      leaves: tree.foliage,
      height: tree.height,
      colliderRadius: i < 3 ? 0.36 : 0.3,
      pine: i >= 3,
    }));

    const leafTex = makeLeafTexture(7, 0);
    const bladeTex = makeLeafBladeTexture();
    const barkTex = makeBarkTexture();
    const barkBump = barkTex.clone();
    barkBump.colorSpace = THREE.NoColorSpace;
    barkBump.needsUpdate = true;
    const barkMat = new THREE.MeshStandardMaterial({
      map: barkTex,
      bumpMap: barkBump,
      bumpScale: 0.12,
      color: 0x8a6d4f,
      roughness: 0.96,
      metalness: 0,
    });
    const broadleafMat = new THREE.MeshStandardMaterial({
      map: bladeTex,
      vertexColors: true,
      alphaTest: 0.24,
      side: THREE.DoubleSide,
      roughness: 0.82,
      metalness: 0,
    });
    const pineMat = new THREE.MeshStandardMaterial({
      map: bladeTex,
      vertexColors: true,
      alphaTest: 0.2,
      side: THREE.DoubleSide,
      roughness: 0.86,
      metalness: 0,
    });
    const broadleafDepth = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: bladeTex,
      alphaTest: 0.24,
    });
    const pineDepth = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: bladeTex,
      alphaTest: 0.2,
    });
    const bushMat = new THREE.MeshStandardMaterial({
      map: leafTex,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.92,
      metalness: 0,
    });

    this._windify(broadleafMat, 0.014);
    this._windify(pineMat, 0.006);
    this._windify(broadleafDepth, 0.014);
    this._windify(pineDepth, 0.006);
    this._windify(bushMat, 0.05);

    // collect instance transforms per type
    const perType = treeTypes.map(() => []);
    const colliderCandidates = [];
    const candidates = 1250;

    for (let i = 0; i < candidates; i++) {
      const ang = rnd() * Math.PI * 2;
      const radius = 25 + Math.pow(rnd(), 0.72) * 138;
      const x = Math.cos(ang) * radius;
      const z = Math.sin(ang) * radius;
      if (inTownClearing(x, z) || riverDistance(x, z) < RIVER_TREE_CLEARANCE) continue;

      let density;
      if (radius < 29) density = 0.05;
      else if (radius < 42) density = 0.18;
      else if (radius < 78) density = 0.52;
      else density = 0.70;

      const grove = fbm(x * 0.012 + 31, z * 0.012 - 17, 3);
      density *= 0.45 + grove * 1.15;
      if (rnd() > density) continue;

      const y = terrainHeightAt(x, z);
      if (y > 13) continue;

      const isPine = fbm(x * 0.021 + 4, z * 0.021 + 9, 2) > 0.53 || radius > 115;
      const typeIdx = isPine
        ? 3 + (rnd() < 0.5 ? 0 : 1)
        : Math.floor(rnd() * 3);

      const scale = 0.78 + rnd() * 0.82;
      const rot = rnd() * Math.PI * 2;
      const m = new THREE.Matrix4();
      m.compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot),
        new THREE.Vector3(scale, scale * (0.92 + rnd() * 0.16), scale)
      );
      perType[typeIdx].push({ m, tint: 0.82 + rnd() * 0.36, x, z, y, scale, rot });
      if (radius < 105) colliderCandidates.push({ x, z, y, scale, rot, typeIdx });
    }

    // Keep tree geometry shared and batch each silhouette into instanced meshes.
    treeTypes.forEach((type, ti) => {
      const list = perType[ti];
      if (!list.length) return;

      const trunk = new THREE.InstancedMesh(type.trunk, barkMat, list.length);
      trunk.castShadow = true;
      trunk.receiveShadow = true;
      trunk.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      trunk.frustumCulled = false;

      const foliage = new THREE.InstancedMesh(
        type.leaves,
        type.pine ? pineMat : broadleafMat,
        list.length
      );
      foliage.castShadow = true;
      foliage.receiveShadow = true;
      foliage.frustumCulled = false;
      foliage.customDepthMaterial = type.pine ? pineDepth : broadleafDepth;

      const color = new THREE.Color();
      list.forEach((inst, i) => {
        trunk.setMatrixAt(i, inst.m);
        foliage.setMatrixAt(i, inst.m);
        const baseTint = inst.tint;
        color.setRGB(0.78 + baseTint * 0.2, 0.9 + baseTint * 0.12, 0.7 + baseTint * 0.18);
        foliage.setColorAt(i, color);
      });
      trunk.instanceMatrix.needsUpdate = true;
      foliage.instanceMatrix.needsUpdate = true;
      foliage.instanceColor.needsUpdate = true;

      this.scene.add(trunk, foliage);
      this._treeSets.push({
        meshes: [trunk, foliage],
        count: list.length,
      });
    });

    // colliders for trunks near the play space
    for (const t of colliderCandidates) {
      const type = treeTypes[t.typeIdx];
      const r = Math.max(0.24, (type.colliderRadius || 0.3) * t.scale);
      const top = t.y + (type.height || 6) * t.scale * 0.85;
      this._addBoxCollider(t.x, t.z, r, r, t.y - 0.5, top);
    }

    // distant silhouette forest
    const farCount = 430;
    const farInstances = treeTypes.map(() => []);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    for (let i = 0; i < farCount; i++) {
      const a = rnd() * Math.PI * 2;
      const rr = 145 + Math.pow(rnd(), 0.6) * 115;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      const y = terrainHeightAt(x, z);
      const sc = 0.68 + rnd() * 0.9;
      const typeIdx = rnd() < 0.48 ? Math.floor(rnd() * 3) : 3 + (rnd() < 0.5 ? 0 : 1);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
      s.set(sc * (0.82 + rnd() * 0.28), sc * (0.88 + rnd() * 0.24), sc);
      m.compose(new THREE.Vector3(x, y, z), q, s);
      farInstances[typeIdx].push({
        matrix: m.clone(),
        tint: 0.72 + rnd() * 0.25,
      });
    }
    const farMeshes = [];
    farInstances.forEach((instances, ti) => {
      if (!instances.length) return;
      const type = treeTypes[ti];
      const trunks = new THREE.InstancedMesh(type.trunk, barkMat, instances.length);
      const foliage = new THREE.InstancedMesh(
        type.leaves,
        type.pine ? pineMat : broadleafMat,
        instances.length
      );
      trunks.frustumCulled = false;
      foliage.frustumCulled = false;
      foliage.customDepthMaterial = type.pine ? pineDepth : broadleafDepth;
      const tint = new THREE.Color();
      instances.forEach((instance, i) => {
        trunks.setMatrixAt(i, instance.matrix);
        foliage.setMatrixAt(i, instance.matrix);
        tint.setRGB(
          0.82 + instance.tint * 0.16,
          0.88 + instance.tint * 0.12,
          0.72 + instance.tint * 0.2
        );
        foliage.setColorAt(i, tint);
      });
      trunks.instanceMatrix.needsUpdate = true;
      foliage.instanceMatrix.needsUpdate = true;
      foliage.instanceColor.needsUpdate = true;
      this.scene.add(trunks, foliage);
      farMeshes.push(trunks, foliage);
    });
    this.farForest = { meshes: farMeshes };

    // bushes at the tree line (instanced to keep draw calls low)
    const bushGeo = crossedCards(1.5, 1.15, 0.05);
    const BUSH_COUNT = 240;
    const bushes = new THREE.InstancedMesh(bushGeo, bushMat, BUSH_COUNT);
    bushes.frustumCulled = false;
    bushes.receiveShadow = true;
    const bushDummy = new THREE.Object3D();
    const bushColor = new THREE.Color();
    let bushCount = 0;
    for (let i = 0; i < BUSH_COUNT; i++) {
      const a = rnd() * Math.PI * 2;
      const rr = 24 + Math.pow(rnd(), 0.7) * 84;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      if (inTownClearing(x, z) || riverDistance(x, z) < RIVER_GROUND_CLEARANCE + 1.5) continue;
      const y = terrainHeightAt(x, z);
      const scale = 0.6 + rnd() * 1.15;
      bushDummy.position.set(x, y, z);
      bushDummy.rotation.set(0, rnd() * Math.PI * 2, 0);
      bushDummy.scale.set(scale, scale * (0.85 + rnd() * 0.3), scale);
      bushDummy.updateMatrix();
      bushes.setMatrixAt(bushCount, bushDummy.matrix);
      const v = 0.82 + rnd() * 0.28;
      bushColor.setRGB(v * 0.96, v, v * 0.86);
      bushes.setColorAt(bushCount, bushColor);
      bushCount++;
    }
    bushes.count = bushCount;
    bushes.instanceMatrix.needsUpdate = true;
    if (bushes.instanceColor) bushes.instanceColor.needsUpdate = true;
    this.scene.add(bushes);
  }

  _buildGroundCover() {
    const rnd = mulberry32(4242);
    const tuftTex = makeTuftTexture();
    const flowerTex = makeFlowerTexture();
    const fernTex = makeFernTexture();

    const grassMat = new THREE.MeshStandardMaterial({
      map: tuftTex,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      roughness: 1,
      metalness: 0,
    });
    this._windify(grassMat, 0.025);

    const flowerMat = new THREE.MeshStandardMaterial({
      map: flowerTex,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 0.9,
      metalness: 0,
    });
    this._windify(flowerMat, 0.025);

    const fernMat = new THREE.MeshStandardMaterial({
      map: fernTex,
      alphaTest: 0.30,
      side: THREE.DoubleSide,
      roughness: 0.95,
      metalness: 0,
    });
    this._windify(fernMat, 0.05);

    const grassGeo = crossedCards(0.95, 0.68, 0, 1);
    grassGeo.translate(0, 0.01, 0);
    const flowerGeo = crossedCards(0.45, 0.5, 0, 1);

    const GRID = 5;
    const CHUNK_SIZE = WORLD_SIZE / GRID;
    const GRASS_COUNT = 2600;
    const GRASS_CAPACITY = Math.ceil(GRASS_COUNT * 1.6);
    const FLOWER_COUNT = 240;
    const FLOWER_CAPACITY = Math.ceil(FLOWER_COUNT * 1.6);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const originX = -WORLD_SIZE * 0.5 + gx * CHUNK_SIZE;
        const originZ = -WORLD_SIZE * 0.5 + gz * CHUNK_SIZE;
        const chunkId = gz * GRID + gx;
        const grass = new THREE.InstancedMesh(grassGeo, grassMat, GRASS_CAPACITY);
        const flowers = new THREE.InstancedMesh(flowerGeo, flowerMat, FLOWER_CAPACITY);
        for (const mesh of [grass, flowers]) {
          mesh.position.set(originX, 0, originZ);
          mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
          mesh.frustumCulled = true;
          mesh.receiveShadow = false;
        }
        grass.castShadow = false;
        let grassCount = 0;
        let flowerCount = 0;

        for (let i = 0; i < GRASS_CAPACITY; i++) {
          const x = radicalInverse(i + 1, 2) * CHUNK_SIZE;
          const z = radicalInverse(i + 1, 3) * CHUNK_SIZE;
          const worldX = originX + x;
          const worldZ = originZ + z;
          if (inTownClearing(worldX, worldZ) ||
              riverDistance(worldX, worldZ) < RIVER_GROUND_CLEARANCE) continue;
          const y = terrainHeightAt(worldX, worldZ);
          const seed = chunkId * GRASS_CAPACITY + i;
          const scale = 0.48 + hash2(seed, 91) * 0.82;
          dummy.position.set(x, y, z);
          dummy.rotation.set(0, hash2(seed, 3) * Math.PI * 2, 0);
          dummy.scale.set(scale, scale * (0.82 + hash2(seed, 53) * 0.5), scale);
          dummy.updateMatrix();
          grass.setMatrixAt(grassCount, dummy.matrix);

          const shade = 0.76 + hash2(seed, 101) * 0.42;
          color.setRGB(shade * 0.92, shade, shade * 0.78);
          grass.setColorAt(grassCount, color);
          grassCount++;
        }

        for (let i = 0; i < FLOWER_CAPACITY; i++) {
          const x = radicalInverse(i + 1, 5) * CHUNK_SIZE;
          const z = radicalInverse(i + 1, 7) * CHUNK_SIZE;
          const worldX = originX + x;
          const worldZ = originZ + z;
          if (inTownClearing(worldX, worldZ) ||
              riverDistance(worldX, worldZ) < RIVER_GROUND_CLEARANCE) continue;
          const y = terrainHeightAt(worldX, worldZ);
          const seed = chunkId * FLOWER_CAPACITY + i + 0x10000;
          const scale = 0.7 + hash2(seed, 39) * 0.72;
          dummy.position.set(x, y, z);
          dummy.rotation.set(0, hash2(seed, 21) * Math.PI * 2, 0);
          dummy.scale.set(scale, scale, scale);
          dummy.updateMatrix();
          flowers.setMatrixAt(flowerCount, dummy.matrix);

          const shade = 0.92 + hash2(seed, 57) * 0.16;
          color.setRGB(shade, shade, shade);
          flowers.setColorAt(flowerCount, color);
          flowerCount++;
        }

        grass.count = 0;
        flowers.count = 0;
        grass.instanceMatrix.needsUpdate = true;
        flowers.instanceMatrix.needsUpdate = true;
        if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
        if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
        this.scene.add(grass, flowers);
        this.groundCover.push({
          grass, flowers,
          grassCount: Math.min(GRASS_COUNT, grassCount),
          flowerCount: Math.min(FLOWER_COUNT, flowerCount),
          grassCapacity: GRASS_CAPACITY,
          flowerCapacity: FLOWER_CAPACITY,
        });
      }
    }

    // ferns around the forest edge (instanced)
    const fernGeo = crossedCards(1.5, 1.1, 0, 1);
    const FERN_COUNT = 260;
    const ferns = new THREE.InstancedMesh(fernGeo, fernMat, FERN_COUNT);
    ferns.frustumCulled = false;
    ferns.receiveShadow = true;
    const fernDummy = new THREE.Object3D();
    const fernColor = new THREE.Color();
    let fernCount = 0;
    for (let i = 0; i < FERN_COUNT; i++) {
      const a = rnd() * Math.PI * 2;
      const rr = 23 + Math.pow(rnd(), 0.75) * 74;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      if (inTownClearing(x, z) ||
          riverDistance(x, z) < RIVER_GROUND_CLEARANCE + 1.5) continue;
      const y = terrainHeightAt(x, z);
      fernDummy.position.set(x, y, z);
      fernDummy.rotation.set(0, rnd() * Math.PI * 2, 0);
      const sc = 0.65 + rnd() * 1.05;
      fernDummy.scale.set(sc, sc * (0.9 + rnd() * 0.3), sc);
      fernDummy.updateMatrix();
      ferns.setMatrixAt(fernCount, fernDummy.matrix);
      const v = 0.8 + rnd() * 0.3;
      fernColor.setRGB(v * 0.92, v, v * 0.82);
      ferns.setColorAt(fernCount, fernColor);
      fernCount++;
    }
    ferns.count = fernCount;
    ferns.instanceMatrix.needsUpdate = true;
    if (ferns.instanceColor) ferns.instanceColor.needsUpdate = true;
    this.scene.add(ferns);

    this._updateGroundCoverCounts();
  }

  _updateGroundCoverCounts() {
    const density = this._density * this._grassFactor;
    for (const chunk of this.groundCover) {
      chunk.grass.count = Math.min(chunk.grassCapacity, Math.max(1, Math.floor(chunk.grassCount * density)));
      chunk.flowers.count = Math.min(chunk.flowerCapacity, Math.max(1, Math.floor(chunk.flowerCount * density)));
      chunk.grass.boundingSphere = null;
      chunk.flowers.boundingSphere = null;
    }
  }

  _buildRocksAndLogs() {
    const rnd = mulberry32(8080);
    const rockTex = makeRockTexture();
    const rockMat = new THREE.MeshStandardMaterial({
      map: rockTex,
      color: 0xa8a8a0,
      roughness: 0.95,
      metalness: 0.02,
    });

    const rockGeos = [makeRockGeometry(3), makeRockGeometry(19), makeRockGeometry(51)];
    const MAX_ROCKS = 76;
    const rockMeshes = rockGeos.map(geo => {
      const m = new THREE.InstancedMesh(geo, rockMat, Math.ceil(MAX_ROCKS / rockGeos.length) + 2);
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
      this.scene.add(m);
      return m;
    });
    const counts = rockMeshes.map(() => 0);
    const dummy = new THREE.Object3D();
    const c = new THREE.Color();

    for (let i = 0; i < MAX_ROCKS; i++) {
      const nearSpawn = i < 10;
      const a = rnd() * Math.PI * 2;
      const rr = nearSpawn ? 7 + rnd() * 17 : 16 + Math.pow(rnd(), 0.7) * 100;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      if (inTownClearing(x, z) || riverDistance(x, z) < 10) continue;
      const y = terrainHeightAt(x, z);
      const sx = 0.35 + rnd() * (nearSpawn ? 1.8 : 1.15);
      const sy = sx * (0.52 + rnd() * 0.4);
      const sz = sx * (0.7 + rnd() * 0.6);
      const idx = i % rockMeshes.length;
      const mesh = rockMeshes[idx];
      const ci = counts[idx]++;
      dummy.position.set(x, y + sy * 0.18, z);
      dummy.rotation.set(0, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.16);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(ci, dummy.matrix);
      const v = 0.8 + rnd() * 0.28;
      c.setRGB(v, v * 1.01, v * 0.96);
      mesh.setColorAt(ci, c);

      if (sx > 0.85) {
        this._addBoxCollider(x, z, sx * 0.75, sz * 0.75, y - 0.4, y + sy * 0.85);
      }
    }
    rockMeshes.forEach((m, i) => {
      m.count = counts[i];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    });

    // fallen logs
    const barkTex = makeBarkTexture();
    const logMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x7d5f43, roughness: 1 });
    const endMat = new THREE.MeshStandardMaterial({ color: 0xc4a273, roughness: 0.9 });
    for (let i = 0; i < 7; i++) {
      const a = rnd() * Math.PI * 2;
      const rr = 22 + rnd() * 55;
      const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
      if (inTownClearing(x, z) || riverDistance(x, z) < 12) continue;
      const y = terrainHeightAt(x, z);
      const len = 3.2 + rnd() * 3.4;
      const rad = 0.25 + rnd() * 0.18;
      const geo = new THREE.CylinderGeometry(rad, rad * 1.1, len, 10, 1);
      const log = new THREE.Mesh(geo, [logMat, endMat, endMat]);
      log.rotation.z = Math.PI / 2;
      log.rotation.y = rnd() * Math.PI * 2;
      log.position.set(x, y + rad * 0.9, z);
      log.castShadow = true;
      log.receiveShadow = true;
      this.scene.add(log);
      const hx = Math.abs(Math.cos(log.rotation.y)) * len * 0.5 + rad;
      const hz = Math.abs(Math.sin(log.rotation.y)) * len * 0.5 + rad;
      this._addBoxCollider(x, z, hx, hz, y - 0.2, y + rad * 2);
    }
  }

  _buildMountains() {
    const makeRing = (radius, heightScale, baseColor, topColor, seed, segments = 170) => {
      const rnd = mulberry32(seed);
      const positions = [];
      const colors = [];
      const indices = [];
      const c1 = new THREE.Color(baseColor);
      const c2 = new THREE.Color(topColor);
      const c = new THREE.Color();

      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const x = Math.cos(a) * radius;
        const z = Math.sin(a) * radius;
        const n = fbm(Math.cos(a) * 2.1 + seed, Math.sin(a) * 2.1 - seed, 4);
        const n2 = fbm(Math.cos(a) * 6.5 + seed * 0.3, Math.sin(a) * 6.5, 3);
        const h = 8 + (n * 0.72 + n2 * 0.28) * heightScale;
        positions.push(x, -14, z, x, h, z);
        c.copy(c1); colors.push(c.r, c.g, c.b);
        c.copy(c2).lerp(new THREE.Color(0xf0f4f2), Math.max(0, (h - heightScale * 0.55) / (heightScale * 0.5)) * 0.55);
        colors.push(c.r, c.g, c.b);
        if (i > 0) {
          const k = (i - 1) * 2;
          indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 1,
        metalness: 0,
        flatShading: true,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      this.scene.add(mesh);
      return mesh;
    };

    this.mountains = [
      makeRing(370, 74, 0x3f5a4a, 0x6f8478, 3.1),
      makeRing(480, 118, 0x4b6170, 0x8fa3aa, 8.7),
    ];
  }

  _buildSign() {
    const x = 4.2, z = -5.5;
    const y = terrainHeightAt(x, z);
    const barkTex = makeBarkTexture();
    const postMat = new THREE.MeshStandardMaterial({ map: barkTex, color: 0x8a6a48, roughness: 1 });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.1, 8), postMat);
    post.position.set(x, y + 1.05, z);
    post.castShadow = true;
    post.receiveShadow = true;
    this.scene.add(post);

    const boardMat = new THREE.MeshStandardMaterial({
      map: makeSignTexture(),
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.83), boardMat);
    board.position.set(x - 0.1, y + 1.68, z + 0.02);
    board.rotation.y = Math.PI * 0.08;
    board.castShadow = true;
    this.scene.add(board);

    const back = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.87, 0.06), postMat);
    back.position.set(x - 0.1, y + 1.68, z - 0.04);
    back.rotation.y = Math.PI * 0.08;
    back.castShadow = true;
    this.scene.add(back);
    this._addBoxCollider(x, z, 0.18, 0.18, y - 0.2, y + 2.1);
  }

  _buildBirds() {
    this.birds = [];
    const rnd = mulberry32(7007);
    const mat = new THREE.LineBasicMaterial({ color: 0x263229, transparent: true, opacity: 0.72 });
    for (let i = 0; i < 6; i++) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-1.4, 0, 0),
        new THREE.Vector3(0, 0.32, 0.25),
        new THREE.Vector3(1.4, 0, 0),
      ]);
      const line = new THREE.Line(geo, mat);
      line.position.set(0, 45 + i * 2.5, 0);
      line.scale.setScalar(0.8 + i * 0.12);
      this.scene.add(line);
      const angle = rnd() * Math.PI * 2;
      const radius = 150 + rnd() * 130;
      this.birds.push({
        line,
        center: new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius),
        phase: rnd() * Math.PI * 2,
        radius: 24 + rnd() * 32,
        speed: 0.035 + rnd() * 0.02,
      });
    }
  }

  _windify(material, strength, instanced = true) {
    const uniform = this.windUniform;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = uniform;
      const phase = instanced
        ? 'instanceMatrix[3].x * 0.17 + instanceMatrix[3].z * 0.13'
        : 'modelMatrix[3].x * 0.13 + modelMatrix[3].z * 0.17';
      shader.vertexShader = 'uniform float uWindTime;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        /* glsl */`
          #include <begin_vertex>
          float windH = max(transformed.y, 0.0);
          float windPhase = uWindTime * 1.15 + ${phase};
          transformed.x += sin(windPhase) * ${strength.toFixed(4)} * windH;
          transformed.z += cos(windPhase * 0.73) * ${(strength * 0.6).toFixed(4)} * windH;
        `
      );
    };
    material.customProgramCacheKey = () => `wind-${strength.toFixed(4)}-${instanced}`;
  }

  setQuality({ quality = 'high', density = 1, shadows = true, shadowMap = 2048 } = {}) {
    this._quality = quality;
    this._density = density;
    this._shadows = shadows;

    this.sun.castShadow = shadows;
    if (this.sun.shadow.mapSize.x !== shadowMap) {
      this.sun.shadow.mapSize.set(shadowMap, shadowMap);
      if (this.sun.shadow.map) {
        this.sun.shadow.map.dispose();
        this.sun.shadow.map = null;
      }
    }

    const treeFactor = quality === 'low' ? 0.55 : quality === 'medium' ? 0.76 : 1;
    for (const set of this._treeSets) {
      const n = Math.max(1, Math.floor(set.count * treeFactor));
      for (const m of set.meshes) m.count = n;
    }
    if (this.farForest) {
      const show = quality !== 'low';
      for (const mesh of this.farForest.meshes) mesh.visible = show;
    }

    const grassFactor = quality === 'low' ? 0.35 : quality === 'medium' ? 0.65 : 1;
    this._grassFactor = grassFactor;
    this._updateGroundCoverCounts();
  }

  setFoliageDensity(density) {
    this._density = density;
    this._updateGroundCoverCounts();
  }

  setTimeOfDay(hour) {
    const legacyHours = { dawn: 6.5, morning: 9, noon: 12, golden: 17 };
    const numericHour = typeof hour === 'string' ? legacyHours[hour] : Number(hour);
    this._timeHour = Number.isFinite(numericHour) ? clamp(numericHour, 5, 20) : 9;

    const daylight = smoothstep(5.5, 8, this._timeHour) * (1 - smoothstep(17, 20, this._timeHour));
    this._daylight = daylight;
    const warm = Math.max(0,
      1 - Math.abs(this._timeHour - 6.5) / 2.5,
      1 - Math.abs(this._timeHour - 18.5) / 2.5
    );
    const angle = (this._timeHour - 6) * Math.PI / 12;

    this.sunDir.set(
      Math.sin(angle - Math.PI * 0.5) * 0.5,
      Math.max(0.025, Math.sin(angle) * 0.38),
      -0.82
    ).normalize();

    const nightZenith = new THREE.Color(0x17243b);
    const dayZenith = new THREE.Color(0x3f78b8);
    const warmHorizon = new THREE.Color(0xf0a875);
    const horizon = new THREE.Color(0x26374a).lerp(new THREE.Color(0xd8e6ea), daylight);
    horizon.lerp(warmHorizon, warm * 0.78);
    const zenith = nightZenith.lerp(dayZenith, daylight);
    zenith.lerp(new THREE.Color(0x70557a), warm * 0.32);
    const ground = new THREE.Color(0x283328).lerp(new THREE.Color(0x85906e), daylight);
    ground.lerp(new THREE.Color(0x786447), warm * 0.45);
    const sunColor = new THREE.Color(0x8da6d0).lerp(new THREE.Color(0xfff0d2), daylight);
    sunColor.lerp(new THREE.Color(0xffa46e), warm * 0.68);
    const hemiSky = new THREE.Color(0x293d62).lerp(new THREE.Color(0xbcd7e8), daylight);
    hemiSky.lerp(new THREE.Color(0xf0b180), warm * 0.45);
    const hemiGround = new THREE.Color(0x20271f).lerp(new THREE.Color(0x3c4a2c), daylight);

    this.sun.color.copy(sunColor);
    this.sun.intensity = (0.12 + daylight * 2.55) * (this._sunIntensity || 1);
    this.hemi.color.copy(hemiSky);
    this.hemi.groundColor.copy(hemiGround);
    this.hemi.intensity = 0.24 + daylight * 0.9;
    this.rim.intensity = 0.12 + daylight * 0.32;
    this.scene.fog.color.copy(horizon);
    this.scene.background.copy(horizon);
    this.skyUniforms.uZenith.value.copy(zenith);
    this.skyUniforms.uHorizon.value.copy(horizon);
    this.skyUniforms.uGround.value.copy(ground);
    this.skyUniforms.uSunColor.value.copy(sunColor);
    this.skyUniforms.uSunDir.value.copy(this.sunDir);
    this.exposure = 0.98 + daylight * 0.08;
    this._updateVillageLanterns(daylight);
  }

  setSunIntensity(value) {
    this._sunIntensity = clamp(value, 0.2, 1.8);
    this.setTimeOfDay(this._timeHour || 9);
  }

  setFogDensity(value) {
    this.scene.fog.density = clamp(value, 0.0005, 0.008);
  }

  setCloudCover(value) {
    this.skyUniforms.uCloudCover.value = clamp(value, 0, 1.5);
  }

  update(dt, player, elapsed, paused = false) {
    this.clock = elapsed;
    this.windUniform.value = elapsed;
    this.skyUniforms.uTime.value = elapsed;

    const px = player.pos.x, pz = player.pos.z, py = player.pos.y;

    this.sky.position.set(px, 0, pz);

    this.sun.position.set(px + this.sunDir.x * 95, py + this.sunDir.y * 95, pz + this.sunDir.z * 95);
    this.sun.target.position.set(px, py, pz);
    this.sun.target.updateMatrixWorld();
    this.rim.position.set(px - 70, py + 40, pz - 60);

    if (!paused) {
      this._updateBirds(elapsed);
      this._updateVillageLife(dt, elapsed);
      this._separatePlayerFromCart(player);
      this._updateVillageAmbience(elapsed);
    }
    this._animatePrizeBox(dt);
    this._animateQuizHost(dt);
  }

  _separatePlayerFromCart(player) {
    const collider = this.villageCartCollider;
    if (!collider || player.fly ||
        player.pos.y + player.height <= collider.min.y ||
        player.pos.y >= collider.max.y) return;

    const minX = collider.min.x - player.radius;
    const maxX = collider.max.x + player.radius;
    const minZ = collider.min.z - player.radius;
    const maxZ = collider.max.z + player.radius;
    if (player.pos.x <= minX || player.pos.x >= maxX ||
        player.pos.z <= minZ || player.pos.z >= maxZ) return;

    const exits = [
      { axis: 'x', value: minX, distance: player.pos.x - minX },
      { axis: 'x', value: maxX, distance: maxX - player.pos.x },
      { axis: 'z', value: minZ, distance: player.pos.z - minZ },
      { axis: 'z', value: maxZ, distance: maxZ - player.pos.z },
    ];
    exits.sort((a, b) => a.distance - b.distance);
    const exit = exits[0];
    player.pos[exit.axis] = exit.value;
    player.vel[exit.axis] = 0;
    player.root.position.copy(player.pos);
  }

  _updateBirds(elapsed) {
    for (const b of this.birds) {
      const a = elapsed * b.speed + b.phase;
      const x = b.center.x + Math.cos(a) * b.radius;
      const z = b.center.z + Math.sin(a) * b.radius;
      const y = 42 + Math.sin(a * 2.3 + b.phase) * 3 + b.phase * 1.5;
      b.line.position.set(x, y, z);
      b.line.rotation.y = -a + Math.PI / 2;
      b.line.rotation.z = Math.sin(elapsed * 2.2 + b.phase) * 0.16;
    }
  }

  terrainHeightAt(x, z) {
    return terrainHeightAt(x, z);
  }

  riverSurfaceHeightAt(x, z) {
    return riverSurfaceHeightAt(x, z);
  }

  riverDistanceAt(x, z) {
    return riverDistance(x, z);
  }

  surfaceAt(x, z, maxY = Infinity, radius = 0.34) {
    let best = terrainHeightAt(x, z);
    for (const c of this.colliders) {
      if (x + radius < c.min.x || x - radius > c.max.x) continue;
      if (z + radius < c.min.z || z - radius > c.max.z) continue;
      if (c.max.y <= maxY + 1e-4 && c.max.y > best) best = c.max.y;
    }
    return best;
  }

  groundHeightAt(x, z) {
    let best = terrainHeightAt(x, z);
    for (const c of this.colliders) {
      if (x < c.min.x || x > c.max.x || z < c.min.z || z > c.max.z) continue;
      if (c.max.y > best) best = c.max.y;
    }
    return best;
  }
}
