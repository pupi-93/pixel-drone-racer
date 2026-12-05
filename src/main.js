'use strict';
/*
 * PIXEL DRONE RACER – prototype
 * 3D without polygons: the world is a heightmap + colormap rendered with
 * per-column "voxel space" raycasting into a 320x180 pixel buffer.
 * Gates, drone and HUD are plotted pixel by pixel into the same buffer.
 */

// ============================================================ config
const W = 320, H = 180;
const MAP = 512, MASK = MAP - 1, SHIFT = 9, MAPSZ = MAP * MAP;
const FOV = 75 * Math.PI / 180;
const FOCAL = (W / 2) / Math.tan(FOV / 2);
const MAXD = 420;
const WATER = 26;
const LAPS = 3;
const GATE_COUNT = 12;
const GATE_R = 7;
const FOG_LEVELS = 8;
const G = 14;            // gravity (arcade)
const SUN_YAW = -Math.PI * 0.75, SUN_EL = 0.12;
const SEED = 1337;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16);

// ============================================================ utils
const hex = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const pack = (r, g, b) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
const packHex = h => pack(...hex(h));
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const smooth = t => t * t * (3 - 2 * t);
const wrapD = d => d - MAP * Math.round(d / MAP);
const wrapP = p => ((p % MAP) + MAP) % MAP;

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// tileable value-noise fBm, u,v in [0,1)
function makeFbm(rand, basePeriod, octaves, persistence) {
  const layers = [];
  for (let o = 0; o < octaves; o++) {
    const p = basePeriod << o, g = new Float32Array(p * p);
    for (let i = 0; i < g.length; i++) g[i] = rand();
    layers.push({ p, g });
  }
  return (u, v) => {
    let sum = 0, amp = 1, norm = 0;
    for (const { p, g } of layers) {
      const x = u * p, y = v * p, xi = Math.floor(x), yi = Math.floor(y);
      const fx = smooth(x - xi), fy = smooth(y - yi);
      const x0 = ((xi % p) + p) % p, y0 = ((yi % p) + p) % p, x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
      const a = g[y0 * p + x0], b = g[y0 * p + x1], c = g[y1 * p + x0], d = g[y1 * p + x1];
      sum += amp * ((a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy);
      norm += amp; amp *= persistence;
    }
    return sum / norm;
  };
}

// ============================================================ palette
const RAMPS = {
  water:  ['#1b1f4b', '#22336e', '#2c4f95', '#3f74b8', '#6aa4d8'],
  sand:   ['#7d5a3c', '#a67b4f', '#cfa46c', '#ead1a0'],
  grass:  ['#1c3b2a', '#275232', '#386c35', '#55893b', '#84a94a', '#b5c763'],
  forest: ['#0d2119', '#163323', '#21472b', '#2f5e31'],
  rock:   ['#2c2433', '#43384a', '#5f5263', '#857585', '#ad9ca8'],
  snow:   ['#8f8fb5', '#b8bcd8', '#e2e4f4', '#ffffff'],
  road:   ['#3a2526', '#57352f', '#78493a', '#9a6447'],
};
const SKY_HEX = ['#ffd59e', '#f9b27f', '#ea8a78', '#c96a82', '#97568a', '#634789', '#3a3672', '#24244f'];
const SKY = SKY_HEX.map(packHex);
const FOG_HEX = '#f2b58c';
const FOG = packHex(FOG_HEX);
const SUN_CORE = packHex('#fff6d8'), SUN_RIM = packHex('#ffd27a');

// ============================================================ world
const hmap = new Float32Array(MAPSZ);          // render height (water flattened)
const cmapFog = new Uint32Array(FOG_LEVELS * MAPSZ);
const minimap = new Uint32Array(64 * 64);
const CLOUD_W = 256, CLOUD_H = 48;
const clouds = new Uint32Array(CLOUD_W * CLOUD_H);
let gates = [];
let track = [];

function generateWorld(seed) {
  const rand = mulberry32(seed);
  const fbm = makeFbm(rand, 4, 7, 0.5);
  const ridge = makeFbm(rand, 8, 4, 0.55);
  const tint = makeFbm(rand, 16, 3, 0.5);
  const h = new Float32Array(MAPSZ);

  // --- base terrain
  let mn = 1e9, mx = -1e9;
  for (let y = 0; y < MAP; y++) for (let x = 0; x < MAP; x++) {
    const u = x / MAP, v = y / MAP;
    const n = fbm(u, v);
    const r = 1 - Math.abs(ridge(u, v) * 2 - 1);
    const val = n + 0.45 * r * r * n;
    h[y * MAP + x] = val;
    if (val < mn) mn = val; if (val > mx) mx = val;
  }
  for (let i = 0; i < MAPSZ; i++) h[i] = Math.pow((h[i] - mn) / (mx - mn), 1.6) * 235;

  // --- closed spline track
  const NC = 10, ctrl = [];
  for (let i = 0; i < NC; i++) {
    const a = i / NC * Math.PI * 2, rr = 150 + (rand() - 0.5) * 100;
    ctrl.push([256 + Math.cos(a) * rr, 256 + Math.sin(a) * rr * 0.85]);
  }
  const cr = (p0, p1, p2, p3, t) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  };
  const ph1 = rand() * 6.28, ph2 = rand() * 6.28;
  const SAMPLES = 1600;
  track = [];
  for (let s = 0; s < SAMPLES; s++) {
    const t = s / SAMPLES, seg = t * NC, i = Math.floor(seg), f = seg - i;
    const P = k => ctrl[(i + k + NC) % NC];
    const x = cr(P(-1)[0], P(0)[0], P(1)[0], P(2)[0], f);
    const y = cr(P(-1)[1], P(0)[1], P(1)[1], P(2)[1], f);
    const floor = WATER + 10 + 30 * (0.5 + 0.5 * Math.sin(t * Math.PI * 4 + ph1)) + 22 * (0.5 + 0.5 * Math.sin(t * Math.PI * 6 + ph2));
    track.push({ x, y, floor });
  }

  // --- carve the course into the terrain (canyons through mountains, dams over water)
  const CR = 26, CORE = 9;
  const wmax = new Float32Array(MAPSZ), flo = new Float32Array(MAPSZ);
  for (const s of track) {
    const sx = Math.round(s.x), sy = Math.round(s.y);
    for (let dy = -CR; dy <= CR; dy++) for (let dx = -CR; dx <= CR; dx++) {
      const d = Math.hypot(sx + dx - s.x, sy + dy - s.y);
      if (d >= CR) continue;
      const w = smooth(clamp((CR - d) / (CR - CORE), 0, 1));
      const idx = (((sy + dy) & MASK) << SHIFT) | ((sx + dx) & MASK);
      if (w > wmax[idx]) { wmax[idx] = w; flo[idx] = s.floor; }
    }
  }
  for (let i = 0; i < MAPSZ; i++) if (wmax[i] > 0) h[i] = h[i] * (1 - wmax[i]) + flo[i] * wmax[i];

  // --- voxel trees
  const tree = new Uint8Array(MAPSZ);
  for (let y = 0; y < MAP; y++) for (let x = 0; x < MAP; x++) {
    const i = y * MAP + x, hh = h[i];
    if (hh > WATER + 4 && hh < 120 && wmax[i] < 0.25 && rand() < 0.035 * (1 - hh / 140)) {
      tree[i] = 1;
      const th = 3 + rand() * 4;
      h[i] += th;
      // little crown
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = (((y + oy) & MASK) << SHIFT) | ((x + ox) & MASK);
        if (!tree[j] && wmax[j] < 0.25) { tree[j] = 2; h[j] = Math.max(h[j], hh + th * 0.6); }
      }
    }
  }

  // --- colors
  const R = new Uint8Array(MAPSZ), Gc = new Uint8Array(MAPSZ), B = new Uint8Array(MAPSZ);
  const ramps = {};
  for (const k in RAMPS) ramps[k] = RAMPS[k].map(hex);
  const at = (x, y) => h[((y & MASK) << SHIFT) | (x & MASK)];
  for (let y = 0; y < MAP; y++) for (let x = 0; x < MAP; x++) {
    const i = y * MAP + x, hh = h[i];
    const gx = (at(x - 1, y) - at(x + 1, y)) * 0.5, gy = (at(x, y - 1) - at(x, y + 1)) * 0.5;
    const slope = Math.hypot(gx, gy);
    let shade = clamp(0.55 + (gx + gy) * 0.09, 0, 1);
    const tv = tint(x / MAP, y / MAP);
    let ramp;
    if (hh < WATER) { ramp = ramps.water; shade = clamp(0.95 - (WATER - hh) / 22, 0.05, 0.95); }
    else if (tree[i]) { ramp = ramps.forest; shade = clamp(shade * 0.8 + (tree[i] === 1 ? 0.25 : 0), 0, 1); }
    else if (wmax[i] > 0.82) ramp = ramps.road;
    else if (hh < WATER + 3) ramp = ramps.sand;
    else if (hh > 175 && slope < 3.5) ramp = ramps.snow;
    else if (slope > 2.3 || hh > 140) ramp = ramps.rock;
    else { ramp = ramps.grass; shade = clamp(shade + (tv - 0.5) * 0.6, 0, 1); }
    let ci = Math.floor(shade * (ramp.length - 1) + BAYER[((y & 3) << 2) | (x & 3)]);
    ci = clamp(ci, 0, ramp.length - 1);
    [R[i], Gc[i], B[i]] = ramp[ci];
    hmap[i] = Math.max(hh, WATER);
  }

  // --- fog-baked colormaps (FOG_LEVELS steps, dithered at draw time)
  const [fr, fg, fb] = hex(FOG_HEX);
  for (let lv = 0; lv < FOG_LEVELS; lv++) {
    const a = lv / (FOG_LEVELS - 1), off = lv * MAPSZ;
    for (let i = 0; i < MAPSZ; i++) {
      cmapFog[off + i] = pack(
        (R[i] + (fr - R[i]) * a) | 0, (Gc[i] + (fg - Gc[i]) * a) | 0, (B[i] + (fb - B[i]) * a) | 0);
    }
  }
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) minimap[y * 64 + x] = cmapFog[(y * 8 + 4) * MAP + x * 8 + 4];

  // --- gates along the course
  gates = [];
  for (let g = 0; g < GATE_COUNT; g++) {
    const si = Math.floor((g + 0.15) / GATE_COUNT * SAMPLES);
    const a = track[(si - 4 + SAMPLES) % SAMPLES], b = track[(si + 4) % SAMPLES], s = track[si];
    const tl = Math.hypot(b.x - a.x, b.y - a.y);
    gates.push({ x: s.x, y: s.y, z: s.floor + GATE_R + 2.5, nx: (b.x - a.x) / tl, ny: (b.y - a.y) / tl });
  }

  // --- pixel clouds (cylindrical sky texture)
  const cn = makeFbm(rand, 8, 4, 0.55);
  const cLight = packHex('#ffe6cc'), cMid = packHex('#f4bfa6'), cDark = packHex('#c98a95');
  for (let y = 0; y < CLOUD_H; y++) for (let x = 0; x < CLOUD_W; x++) {
    const band = Math.sin((y / CLOUD_H) * Math.PI) * 0.9 + 0.1;
    const v = cn(x / CLOUD_W, y / CLOUD_H * 0.35) * band;
    const b = BAYER[((y & 3) << 2) | (x & 3)] * 0.04;
    clouds[y * CLOUD_W + x] = v + b > 0.5 ? (v > 0.56 ? cLight : v > 0.53 ? cMid : cDark) : 0;
  }
}

