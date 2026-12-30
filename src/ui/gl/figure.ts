import type { Role } from '../../engine';
import type { V3 } from './math';

/**
 * The SYNOCHÍ player figures: one original footballer, eight poses.
 * Each figure is described as a solid (a signed distance field built from
 * limbs, torso, head and so on) and turned into a smooth mesh by surface nets,
 * so the game needs no model files. The figure faces -z.
 */
export interface Mesh {
  /** pos(3) normal(3) material weights(7) */
  data: Float32Array;
  index: Uint32Array;
}
export const STRIDE = 13;

/** Material slots, shaded with per-player colours. */
export const MAT = { shirt: 0, shorts: 1, skin: 2, hair: 3, sock: 4, boot: 5, trim: 6 } as const;

interface Pose {
  hip: V3;
  chest: V3;
  /** [right, left] */
  knee: [V3, V3];
  foot: [V3, V3];
  elbow: [V3, V3];
  hand: [V3, V3];
  toe?: [V3, V3];
}

const FLAT: [V3, V3] = [[0.02, -0.015, -0.11], [-0.02, -0.015, -0.11]];

const POSES: Record<Role, Pose> = {
  // Set for a save: knees bent, arms spread, gloves open.
  GK: { hip: [0, 0.44, 0.04], chest: [0, 0.76, -0.04], knee: [[0.17, 0.26, -0.07], [-0.17, 0.26, -0.07]], foot: [[0.2, 0.05, 0.02], [-0.2, 0.05, 0.02]], elbow: [[0.29, 0.73, -0.06], [-0.29, 0.73, -0.06]], hand: [[0.4, 0.92, -0.11], [-0.4, 0.92, -0.11]] },
  // A wall: feet planted, hands on hips.
  CB: { hip: [0, 0.5, 0], chest: [0, 0.83, 0], knee: [[0.12, 0.28, -0.02], [-0.12, 0.28, -0.02]], foot: [[0.14, 0.05, 0.02], [-0.14, 0.05, 0.02]], elbow: [[0.31, 0.68, 0.06], [-0.31, 0.68, 0.06]], hand: [[0.15, 0.55, -0.05], [-0.15, 0.55, -0.05]] },
  // Jogging up the line.
  FB: { hip: [0, 0.49, 0], chest: [0, 0.82, -0.04], knee: [[0.09, 0.31, -0.15], [-0.09, 0.26, 0.05]], foot: [[0.09, 0.1, -0.09], [-0.09, 0.06, 0.2]], elbow: [[0.24, 0.67, 0.12], [-0.24, 0.67, -0.07]], hand: [[0.2, 0.62, -0.02], [-0.17, 0.75, -0.21]], toe: [[0.01, -0.01, -0.11], [0, -0.05, -0.09]] },
  // Low and braced, ready to win the ball.
  DM: { hip: [0, 0.45, 0.03], chest: [0, 0.76, -0.06], knee: [[0.16, 0.27, -0.1], [-0.15, 0.25, 0.02]], foot: [[0.17, 0.05, -0.05], [-0.18, 0.05, 0.13]], elbow: [[0.28, 0.6, -0.03], [-0.28, 0.6, -0.03]], hand: [[0.31, 0.5, -0.19], [-0.31, 0.5, -0.19]] },
  // Directing play: one arm out, picking the pass.
  MF: { hip: [0, 0.5, 0], chest: [0, 0.83, -0.01], knee: [[0.09, 0.28, -0.05], [-0.1, 0.28, 0]], foot: [[0.11, 0.05, -0.05], [-0.12, 0.05, 0.05]], elbow: [[0.27, 0.82, -0.12], [-0.23, 0.65, 0.03]], hand: [[0.32, 0.9, -0.32], [-0.21, 0.52, -0.11]] },
  // On the turn, arms out for balance, toe down.
  AM: { hip: [0, 0.5, 0.01], chest: [0.02, 0.83, -0.02], knee: [[0.13, 0.33, -0.13], [-0.08, 0.28, 0.02]], foot: [[0.17, 0.12, -0.12], [-0.09, 0.05, 0.06]], elbow: [[0.3, 0.76, 0.05], [-0.3, 0.72, 0.02]], hand: [[0.42, 0.67, -0.05], [-0.43, 0.79, 0.0]], toe: [[0.03, -0.06, -0.09], [-0.03, -0.015, -0.11]] },
  // Full sprint.
  WG: { hip: [0, 0.51, 0.02], chest: [0, 0.81, -0.12], knee: [[0.09, 0.4, -0.2], [-0.09, 0.31, 0.12]], foot: [[0.09, 0.18, -0.14], [-0.09, 0.2, 0.31]], elbow: [[0.23, 0.68, 0.1], [-0.23, 0.68, -0.2]], hand: [[0.21, 0.55, 0.0], [-0.16, 0.83, -0.33]], toe: [[0.01, -0.02, -0.11], [0, -0.1, -0.04]] },
  // Leg drawn back to strike.
  FW: { hip: [0, 0.5, 0], chest: [-0.03, 0.82, -0.06], knee: [[0.12, 0.34, 0.12], [-0.08, 0.27, -0.05]], foot: [[0.15, 0.24, 0.33], [-0.1, 0.05, 0]], elbow: [[0.27, 0.76, 0.1], [-0.31, 0.79, -0.09]], hand: [[0.36, 0.65, 0.16], [-0.43, 0.92, -0.16]], toe: [[0.02, -0.1, 0.02], [-0.02, -0.015, -0.11]] },
};

