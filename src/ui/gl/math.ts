/** Minimal column-major matrix helpers for the 3D board. */
export type V3 = [number, number, number];
export type M4 = Float32Array;

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}

export function perspective(fovY: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fovY / 2);
  const o = new Float32Array(16);
  o[0] = f / aspect;
  o[5] = f;
  o[10] = (far + near) / (near - far);
  o[11] = -1;
  o[14] = (2 * far * near) / (near - far);
  return o;
}

export function ortho(hw: number, hh: number, near: number, far: number): M4 {
  const o = new Float32Array(16);
  o[0] = 1 / hw;
  o[5] = 1 / hh;
  o[10] = -2 / (far - near);
  o[14] = -(far + near) / (far - near);
  o[15] = 1;
  return o;
}

export function lookAt(eye: V3, at: V3, up: V3 = [0, 1, 0]): M4 {
  const z = norm(sub(eye, at));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  const d = (v: V3) => -(v[0] * eye[0] + v[1] * eye[1] + v[2] * eye[2]);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1]);
}

export function transform(m: M4, p: V3): [number, number, number, number] {
  return [0, 1, 2, 3].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]) as [number, number, number, number];
}

/** '#rrggbb' or 'rgb()/rgba()' to linear RGB. */
export function linear(css: string): V3 {
  let c: number[];
  if (css[0] === '#') c = [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16) / 255);
  else c = (css.match(/[\d.]+/g) ?? ['1', '1', '1']).slice(0, 3).map((n) => Number(n) / 255);
  return c.map((v) => Math.pow(v, 2.2)) as V3;
}