// ============================================================ screen
const canvas = document.getElementById('screen');
canvas.width = W; canvas.height = H;
const ctx = canvas.getContext('2d');
function fitCanvas() {
  const cs = getComputedStyle(document.body);
  const vw = window.visualViewport ? window.visualViewport.width : innerWidth;
  const vh = window.visualViewport ? window.visualViewport.height : innerHeight;
  const aw = vw - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = vh - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const scale = Math.max(0.1, Math.min(aw / W, ah / H));
  // integer scale when there is room for it: crisper pixels
  const s = scale >= 2 && scale % 1 < 0.15 ? Math.floor(scale) : scale;
  canvas.style.width = Math.floor(W * s) + 'px';
  canvas.style.height = Math.floor(H * s) + 'px';
}
fitCanvas();
addEventListener('resize', fitCanvas);
addEventListener('orientationchange', () => setTimeout(fitCanvas, 200));
if (window.visualViewport) visualViewport.addEventListener('resize', fitCanvas);
document.addEventListener('fullscreenchange', () => setTimeout(fitCanvas, 100));
const img = ctx.createImageData(W, H);
const buf = new Uint32Array(img.data.buffer);
const depth = new Float32Array(W * H);
// off-screen render target: the scene is rendered un-rolled, slightly larger than the
// screen, then rotated pixel-by-pixel onto the screen (true camera roll, no shearing)
const RS = Math.ceil(Math.hypot(W, H)) + 4;          // stride / max size
const rbuf = new Uint32Array(RS * RS);
const rdepth = new Float32Array(RS * RS);
let RW = W, RH = H;

function setRenderSize(roll) {
  const c = Math.abs(Math.cos(roll)), s = Math.abs(Math.sin(roll));
  RW = Math.min(RS, Math.ceil(W * c + H * s) + 2) & ~1;
  RH = Math.min(RS, Math.ceil(W * s + H * c) + 2) & ~1;
}

function compose(roll) {
  const c = Math.cos(roll), s = Math.sin(roll);
  const hx = RW / 2, hy = RH / 2;
  for (let y = 0; y < H; y++) {
    const dy = y - H / 2 + 0.5;
    let sx = hx + (-W / 2 + 0.5) * c - dy * s, sy = hy + (-W / 2 + 0.5) * s + dy * c;
    let o = y * W;
    for (let x = 0; x < W; x++, o++, sx += c, sy += s) {
      const ix = sx | 0, iy = sy | 0;
      buf[o] = (ix >= 0 && iy >= 0 && ix < RW && iy < RH) ? rbuf[iy * RS + ix] : FOG;
    }
  }
}
// render-space point -> screen point
function toScreen(px, py, roll) {
  const c = Math.cos(roll), s = Math.sin(roll), dx = px - RW / 2, dy = py - RH / 2;
  return [W / 2 + dx * c + dy * s, H / 2 - dx * s + dy * c];
}

// ------------------------------------------------------------ terrain + sky
function render(cam) {
  const cx = cam.x, cy = cam.y, cz = cam.z;
  const fx = Math.cos(cam.yaw), fy = Math.sin(cam.yaw), rx = -fy, ry = fx;
  const horizon = RH / 2 + Math.tan(cam.pitch) * FOCAL;
  const slope = 0;   // roll is applied later as a real image rotation (compose)
  cam.fx = fx; cam.fy = fy; cam.rx = rx; cam.ry = ry; cam.horizon = horizon; cam.slope = slope;

  // sun on screen
  let sunX = -999, sunY = -999, sunR = 0;
  const sdx = Math.cos(SUN_YAW), sdy = Math.sin(SUN_YAW), sd = sdx * fx + sdy * fy;
  if (sd > 0.05) {
    sunX = RW / 2 + (sdx * rx + sdy * ry) / sd * FOCAL;
    sunY = horizon - (sunX - RW / 2) * slope - Math.tan(SUN_EL) * FOCAL / sd;
    sunR = 9;
  }

  for (let x = 0; x < RW; x++) {
    const off = x - RW / 2, u = off / FOCAL;
    const dx = fx + rx * u, dy = fy + ry * u;
    const hz = horizon - off * slope;
    const bx = x & 3;
    let ybuf = RH, z = cam.near || 1, dz = 0.15 + z * 0.01;
    while (z < MAXD) {
      const px = Math.floor(cx + dx * z), py = Math.floor(cy + dy * z);
      const idx = ((py & MASK) << SHIFT) | (px & MASK);
      const sy = hz + (cz - hmap[idx]) * FOCAL / z;
      if (sy < ybuf) {
        const top = sy < 0 ? 0 : Math.ceil(sy);
        const f = z / MAXD, fl = f * Math.sqrt(f) * FOG_LEVELS;
        for (let y = top; y < ybuf; y++) {
          let lv = (fl + BAYER[((y & 3) << 2) | bx]) | 0;
          if (lv > FOG_LEVELS - 1) lv = FOG_LEVELS - 1;
          const p = y * RS + x;
          rbuf[p] = cmapFog[lv * MAPSZ + idx];
          rdepth[p] = z;
        }
        ybuf = top;
        if (ybuf <= 0) break;
      }
      z += dz; dz += 0.0045;
    }
    // sky
    if (ybuf > 0) {
      const az = cam.yaw + Math.atan(u);
      const cu = Math.floor(az / (Math.PI * 2) * CLOUD_W * 2) & (CLOUD_W - 1);
      for (let y = 0; y < ybuf; y++) {
        const p = y * RS + x;
        rdepth[p] = 1e9;
        const e = hz - y;
        if (e < 0) { rbuf[p] = FOG; continue; }
        let si = (e / H * SKY.length * 1.1 + BAYER[((y & 3) << 2) | bx]) | 0;
        if (si > SKY.length - 1) si = SKY.length - 1;
        let col = SKY[si];
        if (sunR) {
          const ddx = x - sunX, ddy = y - sunY, d2 = ddx * ddx + ddy * ddy;
          if (d2 < sunR * sunR) col = d2 < (sunR - 3) * (sunR - 3) ? SUN_CORE : SUN_RIM;
        }
        const cv = Math.floor(e / (H * 0.55) * CLOUD_H);
        if (cv < CLOUD_H) { const c = clouds[cv * CLOUD_W + cu]; if (c) col = c; }
        rbuf[p] = col;
      }
    }
  }
}