type Prim = (x: number, y: number, z: number) => number;

/** Round cone from a to b. */
function limb(a: V3, b: V3, ra: number, rb: number): Prim {
  const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1e-6;
  return (x, y, z) => {
    const px = x - a[0], py = y - a[1], pz = z - a[2];
    const t = Math.max(0, Math.min(1, (px * d[0] + py * d[1] + pz * d[2]) / dd));
    return Math.hypot(px - d[0] * t, py - d[1] * t, pz - d[2] * t) - (ra + (rb - ra) * t);
  };
}
/** Same, flattened front to back (torso, hips). */
function slab(a: V3, b: V3, ra: number, rb: number, flat: number): Prim {
  const f = limb([a[0], a[1], a[2] / flat], [b[0], b[1], b[2] / flat], ra, rb);
  return (x, y, z) => f(x, y, z / flat) * flat;
}
function ball(c: V3, r: V3): Prim {
  const m = Math.min(r[0], r[1], r[2]);
  return (x, y, z) => (Math.hypot((x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2]) - 1) * m;
}
const at = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

function solid(role: Role): Array<[number, Prim]> {
  const p = POSES[role];
  const out: Array<[number, Prim]> = [];
  const { hip, chest } = p;
  const waist = at(hip, chest, 0.35);
  out.push([MAT.shirt, slab(add(waist, [0, -0.06, 0]), add(chest, [0, -0.03, 0]), 0.122, 0.15, 0.7)]);
  out.push([MAT.shirt, limb(add(chest, [0.1, 0.05, 0]), add(chest, [-0.1, 0.05, 0]), 0.073, 0.073)]);
  out.push([MAT.shorts, slab(add(hip, [0.045, -0.01, 0]), add(hip, [-0.045, -0.01, 0]), 0.118, 0.118, 0.86)]);
  const neck = add(chest, [0, 0.12, -0.005]);
  out.push([MAT.trim, ball(add(chest, [0, 0.105, 0]), [0.072, 0.026, 0.066])]);
  out.push([MAT.skin, limb(neck, add(neck, [0, 0.07, -0.01]), 0.045, 0.045)]);
  const head = add(neck, [0, 0.15, -0.025]);
  out.push([MAT.skin, ball(head, [0.1, 0.118, 0.108])]);
  out.push([MAT.skin, ball(add(head, [0, -0.052, -0.03]), [0.066, 0.062, 0.07])]);
  out.push([MAT.skin, ball(add(head, [0, -0.012, -0.108]), [0.016, 0.024, 0.02])]);
  out.push([MAT.skin, ball(add(head, [0.1, -0.012, 0.008]), [0.016, 0.028, 0.022])]);
  out.push([MAT.skin, ball(add(head, [-0.1, -0.012, 0.008]), [0.016, 0.028, 0.022])]);
  out.push([MAT.hair, ball(add(head, [0, 0.035, 0.022]), [0.108, 0.104, 0.108])]);
  out.push([MAT.hair, ball(add(head, [0, 0.092, -0.035]), [0.082, 0.05, 0.08])]);
  for (const i of [0, 1] as const) {
    const s = i ? -1 : 1;
    const sh = add(chest, [0.15 * s, 0.045, 0]);
    const el = p.elbow[i], ha = p.hand[i];
    const cuff = at(sh, el, 0.72);
    out.push([MAT.shirt, limb(sh, cuff, 0.066, 0.062)]);
    out.push([MAT.trim, limb(at(sh, el, 0.8), at(sh, el, 0.86), 0.06, 0.058)]);
    out.push([MAT.skin, limb(el, ha, 0.043, 0.034)]);
    out.push([MAT.skin, limb(cuff, el, 0.043, 0.043)]);
    if (role === 'GK') out.push([MAT.trim, ball(add(ha, [0, 0.02, -0.01]), [0.062, 0.07, 0.046])]);
    else out.push([MAT.skin, ball(ha, [0.042, 0.046, 0.04])]);
    const hj = add(hip, [0.068 * s, -0.04, 0]);
    const kn = p.knee[i], ft = p.foot[i];
    out.push([MAT.shorts, limb(hj, at(hj, kn, 0.6), 0.088, 0.092)]);
    out.push([MAT.skin, limb(at(hj, kn, 0.55), kn, 0.064, 0.05)]);
    out.push([MAT.skin, limb(kn, at(kn, ft, 0.2), 0.05, 0.05)]);
    out.push([MAT.trim, limb(at(kn, ft, 0.22), at(kn, ft, 0.27), 0.056, 0.056)]);
    out.push([MAT.sock, limb(at(kn, ft, 0.33), at(kn, ft, 0.92), 0.056, 0.041)]);
    const toe = add(ft, (p.toe ?? FLAT)[i]);
    out.push([MAT.boot, limb(add(ft, [0, -0.008, 0.015]), toe, 0.047, 0.038)]);
  }
  return out;
}