function project(cam, wx, wy, wz) {
  const relx = wrapD(wx - cam.x), rely = wrapD(wy - cam.y);
  const d = relx * cam.fx + rely * cam.fy;
  if (d < 0.5) return null;
  const sx = RW / 2 + (relx * cam.rx + rely * cam.ry) / d * FOCAL;
  const sy = cam.horizon - (sx - RW / 2) * cam.slope + (cam.z - wz) * FOCAL / d;
  return [sx, sy, d];
}

function plot(sx, sy, d, size, col) {
  const x0 = Math.round(sx - size / 2), y0 = Math.round(sy - size / 2);
  for (let y = y0; y < y0 + size; y++) {
    if (y < 0 || y >= RH) continue;
    for (let x = x0; x < x0 + size; x++) {
      if (x < 0 || x >= RW) continue;
      const p = y * RS + x;
      if (d < rdepth[p]) { rbuf[p] = col; rdepth[p] = d; }
    }
  }
}

// ------------------------------------------------------------ gates
const GC = {
  next: [packHex('#ffe14d'), packHex('#ff7b2e')],
  next2: [packHex('#ffffff'), packHex('#ffb347')],
  todo: [packHex('#4de0ff'), packHex('#2a6cff')],
  done: [packHex('#6b6278'), packHex('#3d3647')],
  pole: packHex('#2a2233'),
};

function drawGates(cam, race, time) {
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const relx = wrapD(g.x - cam.x), rely = wrapD(g.y - cam.y);
    const d = relx * cam.fx + rely * cam.fy;
    if (d < 1 || d > MAXD) continue;
    let pal;
    if (race.phase === 'title') pal = GC.todo;
    else if (i === race.nextGate) pal = (time * 6 | 0) & 1 ? GC.next : GC.next2;
    else if (race.passed.has(i)) pal = GC.done;
    else pal = GC.todo;
    const tx = -g.ny, ty = g.nx;
    const scr = GATE_R * FOCAL / d;
    const n = clamp(Math.floor(scr * 7.5), 24, 520);
    const size = Math.max(1, Math.round(1.1 * FOCAL / d));
    for (let k = 0; k < n; k++) {
      const a = k / n * Math.PI * 2, c = Math.cos(a) * GATE_R, s = Math.sin(a) * GATE_R;
      const pr = project(cam, g.x + tx * c, g.y + ty * c, g.z + s);
      if (pr) plot(pr[0], pr[1], pr[2], size, pal[((k * 16 / n) | 0) & 1]);
    }
    // pole down to the ground
    const ground = hmap[((Math.floor(g.y) & MASK) << SHIFT) | (Math.floor(g.x) & MASK)];
    const ps = Math.max(1, Math.round(0.7 * FOCAL / d));
    for (let z = g.z - GATE_R; z > ground; z -= Math.max(0.2, d / FOCAL)) {
      const pr = project(cam, g.x, g.y, z);
      if (pr) plot(pr[0], pr[1], pr[2], ps, GC.pole);
    }
  }
}

// ------------------------------------------------------------ drone sprite (chase cam)
const DRONE_SPRITE = [
  'PPPPP.......PPPPP',
  '..#...........#..',
  '..###.......###..',
  '....###RRR###....',
  '.....#KKKKK#.....',
  '.....#KLKLK#.....',
  '......#####......',
];
const DS_COL = { '#': packHex('#1e1a24'), R: packHex('#e0403a'), K: packHex('#3b3448'), L: packHex('#ff5a5a'), L2: packHex('#5a1a1a'),
  P1: packHex('#cfd6e6'), P2: packHex('#7d8499') };

function drawDroneSprite(sx, sy, roll, time, sc = 2, spin = 1) {
  const ch = DRONE_SPRITE.length, cw = DRONE_SPRITE[0].length;
  const c = Math.cos(roll), s = Math.sin(roll);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const k = DRONE_SPRITE[j][i];
    if (k === '.') continue;
    let col;
    if (k === 'P') col = spin < 0.3 ? (i % 5 === 2 ? DS_COL.P2 : DS_COL['#']) : ((i + (time * 30 * spin | 0)) & 1) ? DS_COL.P1 : DS_COL.P2;
    else if (k === 'L') col = (time * 4 | 0) & 1 ? DS_COL.L : DS_COL.L2;
    else col = DS_COL[k];
    const ox = (i - cw / 2) * sc, oy = (j - ch / 2) * sc;
    const x = Math.round(sx + ox * c - oy * s), y = Math.round(sy + ox * s + oy * c);
    fillRect(x, y, sc + 1, sc + 1, col);
  }
}

function drawShadow(cam, drone) {
  const gz = hmap[((Math.floor(drone.y) & MASK) << SHIFT) | (Math.floor(drone.x) & MASK)];
  const pr = project(cam, drone.x, drone.y, gz);
  if (!pr) return;
  const alt = drone.z - gz;
  const rw = Math.max(2, 14 - alt * 0.15) * 8 / pr[2], rh = rw * 0.4;
  const col = packHex('#1a1222');
  for (let y = Math.floor(pr[1] - rh); y <= pr[1] + rh; y++) for (let x = Math.floor(pr[0] - rw); x <= pr[0] + rw; x++) {
    if (x < 0 || y < 0 || x >= RW || y >= RH || ((x + y) & 1)) continue;
    const ex = (x - pr[0]) / rw, ey = (y - pr[1]) / rh;
    if (ex * ex + ey * ey > 1) continue;
    const p = y * RS + x;
    if (Math.abs(rdepth[p] - pr[2]) < 6) rbuf[p] = col;
  }
}

// ============================================================ HUD / pixel font
const FONT = {
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110', E: '111100110100111',
  F: '111100110100100', G: '011100101101011', H: '101101111101101', I: '111010010010111', J: '001001001101010',
  K: '101101110101101', L: '100100100100111', M: '101111111101101', N: '110101101101101', O: '010101101101010',
  P: '110101110100100', Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101', Y: '101101010010010',
  Z: '111001010100111', 0: '111101101101111', 1: '010110010010111', 2: '110001010100111', 3: '110001010001110',
  4: '101101111001001', 5: '111100110001110', 6: '011100110101010', 7: '111001010010010', 8: '010101010101010',
  9: '010101011001110', ':': '000010000010000', '.': '000000000000010', '/': '001001010100100', '-': '000000111000000',
  '!': '010010010000010', '>': '100010001010100', '<': '001010100010001', '+': '000010111010000', "'": '010010000000000',
};
const C_WHITE = packHex('#fff4e0'), C_SHADOW = packHex('#1a1026'), C_YEL = packHex('#ffe14d'),
  C_RED = packHex('#ff4a4a'), C_CYAN = packHex('#4de0ff'), C_PANEL = packHex('#1a1026'), C_GREEN = packHex('#7dff6a');

function fillRect(x, y, w, h, col) {
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) buf[yy * W + xx] = col;
}
function ditherRect(x, y, w, h, col) {
  for (let yy = Math.max(0, y); yy < Math.min(H, y + h); yy++)
    for (let xx = Math.max(0, x); xx < Math.min(W, x + w); xx++) if ((xx + yy) & 1) buf[yy * W + xx] = col;
}
const textW = (s, sc = 1) => s.length * 4 * sc - sc;
function drawText(s, x, y, col, sc = 1, shadow = true) {
  s = String(s).toUpperCase();
  for (let pass = shadow ? 0 : 1; pass < 2; pass++) {
    const o = pass === 0 ? sc : 0, c = pass === 0 ? C_SHADOW : col;
    for (let n = 0; n < s.length; n++) {
      const gl = FONT[s[n]];
      if (!gl) continue;
      for (let r = 0; r < 5; r++) for (let q = 0; q < 3; q++)
        if (gl[r * 3 + q] === '1') fillRect(x + n * 4 * sc + q * sc + o, y + r * sc + o, sc, sc, c);
    }
  }
}
const drawTextC = (s, y, col, sc = 1) => drawText(s, Math.round((W - textW(s, sc)) / 2), y, col, sc);

function fmtTime(t) {
  if (t == null) return '--:--.--';
  const m = Math.floor(t / 60), s = t - m * 60;
  return String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0');
}

function drawHud(cam, drone, race, time) {
  const spd = Math.hypot(drone.vx, drone.vy, drone.vz) * 3.6;
  const gz = hmap[((Math.floor(drone.y) & MASK) << SHIFT) | (Math.floor(drone.x) & MASK)];

  if (touch.used && innerHeight > innerWidth) {
    ditherRect(0, 0, W, 12, C_PANEL);
    drawTextC('ROTATE YOUR PHONE TO LANDSCAPE', 4, C_YEL);
  }
  if (race.phase === 'title') {
    ditherRect(0, 40, W, 96, C_PANEL);
    drawTextC('PIXEL DRONE RACER', 50, C_YEL, 3);
    drawTextC('NO POLYGONS - JUST PIXELS', 72, C_CYAN);
    drawTextC('W/S UP/DOWN   A/D TURN', 88, C_WHITE);
    drawTextC('ARROWS FLY   C CAMERA', 96, C_WHITE);
    drawTextC('R RESTART  G GHOST  M SOUND  GAMEPAD OK', 104, C_WHITE);
    drawTextC('LEFT STICK: UP/DOWN + TURN   RIGHT STICK: FLY', 111, C_CYAN);
    drawTextC('T TAKEOFF/LAND  V SPEED  F FLIP  H HEADLESS  O SETTINGS', 118, C_CYAN);
    if ((time * 2 | 0) & 1) drawTextC(touch.used ? 'TAP TO START' : 'PRESS ANY KEY OR CLICK', 126, C_YEL);
    return;
  }

  // panels
  ditherRect(2, 2, 82, 25, C_PANEL);
  drawText(`LAP ${Math.min(race.lap, LAPS)}/${LAPS}`, 5, 5, C_WHITE);
  drawText(`TIME ${fmtTime(race.time)}`, 5, 12, C_WHITE);
  drawText(`BEST ${fmtTime(race.best)}`, 5, 19, C_CYAN);
  if (race.deltaT > 0 && race.phase !== 'title') {
    const ds = fmtDelta(race.delta);
    ditherRect(W / 2 - 24, 44, 48, 15, C_PANEL);
    drawTextC(ds, 46, race.delta <= 0 ? C_GREEN : C_RED, 2);
  }
  ditherRect(W - 60, 2, 58, 11, C_PANEL);
  drawText(`GATE ${race.nextGate + 1}/${GATE_COUNT}`, W - 57, 5, C_WHITE);
  const sx0 = touch.used ? 86 : 2, sy0 = touch.used ? 2 : H - 20;
  ditherRect(sx0, sy0, 42, 18, C_PANEL);
  drawText(`SPD ${String(spd | 0).padStart(3, ' ')}`, sx0 + 3, sy0 + 3, C_WHITE);
  drawText(`ALT ${String(Math.max(0, drone.z - gz) | 0).padStart(3, ' ')}`, sx0 + 3, sy0 + 10, C_WHITE);

  // touch controls
  if (touch.used) {
    for (const [b, t] of [[BTN_SET, 'SET'], [BTN_CAM, race.cam === 'fpv' ? 'FPV' : 'CAM'], [BTN_RST, 'RST']]) {
      ditherRect(b.x, b.y, b.w, b.h, C_PANEL);
      drawText(t, b.x + ((b.w - textW(t)) >> 1), b.y + 3, C_WHITE);
    }
    for (const side of ['L', 'R']) drawStick(side);
    for (const b of TOY_BTNS) {
      let t, on = false;
      if (b.code === 'KeyT') { t = toy.state === 'landed' ? 'TAKEOFF' : 'LAND'; on = toy.state === 'landed' && race.phase === 'race' && ((time * 3 | 0) & 1); }
      else if (b.code === 'KeyV') t = `SPEED ${toy.speed}`;
      else if (b.code === 'KeyF') { t = 'FLIP'; on = !!toy.flip; }
      else { t = toy.headless ? 'HL ON' : 'HEADLS'; on = toy.headless; }
      ditherRect(b.x, b.y, b.w, b.h, C_PANEL);
      const bc = on ? C_YEL : C_WHITE;
      fillRect(b.x, b.y, b.w, 1, bc); fillRect(b.x, b.y + b.h - 1, b.w, 1, bc);
      fillRect(b.x, b.y, 1, b.h, bc); fillRect(b.x + b.w - 1, b.y, 1, b.h, bc);
      drawText(t, b.x + ((b.w - textW(t)) >> 1), b.y + 4, on ? C_YEL : C_WHITE);
    }
  }

  // crosshair (fpv)
  if (race.cam === 'fpv') {
    const cx = W / 2, cy = H / 2;
    for (let i = 3; i < 7; i++) { fillRect(cx - i - 1, cy, 1, 1, C_WHITE); fillRect(cx + i, cy, 1, 1, C_WHITE); }
    fillRect(cx, cy + 3, 1, 3, C_WHITE);
  }

  // next-gate indicator
  if (race.phase !== 'finished') {
    const g = gates[race.nextGate];
    const relx = wrapD(g.x - drone.x), rely = wrapD(g.y - drone.y);
    const dist = Math.hypot(relx, rely, g.z - drone.z);
    const ang = Math.atan2(relx * cam.rx + rely * cam.ry, relx * cam.fx + rely * cam.fy);
    const mx = Math.round(W / 2 + clamp(ang / (FOV / 2), -1, 1) * (W / 2 - 12));
    const col = Math.abs(ang) < FOV / 2 ? C_YEL : C_RED;
    for (let r = 0; r < 4; r++) fillRect(mx - 3 + r, 30 + r, 7 - r * 2, 1, col);
    const dt = `${dist | 0}M`;
    drawText(dt, mx - (textW(dt) >> 1), 36, col);
  }

  // minimap
  const mx0 = W - 68, my0 = touch.used ? 30 : H - 68;
  fillRect(mx0 - 1, my0 - 1, 66, 66, C_SHADOW);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) buf[(my0 + y) * W + mx0 + x] = minimap[y * 64 + x];
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const col = i === race.nextGate ? ((time * 6 | 0) & 1 ? C_YEL : C_RED) : race.passed.has(i) ? C_SHADOW : C_CYAN;
    fillRect(mx0 + (g.x / 8 | 0) - 1, my0 + (g.y / 8 | 0) - 1, 2, 2, col);
  }
  const dmx = mx0 + (drone.x / 8 | 0), dmy = my0 + (drone.y / 8 | 0);
  for (let i = 0; i < 5; i++) fillRect(dmx + Math.round(Math.cos(drone.yaw) * i), dmy + Math.round(Math.sin(drone.yaw) * i), 1, 1, C_WHITE);
  fillRect(dmx - 1, dmy - 1, 3, 3, C_RED);

  // center messages
  if (race.phase === 'countdown') {
    const n = Math.ceil(race.countdown);
    drawTextC(n > 0 ? String(n) : 'GO!', 60, n > 0 ? C_YEL : C_GREEN, 6);
  } else if (race.phase === 'race' && race.time < 1) {
    drawTextC('GO!', 60, C_GREEN, 6);
  }
  if (race.phase === 'race' && toy.state === 'landed' && race.msgT <= 0 && ((time * 2 | 0) & 1))
    drawTextC(touch.used ? 'TAP TAKEOFF' : 'PRESS T TO TAKE OFF', 84, C_YEL, 2);
  if (!touch.used && race.phase !== 'title')
    drawTextC(`SPEED ${toy.speed}${toy.headless ? '  HEADLESS' : ''}`, H - 8, C_WHITE);
  if (race.msgT > 0) drawTextC(race.msg, 100, race.msgCol, 2);
  if (race.phase === 'finished') {
    ditherRect(0, 50, W, 70, C_PANEL);
    drawTextC('FINISH!', 56, C_YEL, 4);
    drawTextC(`TOTAL ${fmtTime(race.time)}`, 82, C_WHITE, 2);
    drawTextC(`BEST LAP ${fmtTime(race.best)}   CRASHES ${race.crashes}`, 98, C_CYAN);
    if ((time * 2 | 0) & 1) drawTextC('PRESS R TO RACE AGAIN', 108, C_WHITE);
  }
  if (race.menu) {
    ditherRect(0, 0, W, H, C_PANEL);
    fillRect(50, 36, 220, 128, C_PANEL);
    drawTextC('SETTINGS', 42, C_YEL, 2);
    MENU_ROWS.forEach((r, i) => {
      const last = i === MENU_ROWS.length - 1;
      fillRect(r.x, r.y, r.w, r.h, C_SHADOW);
      const bc = last ? C_CYAN : C_WHITE;
      fillRect(r.x, r.y, r.w, 1, bc); fillRect(r.x, r.y + r.h - 1, r.w, 1, bc);
      fillRect(r.x, r.y, 1, r.h, bc); fillRect(r.x + r.w - 1, r.y, 1, r.h, bc);
      const t = (touch.used || last ? '' : `${i + 1}  `) + r.label();
      drawText(t, r.x + ((r.w - textW(t)) >> 1), r.y + 4, last ? C_CYAN : C_WHITE);
    });
    const hint = settings.thr === 'auto' ? 'AUTO: STICK SPRINGS BACK + HOLDS HEIGHT' : 'CLASSIC: STICK STAYS + NO HEIGHT HOLD';
    drawTextC(hint, 128, C_CYAN);
    drawTextC(touch.used ? 'TAP A ROW TO CHANGE' : 'KEYS 1-3 CHANGE   O CLOSE', 152, C_WHITE);
  }
  if (race.flash > 0) {
    const t = race.flash > 0.25 ? 3 : 1;
    fillRect(0, 0, W, t, C_RED); fillRect(0, H - t, W, t, C_RED); fillRect(0, 0, t, H, C_RED); fillRect(W - t, 0, t, H, C_RED);
  }
}