/** Naive surface nets over the figure's distance field. */
export function buildFigure(role: Role, step = 0.024): Mesh {
  const prims = solid(role);
  const n = prims.length;
  const K = 0.016; // soft blend where parts meet
  const field = (x: number, y: number, z: number) => {
    let d = 9;
    for (let i = 0; i < n; i++) {
      const e = prims[i][1](x, y, z);
      const h = Math.max(K - Math.abs(d - e), 0) / K;
      d = Math.min(d, e) - h * h * K * 0.25;
    }
    return d;
  };
  const lo: V3 = [-0.54, -0.05, -0.48];
  const nx = Math.ceil(1.08 / step) + 1, ny = Math.ceil(1.32 / step) + 1, nz = Math.ceil(0.96 / step) + 1;
  const g = new Float32Array(nx * ny * nz);
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        // Far from the surface the exact value does not matter: skip ahead.
        const d = field(lo[0] + i * step, lo[1] + j * step, lo[2] + k * step);
        g[id(i, j, k)] = d;
        let skip = Math.floor(Math.abs(d) / step / 1.7) - 1;
        while (skip-- > 0 && i + 1 < nx) g[id(++i, j, k)] = d;
      }
  const vid = new Int32Array(nx * ny * nz).fill(-1);
  const data: number[] = [];
  const index: number[] = [];
  let count = 0;
  const corner = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let neg = 0;
        for (let c = 0; c < 8; c++) if ((v[c] = g[id(i + corner[c][0], j + corner[c][1], k + corner[c][2])]) < 0) neg++;
        if (neg === 0 || neg === 8) continue;
        let sx = 0, sy = 0, sz = 0, m = 0;
        for (const [a, b] of edges) {
          if (v[a] < 0 === v[b] < 0) continue;
          const t = v[a] / (v[a] - v[b]);
          sx += corner[a][0] + (corner[b][0] - corner[a][0]) * t;
          sy += corner[a][1] + (corner[b][1] - corner[a][1]) * t;
          sz += corner[a][2] + (corner[b][2] - corner[a][2]) * t;
          m++;
        }
        const x = lo[0] + (i + sx / m) * step, y = lo[1] + (j + sy / m) * step, z = lo[2] + (k + sz / m) * step;
        const e = 0.006;
        const gx = field(x + e, y, z) - field(x - e, y, z);
        const gy = field(x, y + e, z) - field(x, y - e, z);
        const gz = field(x, y, z + e) - field(x, y, z - e);
        const gl = Math.hypot(gx, gy, gz) || 1;
        // Material: whichever part's surface is nearest.
        const w = [0, 0, 0, 0, 0, 0, 0];
        let bd = 9, bm = 0;
        for (let q = 0; q < n; q++) {
          const d = prims[q][1](x, y, z);
          if (d < bd) { bd = d; bm = prims[q][0]; }
        }
        w[bm] = 1;
        vid[id(i, j, k)] = count++;
        data.push(x, y, z, gx / gl, gy / gl, gz / gl, ...w);
      }
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) index.push(a, c, b, b, c, d);
    else index.push(a, b, c, b, d, c);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const s = g[id(i, j, k)] < 0;
        if (s !== g[id(i + 1, j, k)] < 0) quad(vid[id(i, j - 1, k - 1)], vid[id(i, j, k - 1)], vid[id(i, j - 1, k)], vid[id(i, j, k)], !s);
        if (s !== g[id(i, j + 1, k)] < 0) quad(vid[id(i - 1, j, k - 1)], vid[id(i, j, k - 1)], vid[id(i - 1, j, k)], vid[id(i, j, k)], s);
        if (s !== g[id(i, j, k + 1)] < 0) quad(vid[id(i - 1, j - 1, k)], vid[id(i, j - 1, k)], vid[id(i - 1, j, k)], vid[id(i, j, k)], !s);
      }
  return { data: new Float32Array(data), index: new Uint32Array(index) };
}