function drawStick(side) {
  let st = null;
  for (const id in touch.sticks) if (touch.sticks[id].side === side) st = touch.sticks[id];
  const [cx, cy] = st ? [st.ox, st.oy] : STICK_C[side];
  // base: dithered disc + ring + cross guide
  for (let y = -STICK_R; y <= STICK_R; y++) for (let x = -STICK_R; x <= STICK_R; x++) {
    const d2 = x * x + y * y, px = Math.round(cx + x), py = Math.round(cy + y);
    if (px < 0 || py < 0 || px >= W || py >= H) continue;
    if (d2 <= STICK_R * STICK_R && ((px + py) & 1)) buf[py * W + px] = C_PANEL;
  }
  for (let a = 0; a < 64; a++) {
    const an = a / 64 * Math.PI * 2;
    fillRect(Math.round(cx + Math.cos(an) * STICK_R), Math.round(cy + Math.sin(an) * STICK_R), 1, 1, C_WHITE);
  }
  fillRect(Math.round(cx) - 5, Math.round(cy), 11, 1, C_SHADOW); fillRect(Math.round(cx), Math.round(cy) - 5, 1, 11, C_SHADOW);
  // little labels like on a toy remote
  const lab = side === 'L' ? ['UP', 'DN', '<', '>'] : ['FWD', 'BCK', '<', '>'];
  drawText(lab[0], Math.round(cx) - (textW(lab[0]) >> 1), Math.round(cy - STICK_R - 7), C_WHITE);
  drawText(lab[2], Math.round(cx - STICK_R - 6), Math.round(cy) - 2, C_WHITE);
  drawText(lab[3], Math.round(cx + STICK_R + 3), Math.round(cy) - 2, C_WHITE);
  // knob (springs back to centre when released)
  let kx = 0, ky = side === 'L' && settings.thr === 'classic' ? -classicThr * STICK_R : 0;
  if (st) {
    kx = st.x - st.ox; ky = st.y - st.oy;
    const m = Math.hypot(kx, ky);
    if (m > STICK_R) { kx *= STICK_R / m; ky *= STICK_R / m; }
  }
  const col = side === 'L' ? C_CYAN : C_YEL, x0 = Math.round(cx + kx), y0 = Math.round(cy + ky);
  for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
    const d2 = x * x + y * y;
    if (d2 <= 36) fillRect(x0 + x, y0 + y, 1, 1, d2 > 25 ? C_SHADOW : (x + y < -3 ? C_WHITE : col));
  }
}

// ============================================================ input
const keys = new Set();
const input = { thr: 0, yaw: 0, pitch: 0, roll: 0 };
addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (!e.repeat) onPress(e.code);
  keys.add(e.code);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

// --- touch: left half = throttle/yaw stick, right half = pitch/roll stick
const touch = { used: false, sticks: {} };   // pointerId -> {side, ox, oy, x, y}
const STICK_R = 24;                          // in internal pixels
const STICK_C = { L: [38, H - 38], R: [W - 38, H - 38] };   // fixed joystick bases
const BTN_CAM = { x: W - 62, y: 16, w: 28, h: 11 }, BTN_RST = { x: W - 31, y: 16, w: 29, h: 11 };
// toy-remote buttons between the sticks
const BTN_SET = { x: W - 93, y: 16, w: 29, h: 11 };
const TOY_BTNS = ['KeyT', 'KeyV', 'KeyF', 'KeyH'].map((code, i) => ({ code, x: 80 + i * 41, y: H - 16, w: 38, h: 13 }));
const inBtn = (b, x, y) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
function goFullscreen() {
  // Android/desktop: fullscreen + landscape lock; iOS ignores this (use "Add to Home Screen")
  const el = document.documentElement;
  try {
    const p = el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : null;
    if (p && p.then) p.then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {});
  } catch (e) { /* ignore */ }
}
function toInternal(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H];
}
canvas.addEventListener('pointerdown', e => {
  canvas.focus();
  if (e.pointerType !== 'mouse') touch.used = true;
  const [x, y] = toInternal(e);
  if (race.menu) { e.preventDefault(); MENU_ROWS.forEach((r, i) => { if (inBtn(r, x, y)) menuPick(i); }); return; }
  if (race.phase === 'title') { if (touch.used) goFullscreen(); onPress('Enter'); return; }
  if (touch.used && inBtn(BTN_CAM, x, y)) { onPress('KeyC'); return; }
  if (touch.used && inBtn(BTN_RST, x, y)) { onPress('KeyR'); return; }
  if (touch.used && inBtn(BTN_SET, x, y)) { onPress('KeyO'); return; }
  if (touch.used) for (const b of TOY_BTNS) if (inBtn(b, x, y)) { e.preventDefault(); onPress(b.code); return; }
  if (race.phase === 'finished') { onPress('KeyR'); return; }
  if (e.pointerType === 'mouse') return;
  e.preventDefault();
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const side = x < W / 2 ? 'L' : 'R', [bx, by] = STICK_C[side];
  for (const id in touch.sticks) if (touch.sticks[id].side === side) delete touch.sticks[id];
  // touching near the joystick grabs it where it is; touching elsewhere puts the base under the thumb
  const near = Math.hypot(x - bx, y - by) < STICK_R * 2.2 || (side === 'L' && settings.thr === 'classic');
  touch.sticks[e.pointerId] = { side, ox: near ? bx : x, oy: near ? by : y, x, y };
});
canvas.addEventListener('pointermove', e => {
  const st = touch.sticks[e.pointerId];
  if (!st) return;
  e.preventDefault();
  [st.x, st.y] = toInternal(e);
});
const endTouch = e => { delete touch.sticks[e.pointerId]; };
canvas.addEventListener('pointerup', endTouch);
canvas.addEventListener('pointercancel', endTouch);
canvas.addEventListener('contextmenu', e => e.preventDefault());

function readInput(dt = 0) {
  const k = c => keys.has(c) ? 1 : 0;
  input.thr = k('KeyW') - k('KeyS');
  const classic = settings.thr === 'classic';
  if (classic) { classicThr = clamp(classicThr + input.thr * 1.2 * dt, -1, 1); input.thr = classicThr; }
  input.yaw = k('KeyD') - k('KeyA');
  input.pitch = k('ArrowUp') - k('ArrowDown');
  input.roll = k('ArrowRight') - k('ArrowLeft');
  for (const id in touch.sticks) {
    const st = touch.sticks[id];
    let dx = (st.x - st.ox) / STICK_R, dy = (st.y - st.oy) / STICK_R;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    // toy layout (mode 2): left = climb/sink + turn, right = forward/back + sideways
    if (st.side === 'L') { input.yaw = dx; input.thr = -dy; if (classic) classicThr = -dy; }
    else { input.roll = dx; input.pitch = -dy; }
  }
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const gp of pads) {
    if (!gp) continue;
    const ax = i => { const v = gp.axes[i] || 0; return Math.abs(v) > 0.12 ? v : 0; };
    if (ax(1)) { input.thr = -ax(1); if (classic) classicThr = input.thr; }
    if (ax(0)) input.yaw = ax(0);
    if (ax(3)) input.pitch = -ax(3);
    if (ax(2)) input.roll = ax(2);
    if (gp.buttons[9] && gp.buttons[9].pressed && !gp._start) onPress('Enter');
    gp._start = gp.buttons[9] && gp.buttons[9].pressed;
    gp._b = gp._b || [];
    ['KeyT', 'KeyF', 'KeyV', 'KeyH'].forEach((code, i) => {   // A takeoff/land, B flip, X speed, Y headless
      const pr = !!(gp.buttons[i] && gp.buttons[i].pressed);
      if (pr && !gp._b[i]) onPress(code);
      gp._b[i] = pr;
    });
    break;
  }
}

// ============================================================ audio (tiny synth)
let audio = null, muted = false;
function initAudio() {
  if (audio) return;
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const o1 = ac.createOscillator(), o2 = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain();
    o1.type = 'sawtooth'; o2.type = 'square'; f.type = 'lowpass'; f.frequency.value = 900; g.gain.value = 0;
    o1.connect(f); o2.connect(f); f.connect(g); g.connect(ac.destination); o1.start(); o2.start();
    audio = { ac, o1, o2, f, g };
  } catch (e) { audio = null; }
}
function updateAudio(thr, speed, active) {
  if (!audio) return;
  const t = audio.ac.currentTime, base = 70 + (thr + 1) * 55 + speed * 1.2;
  audio.o1.frequency.setTargetAtTime(base, t, 0.05);
  audio.o2.frequency.setTargetAtTime(base * 2.01, t, 0.05);
  audio.f.frequency.setTargetAtTime(500 + speed * 25, t, 0.1);
  audio.g.gain.setTargetAtTime(muted || !active ? 0 : 0.035 + (thr + 1) * 0.015, t, 0.08);
}
function beep(freq, dur = 0.12, vol = 0.08) {
  if (!audio || muted) return;
  const ac = audio.ac, o = ac.createOscillator(), g = ac.createGain();
  o.type = 'square'; o.frequency.value = freq; g.gain.value = vol;
  g.gain.setTargetAtTime(0, ac.currentTime + dur * 0.6, dur * 0.2);
  o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + dur + 0.2);
}

// ============================================================ game state
const drone = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, roll: 0 };
const race = {
  phase: 'title', cam: 'chase', countdown: 3, time: 0, lap: 1, lapStart: 0, best: null,
  nextGate: 0, passed: new Set(), passedCount: 0, crashes: 0, flash: 0, msg: '', msgT: 0, msgCol: 0,
};
try { const b = parseFloat(localStorage.getItem('pdr-best')); if (b > 0) race.best = b; } catch (e) { /* ignore */ }
try { const c = localStorage.getItem('pdr-cam'); if (c === 'fpv' || c === 'chase') race.cam = c; } catch (e) { /* ignore */ }
const chase = { x: 0, y: 0, z: 0, yaw: 0, dist: null };

function placeAtStart() {
  const g = gates[0];
  drone.x = wrapP(g.x - g.nx * 35); drone.y = wrapP(g.y - g.ny * 35); drone.z = groundAt(drone.x, drone.y) + 0.8;
  drone.vx = drone.vy = drone.vz = 0; drone.pitch = drone.roll = 0; drone.flipRoll = 0;
  toy.state = 'landed'; toy.spin = 0; toy.flip = null; toy.headless = false;
  drone.yaw = Math.atan2(g.ny, g.nx);
  chase.x = drone.x; chase.y = drone.y; chase.z = drone.z; chase.yaw = drone.yaw; chase.dist = null;
}

function resetRace(phase) {
  placeAtStart();
  Object.assign(race, { phase, countdown: 3, time: 0, lap: 1, lapStart: -1, nextGate: 0, passedCount: 0, crashes: 0, flash: 0, msgT: 0 });
  race.passed = new Set();
  race.delta = 0; race.deltaT = 0;
  recStart();
}

let lastCount = 4;
function onPress(code) {
  initAudio();
  if (audio && audio.ac.state === 'suspended') audio.ac.resume();
  if (race.menu) {
    const i = ['Digit1', 'Digit2', 'Digit3'].indexOf(code);
    if (i >= 0) menuPick(i);
    if (code === 'KeyO' || code === 'Escape' || code === 'Enter') { race.menu = false; saveSettings(); }
    return;
  }
  if (code === 'KeyO' && race.phase !== 'title') { race.menu = true; return; }
  if (code === 'KeyC') {
    race.cam = race.cam === 'fpv' ? 'chase' : 'fpv';
    try { localStorage.setItem('pdr-cam', race.cam); } catch (e) { /* ignore */ }
    message(race.cam === 'fpv' ? 'FPV CAM' : 'CHASE CAM', C_CYAN, 0.8);
  }
  if (code === 'KeyM') muted = !muted;
  if (code === 'KeyG') { ghostOn = !ghostOn; message(ghostOn ? 'GHOST ON' : 'GHOST OFF', C_CYAN, 0.8); }
  if (code === 'KeyR') { resetRace('countdown'); lastCount = 4; }
  if (code === 'KeyT') toyTakeoffLand();
  if (code === 'KeyF') toyFlip();
  if (code === 'KeyV') toySpeed();
  if (code === 'KeyH') toyHeadless();
  if (race.phase === 'title' && code !== 'KeyM' && code !== 'KeyC') { resetRace('countdown'); lastCount = 4; }
}

function message(text, col, t = 1.2) { race.msg = text; race.msgCol = col; race.msgT = t; }

function groundAt(x, y) { return hmap[((Math.floor(y) & MASK) << SHIFT) | (Math.floor(x) & MASK)]; }

// Toy-drone flight model ("position + altitude hold"):
//   left stick  up/down = climb/sink, left/right = turn
//   right stick up/down = fly forward/back, left/right = fly sideways
// Sticks command velocities; let go and the drone brakes and hovers in place.
// The tilt you see is derived from the acceleration, like a real stabilised drone.
// ============================================================ settings
const WIND_LV = [{ name: 'OFF', min: 0, rnd: 0, t: 5 }, { name: 'LIGHT', min: 0.3, rnd: 1.0, t: 3 }, { name: 'STRONG', min: 1.4, rnd: 2.6, t: 1.4 }];
const GLIDE_LV = [{ name: 'SHORT', rate: 2.6, brake: 22 }, { name: 'MEDIUM', rate: 1.1, brake: 9 }, { name: 'LONG', rate: 0.55, brake: 4.5 }];
const settings = { wind: 1, glide: 1, thr: 'auto' };     // thr: 'auto' (spring + altitude hold) | 'classic'
try { Object.assign(settings, JSON.parse(localStorage.getItem('pdr-settings')) || {}); } catch (e) { /* ignore */ }
function saveSettings() { try { localStorage.setItem('pdr-settings', JSON.stringify(settings)); } catch (e) { /* ignore */ } }
let classicThr = 0;            // classic throttle stick: stays where you leave it
const MENU_ROWS = [
  { label: () => `WIND: ${WIND_LV[settings.wind].name}`, act: () => { settings.wind = (settings.wind + 1) % 3; } },
  { label: () => `GLIDE: ${GLIDE_LV[settings.glide].name}`, act: () => { settings.glide = (settings.glide + 1) % 3; } },
  { label: () => `THROTTLE: ${settings.thr === 'auto' ? 'AUTO HOLD' : 'CLASSIC'}`, act: () => { settings.thr = settings.thr === 'auto' ? 'classic' : 'auto'; classicThr = toy.state === 'landed' ? 0 : 0.054; } },
  { label: () => 'CLOSE', act: () => { race.menu = false; } },
].map((r, i) => ({ ...r, x: 60, y: 58 + i * 17, w: 200, h: 13 }));
function menuPick(i) { MENU_ROWS[i].act(); saveSettings(); beep(600 + i * 80, 0.06); }

const TOY = { vFwd: 32, vBack: 16, vSide: 20, vUp: 9, yawRate: 2.1, accel: 20, brake: 9, hoverAlt: 3 };
const SPEED_MODES = [null,
  { v: 0.45, yaw: 0.7, name: 'SPEED 1 - SLOW' },
  { v: 0.72, yaw: 0.85, name: 'SPEED 2' },
  { v: 1.0, yaw: 1.0, name: 'SPEED 3 - FAST' }];
const expo = v => v * (0.35 + 0.65 * Math.abs(v));
// toy-remote state: motors, one-key takeoff/landing, speed gear, flip, headless, wind drift
const toy = { state: 'landed', spin: 0, speed: 2, headless: false, headYaw: 0, flip: null,
  wind: [0, 0], windTarget: [0, 0], windT: 0, wob: 0 };

const canFly = () => race.phase === 'race' || race.phase === 'finished';
function toyTakeoffLand() {
  if (!canFly()) return;
  if (toy.state === 'landed') { classicThr = Math.max(classicThr, 0.054); toy.state = 'takeoff'; message('TAKE OFF', C_GREEN, 0.8); beep(520, 0.08); beep(780, 0.14); }
  else if (toy.state !== 'landing') { toy.state = 'landing'; toy.flip = null; message('LANDING', C_CYAN, 0.8); beep(780, 0.08); beep(520, 0.14); }
}
function toySpeed() { toy.speed = toy.speed % 3 + 1; message(SPEED_MODES[toy.speed].name, C_YEL, 0.9); beep(300 + toy.speed * 220, 0.08); }
function toyFlip() {
  if (toy.state !== 'flying' || toy.flip) return;
  if (drone.z - groundAt(drone.x, drone.y) < 3.5) { message('TOO LOW TO FLIP', C_RED, 0.8); return; }
  toy.flip = { t: 0, dir: input.roll < -0.2 ? -1 : 1 };
  message('FLIP!', C_YEL, 0.6); beep(900, 0.07); beep(1300, 0.12);
}
function toyHeadless() {
  toy.headless = !toy.headless; toy.headYaw = drone.yaw;
  message(toy.headless ? 'HEADLESS ON' : 'HEADLESS OFF', C_CYAN, 0.9); beep(toy.headless ? 880 : 440, 0.08);
}