/** Spin a profile [radius, height, material] around the y axis. */
export function lathe(profile: Array<[number, number, number]>, seg = 40): Mesh {
  const data: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const [r0, y0, m] = profile[i];
    const [r1, y1] = profile[i + 1];
    const l = Math.hypot(r1 - r0, y1 - y0) || 1;
    const nr = (y1 - y0) / l, ny = -(r1 - r0) / l;
    const base = data.length / STRIDE;
    for (let s = 0; s <= seg; s++) {
      const a = (s / seg) * Math.PI * 2;
      const c = Math.cos(a), z = Math.sin(a);
      const w = [0, 0, 0, 0, 0, 0, 0];
      w[m] = 1;
      data.push(r0 * c, y0, r0 * z, nr * c, ny, nr * z, ...w, r1 * c, y1, r1 * z, nr * c, ny, nr * z, ...w);
      if (s < seg) {
        const q = base + s * 2;
        index.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
      }
    }
  }
  return { data: new Float32Array(data), index: new Uint32Array(index) };
}

/** Straight tubes (goal frames). */
export function tubes(list: Array<[V3, V3, number, number]>, seg = 14): Mesh {
  const data: number[] = [];
  const index: number[] = [];
  for (const [a, b, r, m] of list) {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...d);
    const u: V3 = [d[0] / l, d[1] / l, d[2] / l];
    const t: V3 = Math.abs(u[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let e: V3 = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
    const el = Math.hypot(...e);
    e = [e[0] / el, e[1] / el, e[2] / el];
    const f: V3 = [u[1] * e[2] - u[2] * e[1], u[2] * e[0] - u[0] * e[2], u[0] * e[1] - u[1] * e[0]];
    const base = data.length / STRIDE;
    const w = [0, 0, 0, 0, 0, 0, 0];
    w[m] = 1;
    for (let s = 0; s <= seg; s++) {
      const q = (s / seg) * Math.PI * 2;
      const c = Math.cos(q), n = Math.sin(q);
      const v: V3 = [e[0] * c + f[0] * n, e[1] * c + f[1] * n, e[2] * c + f[2] * n];
      for (const p of [a, b]) data.push(p[0] + v[0] * r, p[1] + v[1] * r, p[2] + v[2] * r, ...v, ...w);
      if (s < seg) {
        const o = base + s * 2;
        index.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
      }
    }
  }
  return { data: new Float32Array(data), index: new Uint32Array(index) };
}

export function sphere(r: number, rows = 20, cols = 28): Mesh {
  const data: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i <= cols; i++) {
      const a = (j / rows) * Math.PI, b = (i / cols) * Math.PI * 2;
      const n: V3 = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)];
      data.push(n[0] * r, n[1] * r, n[2] * r, ...n, 1, 0, 0, 0, 0, 0, 0);
      if (j < rows && i < cols) {
        const q = j * (cols + 1) + i;
        index.push(q, q + 1, q + cols + 1, q + 1, q + cols + 2, q + cols + 1);
      }
    }
  return { data: new Float32Array(data), index: new Uint32Array(index) };
}