function updateDrone(dt) {
  const ground0 = groundAt(drone.x, drone.y) + 0.8;
  const sm = SPEED_MODES[toy.speed];
  toy.spin += ((toy.state === 'landed' ? 0 : 1) - toy.spin) * Math.min(1, dt * 3);   // motor spin-up/down
  toy.wob += dt;

  // gentle, slowly changing breeze: a toy drone without GPS drifts with it
  toy.windT -= dt;
  if (toy.windT <= 0) {
    const wl = WIND_LV[settings.wind];
    toy.windT = wl.t + Math.random() * wl.t * 1.3;
    const a = Math.random() * Math.PI * 2, m = wl.min + Math.random() * wl.rnd;
    toy.windTarget = [Math.cos(a) * m, Math.sin(a) * m];
  }
  toy.wind[0] += (toy.windTarget[0] - toy.wind[0]) * Math.min(1, dt * 0.5);
  toy.wind[1] += (toy.windTarget[1] - toy.wind[1]) * Math.min(1, dt * 0.5);

  if (toy.state === 'landed') {
    drone.vx = drone.vy = drone.vz = 0; drone.z = ground0;
    drone.pitch *= 0.8; drone.roll *= 0.8; drone.flipRoll = 0;
    if (input.thr > 0.6 && canFly()) toyTakeoffLand();      // stick up also takes off
    return [drone.x, drone.y, drone.z];
  }

  let thr = input.thr, pit = input.pitch, rol = input.roll, yw = input.yaw;
  const ready = toy.spin > 0.8;
  if (toy.flip || !ready) { thr = pit = rol = yw = 0; }
  if (toy.state === 'takeoff') { thr = 0; pit *= 0.3; rol *= 0.3; }
  if (toy.state === 'landing') { thr = 0; pit *= 0.4; rol *= 0.4; yw *= 0.5; }

  drone.yaw += expo(yw) * TOY.yawRate * sm.yaw * dt;
  const fx = Math.cos(drone.yaw), fy = Math.sin(drone.yaw), rx = -fy, ry = fx;
  // headless: right stick is relative to the pilot's heading, not the drone's nose
  const ref = toy.headless ? toy.headYaw : drone.yaw;
  const hx = Math.cos(ref), hy = Math.sin(ref), hrx = -hy, hry = hx;

  const p = expo(pit), r = expo(rol);
  const vf = (p > 0 ? p * TOY.vFwd : p * TOY.vBack) * sm.v, vs = r * TOY.vSide * sm.v;
  const tvx = hx * vf + hrx * vs + toy.wind[0], tvy = hy * vf + hry * vs + toy.wind[1];
  const active = Math.abs(p) + Math.abs(r) > 0.02;
  // stick released: the drone levels out and glides to a stop instead of braking instantly
  const gl = GLIDE_LV[settings.glide], rate = active ? 2.2 : gl.rate;
  let ax = (tvx - drone.vx) * rate, ay = (tvy - drone.vy) * rate;
  const amax = active ? TOY.accel : gl.brake, al = Math.hypot(ax, ay);
  if (al > amax) { ax *= amax / al; ay *= amax / al; }
  drone.vx += ax * dt; drone.vy += ay * dt;

  let tvz;
  if (toy.state === 'takeoff') {
    tvz = ready ? 3.5 : 0;
    if (drone.z >= ground0 + TOY.hoverAlt) { toy.state = 'flying'; }
  } else if (toy.state === 'landing') tvz = -2.6;
  else tvz = expo(thr) * TOY.vUp * (0.6 + 0.4 * sm.v);
  if (toy.flip) tvz = toy.flip.t < 0.4 ? -3 : 2;
  if (settings.thr === 'classic' && toy.state === 'flying' && !toy.flip) {
    // no altitude hold: stick = motor power, centre ~ slowly sinking, you manage the height yourself
    drone.vz += (thr * 13 - 0.7 - drone.vz * 0.9) * dt;
  } else drone.vz += (tvz - drone.vz) * Math.min(1, dt * 4);

  // 360° flip
  if (toy.flip) {
    toy.flip.t += dt;
    const f = Math.min(1, toy.flip.t / 0.7);
    drone.flipRoll = toy.flip.dir * Math.PI * 2 * smooth(f);
    if (f >= 1) { toy.flip = null; drone.flipRoll = 0; }
  } else drone.flipRoll = 0;

  // visual tilt: lean into the acceleration + travel direction + a little hover wobble
  const af = ax * fx + ay * fy, as = ax * rx + ay * ry;
  const sf = drone.vx * fx + drone.vy * fy, ss = drone.vx * rx + drone.vy * ry;
  const wob = ready ? 1 : 0;
  const tp = clamp(af / G * 0.8 + sf / TOY.vFwd * 0.3, -0.65, 0.65) + wob * 0.025 * Math.sin(toy.wob * 7.3);
  const tr = clamp(as / G * 0.8 + ss / TOY.vSide * 0.25, -0.65, 0.65) + wob * 0.03 * Math.sin(toy.wob * 5.1 + 1);
  const k = Math.min(1, dt * 8);
  drone.pitch += (tp - drone.pitch) * k;
  drone.roll += (tr - drone.roll) * k;

  const px = drone.x, py = drone.y, pz = drone.z;
  drone.x = wrapP(drone.x + drone.vx * dt);
  drone.y = wrapP(drone.y + drone.vy * dt);
  drone.z = Math.min(330, drone.z + drone.vz * dt);

  // terrain collision
  const ground = groundAt(drone.x, drone.y) + 0.8;
  if (drone.z < ground) {
    const speed = Math.hypot(drone.vx, drone.vy, drone.vz);
    const wall = ground - pz > 1.5;
    if (speed > 13 || wall) {
      race.crashes++; race.flash = 0.5;
      message('CRASH!', C_RED, 0.8); beep(90, 0.3, 0.12);
      drone.x = px; drone.y = py;
      drone.vx *= -0.3; drone.vy *= -0.3; drone.vz = Math.abs(drone.vz) * 0.3 + 2;
      drone.z = Math.max(ground, pz);
    } else {
      drone.z = ground; drone.vz = Math.max(0, drone.vz);
      drone.vx *= 1 - Math.min(1, dt * 3); drone.vy *= 1 - Math.min(1, dt * 3);
    }
  }
  if (toy.state === 'landing' && drone.z <= groundAt(drone.x, drone.y) + 0.85) {
    toy.state = 'landed'; classicThr = 0; message('LANDED', C_WHITE, 0.8);
  }
  return [px, py, pz];
}

// ============================================================ ghost (best lap replay)
const GHOST_HZ = 20;
const GHOST_KEY = 'pdr-ghost-' + SEED;
let ghost = null;            // { lap, splits: [], s: [x,y,z,yaw,roll, ...] }
let ghostOn = true;
const rec = { s: [], splits: [], acc: 0 };
try {
  const g = JSON.parse(localStorage.getItem(GHOST_KEY));
  if (g && g.lap > 0 && Array.isArray(g.s) && g.s.length >= 10) ghost = g;
} catch (e) { /* ignore */ }

function recStart() { rec.s = []; rec.splits = []; rec.acc = 1 / GHOST_HZ; }
function recSample(dt) {
  rec.acc += dt;
  while (rec.acc >= 1 / GHOST_HZ) {
    rec.acc -= 1 / GHOST_HZ;
    rec.s.push(+drone.x.toFixed(2), +drone.y.toFixed(2), +drone.z.toFixed(2), +drone.yaw.toFixed(3), +drone.roll.toFixed(3));
  }
}
function recFinish(lapTime) {
  if (ghost && lapTime >= ghost.lap) return false;
  rec.s.push(+drone.x.toFixed(2), +drone.y.toFixed(2), +drone.z.toFixed(2), +drone.yaw.toFixed(3), +drone.roll.toFixed(3));
  ghost = { lap: lapTime, splits: rec.splits.slice(), s: rec.s.slice() };
  try { localStorage.setItem(GHOST_KEY, JSON.stringify(ghost)); } catch (e) { /* ignore */ }
  return true;
}
// interpolated ghost state at time t into its lap, or null when it has finished
function ghostAt(t) {
  if (!ghost || t < 0) return null;
  const n = ghost.s.length / 5, f = t * GHOST_HZ, i = Math.floor(f);
  if (i >= n - 1) return null;
  const a = i * 5, b = a + 5, k = f - i, S = ghost.s;
  let dyaw = S[b + 3] - S[a + 3];
  dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
  return {
    x: wrapP(S[a] + wrapD(S[b] - S[a]) * k), y: wrapP(S[a + 1] + wrapD(S[b + 1] - S[a + 1]) * k),
    z: S[a + 2] + (S[b + 2] - S[a + 2]) * k, yaw: S[a + 3] + dyaw * k, roll: S[a + 4] + (S[b + 4] - S[a + 4]) * k,
  };
}
const GHOST_PAL = { '#': packHex('#2a6cff'), R: packHex('#9ff3ff'), K: packHex('#4de0ff'), L: packHex('#ffffff'), P: packHex('#c8f8ff') };
// ghost drone drawn in world space (depth-tested, checker-dithered = "transparent")
function drawGhost(cam, time) {
  if (!ghostOn || race.phase !== 'race' || race.lapStart < 0) return null;
  const g = ghostAt(race.time - race.lapStart);
  if (!g) return null;
  const pr = project(cam, g.x, g.y, g.z);
  if (!pr || pr[2] < 1.5) return null;
  const [cx, cy, d] = pr;
  const sc = Math.max(0.7, FOCAL / d * (2.8 / 17));   // ~2.8 m wide, never smaller than a few pixels
  const size = Math.max(1, Math.ceil(sc));
  const ch = DRONE_SPRITE.length, cw = DRONE_SPRITE[0].length;
  // seen from the side/front the sprite shrinks horizontally a bit
  const rel = Math.atan2(Math.sin(g.yaw - cam.yaw), Math.cos(g.yaw - cam.yaw));
  const squash = 0.55 + 0.45 * Math.abs(Math.cos(rel));
  const c = Math.cos(g.roll * 0.75), s = Math.sin(g.roll * 0.75);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    const k = DRONE_SPRITE[j][i];
    if (k === '.') continue;
    const ox = (i - cw / 2) * sc * squash, oy = (j - ch / 2) * sc;
    const x0 = Math.round(cx + ox * c - oy * s), y0 = Math.round(cy + ox * s + oy * c);
    const col = GHOST_PAL[k] || GHOST_PAL['#'];
    for (let y = y0; y < y0 + size; y++) {
      if (y < 0 || y >= RH) continue;
      for (let x = x0; x < x0 + size; x++) {
        if (x < 0 || x >= RW || (k !== '#' && k !== 'P' && ((x + y + (time * 20 | 0)) & 1))) continue;
        const p = y * RS + x;
        if (d < rdepth[p]) rbuf[p] = col;
      }
    }
  }
  return [cx, cy - ch / 2 * sc - 3, d];
}

function fmtDelta(d) { return (d < 0 ? '-' : '+') + Math.abs(d).toFixed(2); }

function checkGate(px, py, pz) {
  const g = gates[race.nextGate];
  const s0 = wrapD(px - g.x) * g.nx + wrapD(py - g.y) * g.ny;
  const s1 = wrapD(drone.x - g.x) * g.nx + wrapD(drone.y - g.y) * g.ny;
  if (!(s0 < 0 && s1 >= 0)) return;
  const t = s0 / (s0 - s1);
  const ix = wrapD(px - g.x) + wrapD(drone.x - px) * t, iy = wrapD(py - g.y) + wrapD(drone.y - py) * t;
  const iz = pz + (drone.z - pz) * t - g.z;
  const lat = ix * -g.ny + iy * g.nx;
  if (Math.hypot(lat, iz) > GATE_R) return;

  race.passed.add(race.nextGate);
  race.passedCount++;
  if (race.nextGate === 0 && race.passedCount === 1) { race.lapStart = race.time; recStart(); }   // flying start
  const lapT = race.time - race.lapStart;
  if (race.nextGate !== 0) {
    rec.splits[race.nextGate] = lapT;
    const ref = ghost && ghost.splits[race.nextGate];
    if (ref != null) { const dlt = lapT - ref; race.delta = dlt; race.deltaT = 1.6; }
  }
  if (race.nextGate === 0 && race.passedCount > 1) {
    const lapTime = race.time - race.lapStart;
    if (ghost) { race.delta = lapTime - ghost.lap; race.deltaT = 2.2; }
    const newGhost = recFinish(lapTime);
    race.lapStart = race.time;
    recStart();
    if (race.best == null || lapTime < race.best) {
      race.best = lapTime;
      try { localStorage.setItem('pdr-best', String(lapTime)); } catch (e) { /* ignore */ }
      message(`NEW BEST ${fmtTime(lapTime)}`, C_GREEN, 2);
    } else if (newGhost) {
      message(`NEW GHOST ${fmtTime(lapTime)}`, C_CYAN, 2);
    } else message(`LAP ${fmtTime(lapTime)}`, C_WHITE, 2);
    race.lap++;
    if (race.lap > LAPS) { race.phase = 'finished'; beep(880, 0.4); beep(1320, 0.6); return; }
    race.passed = new Set([0]);
    beep(1046, 0.2);
  } else beep(660 + race.nextGate * 30, 0.08);
  race.nextGate = (race.nextGate + 1) % GATE_COUNT;
}

function update(dt, time) {
  readInput(dt);
  if (race.menu) { updateAudio(0, 0, false); return; }
  if (race.msgT > 0) race.msgT -= dt;
  if (race.flash > 0) race.flash -= dt;

  if (race.phase === 'title') {
    drone.yaw += dt * 0.15;
  } else if (race.phase === 'countdown') {
    race.countdown -= dt;
    const n = Math.ceil(race.countdown);
    if (n !== lastCount) { lastCount = n; beep(n > 0 ? 440 : 880, n > 0 ? 0.12 : 0.3); }
    if (race.countdown <= 0) race.phase = 'race';
  } else if (race.phase === 'race') {
    race.time += dt;
    if (race.deltaT > 0) race.deltaT -= dt;
    const [px, py, pz] = updateDrone(dt);
    recSample(dt);
    checkGate(px, py, pz);
  } else if (race.phase === 'finished') {
    updateDrone(dt);
  }
  updateAudio(input.thr * toy.spin - (1 - toy.spin) * 0.8, Math.hypot(drone.vx, drone.vy), (race.phase === 'race' || race.phase === 'finished') && toy.spin > 0.05);
}

function camera(dt) {
  const shake = race.flash > 0 ? race.flash * 0.06 : 0;
  const sh = () => (Math.random() - 0.5) * shake;
  if (race.phase === 'title') {
    return { x: drone.x, y: drone.y, z: drone.z + 2.5, yaw: drone.yaw, pitch: 0.12, roll: 0 };
  }
  if (race.cam === 'fpv') {
    // camera fixed to the drone, but softened so the picture stays readable
    return { x: drone.x, y: drone.y, z: drone.z + 0.3, yaw: drone.yaw + sh(),
      pitch: 0.1 - drone.pitch * 0.3 + sh(), roll: drone.roll * 0.6 + (drone.flipRoll || 0) + sh() };
  }
  // stable chase camera: level horizon, smooth frame-rate independent follow
  const k = 1 - Math.exp(-dt * 6), kz = 1 - Math.exp(-dt * 8);
  let dy = drone.yaw - chase.yaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  chase.yaw += dy * k;
  // camera collision: pull in closer when terrain blocks the line behind the drone
  const bx = -Math.cos(chase.yaw), by = -Math.sin(chase.yaw);
  let dist = 11;
  for (let t = 1; t <= 11; t += 0.5) {
    const h = groundAt(drone.x + bx * t, drone.y + by * t);
    if (h + 1.5 > drone.z + 3.5 * t / 11 + 0.8) { dist = Math.max(2.5, t - 1); break; }
  }
  chase.dist = chase.dist == null ? dist : chase.dist + (dist - chase.dist) * (dist < chase.dist ? 0.5 : k);
  chase.x = wrapP(drone.x + bx * chase.dist);
  chase.y = wrapP(drone.y + by * chase.dist);
  let gmax = groundAt(chase.x, chase.y);
  for (let a = 0; a < 8; a++) gmax = Math.max(gmax, groundAt(chase.x + Math.cos(a * 0.785) * 3, chase.y + Math.sin(a * 0.785) * 3));
  const zt = Math.max(drone.z + 3.5 * chase.dist / 11 + (toy.state === 'landed' ? 2.5 : 0), gmax + 1.8);
  chase.z += (zt - chase.z) * kz;
  if (chase.z < groundAt(chase.x, chase.y) + 1.2) chase.z = groundAt(chase.x, chase.y) + 1.2;

  return { x: chase.x, y: chase.y, z: chase.z, yaw: chase.yaw + sh(), pitch: -0.12 + sh(), roll: sh(), near: 2.5 };
}

// ============================================================ main loop
generateWorld(SEED);
placeAtStart();

let last = performance.now(), clock = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now; clock += dt;
  update(dt, clock);
  const cam = camera(dt);
  setRenderSize(cam.roll);
  render(cam);
  drawGates(cam, race, clock);
  const gpos = drawGhost(cam, clock);
  const chaseView = race.cam === 'chase' && race.phase !== 'title';
  if (chaseView) drawShadow(cam, drone);
  compose(cam.roll);
  if (chaseView) {
    const pr = project(cam, drone.x, drone.y, drone.z);
    if (pr) { const [sx, sy] = toScreen(pr[0], pr[1], cam.roll); drawDroneSprite(sx, sy, drone.roll * 0.75 + (drone.flipRoll || 0) - cam.roll, clock, clamp(Math.round(22 / pr[2]), 2, 5), toy.spin); }
  }
  if (gpos && gpos[2] < 120) {
    const [gx, gy] = toScreen(gpos[0], gpos[1], cam.roll);
    drawText('GHOST', Math.round(gx) - 9, Math.round(gy) - 5, C_CYAN);
  }
  drawHud(cam, drone, race, clock);
  ctx.putImageData(img, 0, 0);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// debug/testing hook
window.__pdr = { drone, race, gates, input, onPress, toy, get track() { return track; } };
