import {
  CENTRE_COLS, CENTRE_ROWS, COLS, COL_LETTERS, GOAL_COLS, KEEPER_BOX_COLS, KEEPER_BOX_DEPTH, PENALTY_COLS, PENALTY_DEPTH, ROWS,
  type Ball, type Cell, type Piece, type Role, type Side,
} from '../../engine';
import type { BoardTheme, Kit } from '../themes';
import { MAT, STRIDE, buildFigure, lathe, sphere, tubes, type Mesh } from './figure';
import { clamp, cross, linear, lookAt, mix, mul, norm, ortho, perspective, sub, transform, type M4, type V3 } from './math';
import { MESH_FS, MESH_VS, NET_FS, PITCH_FS, PITCH_VS, SHADOW_FS, SPRITE_FS, SPRITE_VS } from './shaders';

export const ROLE_LIST: Role[] = ['GK', 'CB', 'FB', 'DM', 'MF', 'AM', 'WG', 'FW'];
export type View = 'broadcast' | 'top' | 'close';
const VIEW_PITCH: Record<View, number> = { broadcast: 52, top: 86, close: 33 };

/** A mark on the grass. */
export interface Mark {
  x: number;
  z: number;
  w: number;
  h?: number;
  /** Shape number in SPRITE_FS. */
  shape: number;
  color: string;
  alpha?: number;
  rot?: number;
  dashes?: number;
}

export interface SceneProps {
  pieces: Piece[];
  ball: Ball;
  theme: BoardTheme;
  kits: { home: Kit; away: Kit };
  marks: Mark[];
  flagged: string[];
  selected: string | null;
  /** A goal is being celebrated: 'splash' fires confetti, 'replay' cuts to a low camera behind the goal. */
  moment: { side: Side; phase: 'splash' | 'replay' } | null;
}

export const wx = (c: number) => c + 0.5 - COLS / 2;
export const wz = (r: number) => r + 0.5 - ROWS / 2;

const HALF_W = COLS / 2 + 1.1;
const HALF_D = ROWS / 2 + 1.6;
const FIG_SCALE = 1.24;
const BASE_H = 0.1;
const FIG_TOP = BASE_H + 1.2 * FIG_SCALE;
const SHADOW = 2048;
const SUN = norm([0.55, 1.15, 0.42]);

let figures: Promise<Mesh[]> | null = null;
/** Sculpt the figures once per page, a pose at a time so the page stays responsive. */
export function loadFigures(): Promise<Mesh[]> {
  figures ??= (async () => {
    const out: Mesh[] = [];
    for (const r of ROLE_LIST) {
      await new Promise((ok) => setTimeout(ok, 0));
      out.push(buildFigure(r, 0.022));
    }
    return out;
  })();
  return figures;
}

const SKIN = ['#5a3420', '#8a5534', '#b97a50', '#d9a27a', '#edc3a2', '#6d4028', '#a4683f'];
const HAIR = ['#0b0807', '#17100c', '#2b1a10', '#0b0807', '#5b3a1c', '#0f0c0b', '#8a6230'];
const ICO: number[] = (() => {
  const p = (1 + Math.sqrt(5)) / 2;
  const l = Math.hypot(1, p);
  const o: number[] = [];
  for (const a of [-1, 1]) for (const b of [-p, p]) o.push(0, a / l, b / l, a / l, b / l, 0, b / l, 0, a / l);
  return o;
})();

interface Actor {
  role: Role;
  side: Side;
  x: number; z: number; y: number;
  fx: number; fz: number; tx: number; tz: number;
  t0: number; dur: number;
  yaw: number;
  look: number;
}

interface Part { vao: WebGLVertexArrayObject; count: number }

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const hashId = (s: string) => {
  let h = 7;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0) * 17) >>> 0;
  return h;
};

export class Scene {
  private gl: WebGL2RenderingContext;
  private prog: Record<string, { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }> = {};
  private instBuf: WebGLBuffer;
  private spriteBuf: WebGLBuffer;
  private spriteVao: WebGLVertexArrayObject;
  private figs: Part[];
  private base: Part;
  private ballPart: Part;
  private goals: Part;
  private env: Record<'top' | 'side' | 'floor' | 'led' | 'crowd' | 'net', Part>;
  private shadowFb: WebGLFramebuffer;
  private shadowTex: WebGLTexture;
  private pitchTex: WebGLTexture;
  private ledTex: WebGLTexture;
  private atlas: WebGLTexture;
  private themeId = '';
  private actors = new Map<string, Actor>();
  private props: SceneProps | null = null;
  private ballPos: V3 = [0, 0.16, 0];
  private ballFrom: V3 = [0, 0.16, 0];
  private ballTo: V3 = [0, 0.16, 0];
  private ballT0 = -1e9;
  private ballDur = 1;
  private ballArc = 0;
  private carrier: string | null = null;
  private spin = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private confetti: Array<{ p: V3; v: V3; c: V3; r: number; w: number; born: number }> = [];
  private raf = 0;
  private dead = false;
  private vp: M4 = new Float32Array(16);
  private eye: V3 = [0, 20, 20];
  private right: V3 = [1, 0, 0];
  private up: V3 = [0, 1, 0];
  private cam = { pitch: 52, yaw: 0, zoom: 1, tx: 0, tz: 0 };
  private goal = { pitch: 52, yaw: 0, zoom: 1, tx: 0, tz: 0 };
  private user = { pitch: 52, yaw: 0, zoom: 1, tx: 0, tz: 0 };
  private last = 0;
  private visible = true;
  private follow = false;
  private started = performance.now();
  /** Slow showcase rotation (home page). */
  orbit = false;
  readonly calm: boolean;

  constructor(private canvas: HTMLCanvasElement, meshes: Mesh[], private onLost: () => void) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    canvas.addEventListener('webglcontextlost', this.lost);
    this.program('mesh', MESH_VS, MESH_FS);
    this.program('depth', MESH_VS, SHADOW_FS);
    this.program('pitch', PITCH_VS, PITCH_FS);
    this.program('net', PITCH_VS, NET_FS);
    this.program('sprite', SPRITE_VS, SPRITE_FS);
    this.instBuf = gl.createBuffer()!;
    this.spriteBuf = gl.createBuffer()!;
    this.figs = meshes.map((m) => this.part(m));
    this.base = this.part(
      lathe([[0.39, 0, MAT.shirt], [0.41, 0.02, MAT.shirt], [0.41, 0.05, MAT.boot], [0.4, 0.066, MAT.shirt], [0.37, 0.09, MAT.shirt], [0.34, BASE_H, MAT.trim], [0.32, BASE_H, MAT.shirt], [0, BASE_H, MAT.shirt]]),
    );
    this.ballPart = this.part(sphere(0.165));
    const G = COLS / 2 - 6; // posts at the scoring mouth, columns G-J
    const frame: Array<[V3, V3, number, number]> = [];
    for (const s of [-1, 1]) {
      const z = (ROWS / 2) * s, b = z + 0.95 * s;
      frame.push([[-G, 0, z], [-G, 1.62, z], 0.065, MAT.shirt], [[G, 0, z], [G, 1.62, z], 0.065, MAT.shirt], [[-G - 0.06, 1.62, z], [G + 0.06, 1.62, z], 0.065, MAT.shirt]);
      for (const x of [-G, G]) frame.push([[x, 1.62, z], [x, 1.3, z + 0.45 * s], 0.025, MAT.trim], [[x, 1.3, z + 0.45 * s], [x, 0, b], 0.025, MAT.trim]);
      frame.push([[-G, 0.02, b], [G, 0.02, b], 0.025, MAT.trim]);
    }
    this.goals = this.part(tubes(frame));
    this.env = this.buildEnv(G);
    this.spriteVao = this.buildSprites();
    this.shadowTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.shadowFb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.pitchTex = gl.createTexture()!;
    this.ledTex = this.texture(this.paintLed(), true);
    this.atlas = this.texture(this.paintAtlas(), false);
    // Web fonts may arrive after the first paint: redraw the lettering then.
    document.fonts?.ready.then(() => {
      if (this.dead) return;
      this.ledTex = this.texture(this.paintLed(), true);
      this.atlas = this.texture(this.paintAtlas(), false);
      this.themeId = '';
      this.kick();
    });
  }

  private lost = (e: Event) => {
    e.preventDefault();
    if (!this.dead) this.onLost();
  };

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  // ---------------------------------------------------------------- setup

  private program(name: string, vs: string, fs: string) {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(t)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const cache = new Map<string, WebGLUniformLocation | null>();
    this.prog[name] = { p, u: (n) => { if (!cache.has(n)) cache.set(n, gl.getUniformLocation(p, n)); return cache.get(n)!; } };
  }

  private part(m: Mesh): Part {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, m.data, gl.STATIC_DRAW);
    let o = 0;
    [3, 3, 4, 3].forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, STRIDE * 4, o * 4);
      o += n;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    for (let i = 0; i < 5; i++) {
      gl.enableVertexAttribArray(4 + i);
      gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 80, i * 16);
      gl.vertexAttribDivisor(4 + i, 1);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: m.index.length };
  }

  /** Quads given as four corners (a, b, c, d around the edge) with uvs. */
  private quads(list: Array<{ p: V3[]; uv: Array<[number, number]>; n?: V3 }>): Part {
    const gl = this.gl;
    const d: number[] = [];
    const idx: number[] = [];
    for (const q of list) {
      const n = q.n ?? norm(cross(sub(q.p[1], q.p[0]), sub(q.p[3], q.p[0])));
      const b = d.length / 8;
      q.p.forEach((p, i) => d.push(...p, ...n, ...q.uv[i]));
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d), gl.STATIC_DRAW);
    [[3, 0], [3, 12], [2, 24]].forEach(([n, o], i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, o);
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: idx.length };
  }

  private buildEnv(G: number) {
    const W = HALF_W, D = HALF_D, uv: Array<[number, number]> = [[0, 1], [1, 1], [1, 0], [0, 0]];
    const UP: V3 = [0, 1, 0];
    const top = this.quads([{ p: [[-W, 0, D], [W, 0, D], [W, 0, -D], [-W, 0, -D]], uv, n: UP }]);
    const h = -0.55;
    const side = this.quads([
      { p: [[-W, h, D], [W, h, D], [W, 0, D], [-W, 0, D]], uv, n: [0, 0.15, 1] },
      { p: [[W, h, -D], [-W, h, -D], [-W, 0, -D], [W, 0, -D]], uv, n: [0, 0.15, -1] },
      { p: [[W, h, D], [W, h, -D], [W, 0, -D], [W, 0, D]], uv, n: [1, 0.15, 0] },
      { p: [[-W, h, -D], [-W, h, D], [-W, 0, D], [-W, 0, -D]], uv, n: [-1, 0.15, 0] },
    ]);
    const F = 70;
    const floor = this.quads([{ p: [[-F, h, F], [F, h, F], [F, h, -F], [-F, h, -F]], uv, n: UP }]);
    // LED boards face the pitch; the ones on the camera's side are culled away.
    const LX = W + 2.2, LZ = D + 1.8, y0 = h, y1 = 0.75;
    const led = this.quads([
      { p: [[-LX, y0, -LZ], [LX, y0, -LZ], [LX, y1, -LZ], [-LX, y1, -LZ]], uv: [[0, 1], [1, 1], [1, 0], [0, 0]] },
      { p: [[LX, y0, LZ], [-LX, y0, LZ], [-LX, y1, LZ], [LX, y1, LZ]], uv: [[0, 1], [1, 1], [1, 0], [0, 0]] },
      { p: [[LX, y0, -LZ], [LX, y0, LZ], [LX, y1, LZ], [LX, y1, -LZ]], uv: [[0, 1], [1.4, 1], [1.4, 0], [0, 0]] },
      { p: [[-LX, y0, LZ], [-LX, y0, -LZ], [-LX, y1, -LZ], [-LX, y1, LZ]], uv: [[0, 1], [1.4, 1], [1.4, 0], [0, 0]] },
    ]);
    // The stands: a rounded bowl in two tiers.
    const stand: Array<{ p: V3[]; uv: Array<[number, number]> }> = [];
    const seg = 96;
    const ringAt = (a: number, off: number, y: number): V3 => {
      const c = Math.cos(a), s = Math.sin(a), k = 0.42;
      return [Math.sign(c) * Math.pow(Math.abs(c), k) * (LX + 1.5 + off), y, Math.sign(s) * Math.pow(Math.abs(s), k) * (LZ + 1.5 + off)];
    };
    // Seats are spaced by distance along the stand, not by angle, so faces stay round.
    const along = [0];
    for (let i = 0; i < seg; i++) {
      const p = ringAt((i / seg) * Math.PI * 2, 5, 0), q = ringAt(((i + 1) / seg) * Math.PI * 2, 5, 0);
      along.push(along[i] + Math.hypot(q[0] - p[0], q[2] - p[2]));
    }
    const total = along[seg];
    for (let i = 0; i < seg; i++) {
      const u0 = along[i] / total, u1 = along[i + 1] / total;
      const a = (i / seg) * Math.PI * 2, b = ((i + 1) / seg) * Math.PI * 2;
      for (const [o0, h0, o1, h1, v0, v1] of [[0, h, 9, 5.2, 0, 0.55], [9.6, 7, 17, 13.5, 0.5, 1]] as const)
        stand.push({ p: [ringAt(a, o0, h0), ringAt(b, o0, h0), ringAt(b, o1, h1), ringAt(a, o1, h1)], uv: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]] });
    }
    const crowd = this.quads(stand);
    const nets: Array<{ p: V3[]; uv: Array<[number, number]> }> = [];
    for (const s of [-1, 1]) {
      const z = (ROWS / 2) * s, m = z + 0.45 * s, b = z + 0.95 * s;
      const q = 5;
      nets.push({ p: [[-G, 0, b], [G, 0, b], [G, 1.3, m], [-G, 1.3, m]], uv: [[0, 0], [2 * G * q, 0], [2 * G * q, 1.4 * q], [0, 1.4 * q]] });
      nets.push({ p: [[-G, 1.3, m], [G, 1.3, m], [G, 1.62, z], [-G, 1.62, z]], uv: [[0, 0], [2 * G * q, 0], [2 * G * q, 0.55 * q], [0, 0.55 * q]] });
      for (const x of [-G, G]) nets.push({ p: [[x, 0, z], [x, 0, b], [x, 1.3, m], [x, 1.62, z]], uv: [[0, 0], [0.95 * q, 0], [0.45 * q, 1.3 * q], [0, 1.62 * q]] });
    }
    return { top, side, floor, led, crowd, net: this.quads(nets) };
  }

  private buildSprites() {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 64, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    gl.bindVertexArray(null);
    return vao;
  }

  private texture(src: HTMLCanvasElement, repeat: boolean, tex = this.gl.createTexture()!) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const af = gl.getExtension('EXT_texture_filter_anisotropic');
    if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(af.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    return tex;
  }

  private static canvas(w: number, h: number) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return [c, c.getContext('2d')!] as const;
  }

  /** The printed board: pitch, rule markings, grid and square labels. */
  private paintPitch(t: BoardTheme) {
    const S = 88;
    const [cv, g] = Scene.canvas(Math.round(HALF_W * 2 * S), Math.round(HALF_D * 2 * S));
    const X = (c: number) => (c - COLS / 2 + HALF_W) * S;
    const Y = (r: number) => (r - ROWS / 2 + HALF_D) * S;
    g.fillStyle = t.frame;
    g.fillRect(0, 0, cv.width, cv.height);
    g.strokeStyle = '#d9ad4a';
    g.lineWidth = S * 0.05;
    g.strokeRect(X(-0.12), Y(-0.12), S * (COLS + 0.24), S * (ROWS + 0.24));
    g.strokeRect(S * 0.12, S * 0.12, cv.width - S * 0.24, cv.height - S * 0.24);
    for (let r = 0; r < ROWS; r += 2) {
      g.fillStyle = (r / 2) % 2 ? t.grassB : t.grassA;
      g.fillRect(X(0), Y(r), COLS * S, 2 * S);
    }
    // Stronger mown stripes than the flat board, plus a faint chequer so squares read at a glance.
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++) {
        g.fillStyle = (r + c) % 2 ? 'rgba(255,255,255,.045)' : 'rgba(0,0,0,.05)';
        g.fillRect(X(c), Y(r), S, S);
      }
    g.strokeStyle = 'rgba(0,0,0,.26)';
    g.lineWidth = S * 0.028;
    g.beginPath();
    for (let c = 1; c < COLS; c++) { g.moveTo(X(c), Y(0)); g.lineTo(X(c), Y(ROWS)); }
    for (let r = 1; r < ROWS; r++) { g.moveTo(X(0), Y(r)); g.lineTo(X(COLS), Y(r)); }
    g.stroke();
    // Keeper boxes.
    const [k0, k1] = KEEPER_BOX_COLS;
    for (const r of [0, ROWS - KEEPER_BOX_DEPTH]) {
      g.save();
      g.beginPath();
      g.rect(X(k0), Y(r), (k1 - k0 + 1) * S, KEEPER_BOX_DEPTH * S);
      g.clip();
      g.strokeStyle = 'rgba(255,255,255,.1)';
      g.lineWidth = S * 0.1;
      for (let i = -4; i < 12; i++) {
        g.beginPath();
        g.moveTo(X(k0 + i * 0.6), Y(r + 3));
        g.lineTo(X(k0 + i * 0.6 + 3), Y(r));
        g.stroke();
      }
      g.restore();
    }
    g.strokeStyle = t.lines;
    g.lineWidth = S * 0.085;
    const rect = (c: number, r: number, w: number, h: number) => g.strokeRect(X(c), Y(r), w * S, h * S);
    rect(0, 0, COLS, ROWS);
    g.beginPath();
    g.moveTo(X(0), Y(ROWS / 2));
    g.lineTo(X(COLS), Y(ROWS / 2));
    g.stroke();
    g.beginPath();
    g.arc(X(COLS / 2), Y(ROWS / 2), 2 * S, 0, 7);
    g.stroke();
    g.fillStyle = t.lines;
    g.beginPath();
    g.arc(X(COLS / 2), Y(ROWS / 2), S * 0.13, 0, 7);
    g.fill();
    for (const r of [0, ROWS - KEEPER_BOX_DEPTH]) rect(k0, r, k1 - k0 + 1, KEEPER_BOX_DEPTH);
    for (const r of [0, ROWS - PENALTY_DEPTH]) rect(PENALTY_COLS[0], r, PENALTY_COLS[1] - PENALTY_COLS[0] + 1, PENALTY_DEPTH);
    g.save();
    g.globalAlpha = 0.35;
    g.lineWidth = S * 0.035;
    g.setLineDash([S * 0.12, S * 0.14]);
    rect(CENTRE_COLS[0], CENTRE_ROWS[0], CENTRE_COLS[1] - CENTRE_COLS[0] + 1, CENTRE_ROWS[1] - CENTRE_ROWS[0] + 1);
    g.restore();
    // Goal line: F-K marked white, the scoring mouth G-J in gold.
    for (const r of [0, ROWS]) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = S * 0.12;
      g.beginPath();
      g.moveTo(X(GOAL_COLS[0]), Y(r));
      g.lineTo(X(GOAL_COLS[1] + 1), Y(r));
      g.stroke();
      g.strokeStyle = '#ffc94a';
      g.beginPath();
      g.moveTo(X(6), Y(r));
      g.lineTo(X(10), Y(r));
      g.stroke();
    }
    g.fillStyle = t.labels;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `800 ${S * 0.46}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
    for (let c = 0; c < COLS; c++) for (const y of [Y(0) - S * 1.22, Y(ROWS) + S * 1.22]) g.fillText(COL_LETTERS[c], X(c + 0.5), y);
    for (let r = 0; r < ROWS; r++) for (const x of [X(0) - S * 0.55, X(COLS) + S * 0.55]) g.fillText(String(r + 1), x, Y(r + 0.5));
    return cv;
  }

  private paintLed() {
    const [cv, g] = Scene.canvas(3000, 128);
    g.fillStyle = '#050b1c';
    g.fillRect(0, 0, 3000, 128);
    g.textBaseline = 'middle';
    let x = 30;
    const put = (s: string, color: string, size: number, gap: number) => {
      g.font = `900 ${size}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
      g.fillStyle = color;
      g.fillText(s, x, 68);
      x += g.measureText(s).width + gap;
    };
    put('SYNOCHÍ', '#ffcf5c', 112, 60);
    put("THE WORLD'S GAME ON BOARD", '#f2f6ff', 74, 60);
    put('BY DAVID ANDRÉ', '#7fb0ff', 74, 60);
    // Stretch the painted run to a seamless loop.
    const [out, o] = Scene.canvas(2048, 128);
    o.drawImage(cv, 0, 0, Math.min(x, 3000), 128, 0, 0, 2048, 128);
    return out;
  }

  private paintAtlas() {
    const [cv, g] = Scene.canvas(1024, 72);
    g.fillStyle = '#000';
    g.fillRect(0, 0, 1024, 72);
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = '800 56px "Barlow", "Arial", sans-serif';
    ROLE_LIST.forEach((r, i) => g.fillText(r, i * 128 + 64, 39));
    return cv;
  }

  // ---------------------------------------------------------------- state

  update(props: SceneProps) {
    const now = performance.now();
    const first = !this.props;
    const prevMoment = this.props?.moment;
    this.props = props;
    if (props.theme.id !== this.themeId) {
      this.texture(this.paintPitch(props.theme), false, this.pitchTex);
      this.themeId = props.theme.id;
    }
    const ids = new Set<string>();
    let moved = 0;
    for (const p of props.pieces) {
      ids.add(p.id);
      const x = wx(p.pos.c), z = wz(p.pos.r);
      const a = this.actors.get(p.id);
      if (!a) {
        const yaw = p.side === 'home' ? 0 : Math.PI;
        this.actors.set(p.id, { role: p.role, side: p.side, x, z, y: 0, fx: x, fz: z, tx: x, tz: z, t0: -1e9, dur: 1, yaw, look: 0 });
        continue;
      }
      a.role = p.role;
      a.side = p.side;
      if (a.tx !== x || a.tz !== z) {
        moved++;
        Object.assign(a, { fx: a.x, fz: a.z, tx: x, tz: z, t0: now, dur: this.calm ? 1 : 380 + 70 * Math.hypot(x - a.x, z - a.z) });
      }
    }
    for (const id of [...this.actors.keys()]) if (!ids.has(id)) this.actors.delete(id);
    // The ball sits at the carrier's feet, on the goal side.
    const c = props.ball.carrier ? this.actors.get(props.ball.carrier) : undefined;
    let to: V3;
    if (c) to = [c.tx + 0.2, 0.165, c.tz + (c.side === 'home' ? -0.36 : 0.36)];
    else to = [wx(props.ball.pos.c), 0.165, wz(props.ball.pos.r)];
    const inNet = !c && props.moment && (props.ball.pos.r === 0 || props.ball.pos.r === ROWS - 1);
    if (inNet) to = [to[0], 0.3, props.ball.pos.r === 0 ? -ROWS / 2 - 0.45 : ROWS / 2 + 0.45];
    const changed = Math.hypot(to[0] - this.ballTo[0], to[2] - this.ballTo[2]) > 0.01;
    if (first || moved > 6) {
      this.ballPos = this.ballFrom = this.ballTo = to;
      if (moved > 6) for (const a of this.actors.values()) a.dur = this.calm ? 1 : 700;
    } else if (changed) {
      const dribble = props.ball.carrier !== null && props.ball.carrier === this.carrier;
      const d = Math.hypot(to[0] - this.ballPos[0], to[2] - this.ballPos[2]);
      this.ballFrom = [...this.ballPos];
      this.ballTo = to;
      this.ballT0 = now;
      this.ballDur = this.calm ? 1 : dribble && c ? c.dur : 260 + d * 62;
      this.ballArc = dribble || d < 2.4 ? 0 : inNet ? 0.55 : Math.min(2.2, d * 0.17);
    }
    this.carrier = props.ball.carrier;
    if (props.moment && props.moment.phase === 'splash' && prevMoment?.phase !== 'splash' && !this.calm) this.burst(props.moment.side, now);
    if (changed) this.track();
    if (props.moment?.phase === 'replay') {
      const top = props.moment.side === 'home';
      this.goal = { pitch: 24, yaw: top ? -24 : 156, zoom: 2.05, tx: 0, tz: top ? -6.5 : 6.5 };
    } else this.goal = { ...this.user };
    if (first) this.cam = { ...this.goal };
    this.kick();
  }

  private burst(side: Side, now: number) {
    const kit = this.props!.kits[side];
    const cols = [linear(kit.fill), linear(kit.ink), linear('#ffcf5c'), [1, 1, 1] as V3].map((c) => c.map((v) => Math.pow(v, 1 / 2.2)) as V3);
    const z = side === 'home' ? -ROWS / 2 - 1 : ROWS / 2 + 1;
    for (let i = 0; i < 260; i++) {
      const s = i % 2 ? 1 : -1;
      const f = Math.random();
      this.confetti.push({
        p: [s * 7.5, 0.4, z], v: [-s * (1 + f * 7), 8 + Math.random() * 7, (side === 'home' ? 1 : -1) * Math.random() * 7],
        c: cols[i % 4], r: Math.random() * 6, w: (Math.random() - 0.5) * 14, born: now + Math.random() * 350,
      });
    }
  }

  setView(v: View) {
    this.user = { pitch: VIEW_PITCH[v], yaw: 0, zoom: v === 'close' ? 1.9 : 1, tx: 0, tz: 0 };
    this.follow = v === 'close';
    this.track();
    if (this.props?.moment?.phase !== 'replay') this.goal = { ...this.user };
    this.kick();
  }

  /** The close camera keeps the ball in shot, with a little of the attack ahead of it. */
  private track() {
    if (!this.follow) return;
    this.user.tx = clamp(this.ballTo[0] * 0.8, -4.5, 4.5);
    this.user.tz = clamp(this.ballTo[2], -9, 9);
  }

  /** Drag and pinch: relative changes in degrees and zoom, followed immediately. */
  nudge(yaw: number, pitch: number, zoom = 1) {
    this.user.yaw = clamp(this.user.yaw + yaw, -75, 75);
    this.user.pitch = clamp(this.user.pitch + pitch, 20, 88);
    this.user.zoom = clamp(this.user.zoom * zoom, 1, 3);
    if (this.user.zoom <= 1.001) this.user.tx = this.user.tz = 0;
    this.goal = { ...this.user };
    this.cam = { ...this.user };
    this.kick();
  }

  /** Zoom keeping the grass under (px, py) roughly in place. */
  zoomAt(px: number, py: number, factor: number) {
    const before = this.user.zoom;
    const g = this.ground(px, py);
    this.nudge(0, 0, factor);
    if (g && this.user.zoom > 1.001) {
      const k = 1 - before / this.user.zoom;
      this.user.tx = clamp(this.user.tx + (g.x - this.user.tx) * k, -7, 7);
      this.user.tz = clamp(this.user.tz + (g.z - this.user.tz) * k, -11, 11);
      this.nudge(0, 0);
    }
  }

  pan(dx: number, dy: number) {
    if (this.user.zoom <= 1.001) return;
    const k = 26 / (this.canvas.clientHeight * this.user.zoom);
    const a = (this.user.yaw * Math.PI) / 180;
    this.user.tx = clamp(this.user.tx - (dx * Math.cos(a) + dy * Math.sin(a)) * k, -7, 7);
    this.user.tz = clamp(this.user.tz - (-dx * Math.sin(a) + dy * Math.cos(a)) * k * 1.3, -11, 11);
    this.nudge(0, 0);
  }

  get zoomed() {
    return this.user.zoom > 1.001;
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.kick();
  }

  kick() {
    if (!this.raf && !this.dead && this.visible) this.raf = requestAnimationFrame(this.frame);
  }

  // ---------------------------------------------------------------- picking

  private ray(px: number, py: number): [V3, V3] {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const f = Math.tan(FOV / 2);
    const nx = ((px / w) * 2 - 1) * f * (w / h), ny = (1 - (py / h) * 2) * f;
    const fw = norm(cross(this.up, this.right));
    return [this.eye, norm([0, 1, 2].map((i) => this.right[i] * nx + this.up[i] * ny + fw[i]) as V3)];
  }

  ground(px: number, py: number): { x: number; z: number } | null {
    const [o, d] = this.ray(px, py);
    if (d[1] > -1e-4) return null;
    const t = -o[1] / d[1];
    return { x: o[0] + d[0] * t, z: o[2] + d[2] * t };
  }

  /** Fractional board position under the pointer, and the figure whose body is under it. */
  pick(px: number, py: number): { cell: Cell | null; at: { x: number; y: number }; figure: Cell | null } | null {
    const g = this.ground(px, py);
    if (!g || !this.props) return null;
    const at = { x: g.x + COLS / 2, y: g.z + ROWS / 2 };
    const c = Math.floor(at.x), r = Math.floor(at.y);
    const cell = c >= 0 && c < COLS && r >= 0 && r < ROWS ? { c, r } : null;
    let figure: Cell | null = null;
    let near = Infinity;
    for (const p of this.props.pieces) {
      const a = this.actors.get(p.id)!;
      const s0 = this.project([a.tx, 0.05, a.tz]), s1 = this.project([a.tx, FIG_TOP + 0.35, a.tz]);
      const dx = s1[0] - s0[0], dy = s1[1] - s0[1];
      const t = clamp(((px - s0[0]) * dx + (py - s0[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const d = Math.hypot(px - s0[0] - dx * t, py - s0[1] - dy * t);
      const e = this.project([a.tx + this.right[0] * 0.36, 0.5, a.tz + this.right[2] * 0.36]);
      const m = this.project([a.tx, 0.5, a.tz]);
      if (d < Math.max(8, Math.hypot(e[0] - m[0], e[1] - m[1])) && s0[2] < near) {
        near = s0[2];
        figure = p.pos;
      }
    }
    return { cell, at, figure };
  }

  /** World point to CSS pixels and depth. */
  project(p: V3): V3 {
    const q = transform(this.vp, p);
    return [(q[0] / q[3] * 0.5 + 0.5) * this.canvas.clientWidth, (0.5 - (q[1] / q[3]) * 0.5) * this.canvas.clientHeight, q[3]];
  }

  // ---------------------------------------------------------------- drawing

  private aim(aspect: number) {
    const { pitch, yaw, zoom, tx, tz } = this.cam;
    const a = (pitch * Math.PI) / 180, y = (yaw * Math.PI) / 180;
    const dir: V3 = [Math.sin(y) * Math.cos(a), Math.sin(a), Math.cos(y) * Math.cos(a)];
    const f = Math.tan(FOV / 2);
    const fw: V3 = [-dir[0], -dir[1], -dir[2]];
    const right = norm(cross(fw, [0, 1, 0]));
    const up = cross(right, fw);
    // Smallest distance and offset that keep the whole board (and the players' heads) in frame.
    const pts: V3[] = [];
    for (const x of [-HALF_W + 0.1, HALF_W - 0.1]) for (const z of [-HALF_D + 0.1, HALF_D - 0.1]) pts.push([x, 0, z], [x * 0.85, 1.7, z * 0.9]);
    const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    let shift = 0, dist = 30;
    for (let k = 0; k < 12; k++) {
      let lo = 0, hi = 0, need = 0;
      let ptLo = 0, ptHi = 0;
      for (const p of pts) {
        const depth = dot(p, fw);
        const sx = Math.abs(dot(p, right)), sy = dot(p, up) - shift;
        need = Math.max(need, sx / (f * aspect) - depth, Math.abs(sy) / f - depth);
        const v = sy / (dist + depth);
        if (v < lo) { lo = v; ptLo = depth; }
        if (v > hi) { hi = v; ptHi = depth; }
      }
      dist = need;
      shift += ((hi + lo) / 2) * (dist + (ptLo + ptHi) / 2);
    }
    const s = clamp(1 - (zoom - 1) * 1.4, 0, 1);
    const at: V3 = [tx + up[0] * shift * s, up[1] * shift * s, tz + up[2] * shift * s];
    const D = (dist * 1.01) / zoom;
    this.eye = [at[0] + dir[0] * D, at[1] + dir[1] * D, at[2] + dir[2] * D];
    this.right = right;
    this.up = up;
    this.vp = mul(perspective(FOV, aspect, 1, 140), lookAt(this.eye, at));
  }

  private frame = (now: number) => {
    this.raf = 0;
    const p = this.props;
    if (this.dead || !p) return;
    const dt = Math.min(0.05, (now - this.last) / 1000 || 0.016);
    this.last = now;
    let busy = false;

    // Camera glides to its target.
    const k = this.calm ? 1 : 1 - Math.exp(-dt * 5);
    for (const f of ['pitch', 'yaw', 'zoom', 'tx', 'tz'] as const) {
      const d = this.goal[f] - this.cam[f];
      if (Math.abs(d) > 0.002) { this.cam[f] += d * k; busy = true; } else this.cam[f] = this.goal[f];
    }
    if (this.orbit) {
      const w = this.calm ? 0.6 : (now - this.started) / 6000 + 0.6;
      this.cam = { pitch: 25 + Math.sin(w * 0.7) * 4, yaw: Math.sin(w) * 34, zoom: 2.25, tx: Math.sin(w * 0.8) * 1.2, tz: -0.6 };
      busy = !this.calm;
    }

    // Players glide and lean; everyone watches the ball.
    for (const [id, a] of this.actors) {
      const t = clamp((now - a.t0) / a.dur, 0, 1);
      if (t < 1) busy = true;
      const e = ease(t);
      a.x = mix(a.fx, a.tx, e);
      a.z = mix(a.fz, a.tz, e);
      a.y = t < 1 ? Math.sin(Math.PI * t) * 0.16 : 0;
      const face = a.side === 'home' ? 1 : -1;
      const dx = (this.ballPos[0] - a.x) * face, dz = (a.z - this.ballPos[2]) * face;
      const want = id === this.carrier ? 0 : clamp(Math.atan2(dx, Math.max(dz, 0.5)), -1, 1) * 0.55;
      const d = want - a.look;
      if (Math.abs(d) > 0.004) { a.look += d * (this.calm ? 1 : 1 - Math.exp(-dt * 6)); busy = true; }
    }

    // Ball: rolls with a dribble, flies with a pass or shot.
    const bt = clamp((now - this.ballT0) / this.ballDur, 0, 1);
    const dribbling = this.ballArc === 0;
    const be = dribbling ? ease(bt) : bt;
    const old = this.ballPos;
    this.ballPos = [mix(this.ballFrom[0], this.ballTo[0], be), mix(this.ballFrom[1], this.ballTo[1], be) + this.ballArc * 4 * bt * (1 - bt), mix(this.ballFrom[2], this.ballTo[2], be)];
    if (bt < 1) busy = true;
    this.roll(this.ballPos[0] - old[0], this.ballPos[2] - old[2]);

    if (this.confetti.length) {
      busy = true;
      for (const c of this.confetti) {
        if (now < c.born) continue;
        c.v[1] -= 11 * dt;
        const drag = Math.exp(-dt * 1.3);
        c.v = [c.v[0] * drag, Math.max(c.v[1] * drag, -3), c.v[2] * drag];
        c.p = [c.p[0] + c.v[0] * dt, c.p[1] + c.v[1] * dt, c.p[2] + c.v[2] * dt];
        c.r += c.w * dt;
      }
      this.confetti = this.confetti.filter((c) => c.p[1] > 0.02);
    }
    if (p.selected && !this.calm) busy = true; // the selection ring pulses
    this.draw((now - this.started) / 1000);
    if (busy) this.kick();
  };

  private roll(dx: number, dz: number) {
    const d = Math.hypot(dx, dz);
    if (d < 1e-5) return;
    const a = d / 0.165 * 0.6, c = Math.cos(a), s = Math.sin(a), x = dz / d, z = -dx / d, t = 1 - c;
    // Rotation about (x, 0, z), applied before the current spin (inverse, since it maps world to ball).
    const r = [t * x * x + c, s * z, t * x * z, -s * z, c, s * x, t * x * z, -s * x, t * z * z + c];
    const m = this.spin, o = new Float32Array(9);
    // spin' = spin * transpose(R)
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[j * 3 + i] = m[i] * r[j] + m[3 + i] * r[3 + j] + m[6 + i] * r[6 + j];
    this.spin = o;
  }

  private draw(t: number) {
    const gl = this.gl, p = this.props!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr)), h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.aim(w / h);
    const kit = { home: { f: linear(p.kits.home.fill), i: linear(p.kits.home.ink) }, away: { f: linear(p.kits.away.fill), i: linear(p.kits.away.ink) } };

    // Per-player instance data, grouped by pose.
    const groups: number[][] = ROLE_LIST.map(() => []);
    const bases: number[] = [];
    const moving = performance.now();
    for (const [id, a] of this.actors) {
      const gk = a.role === 'GK';
      const f = gk ? kit[a.side].i : kit[a.side].f, i = gk ? kit[a.side].f : kit[a.side].i;
      const u = hashId(id);
      const lean = moving - a.t0 < a.dur ? Math.sin(Math.PI * clamp((moving - a.t0) / a.dur, 0, 1)) * -0.16 : 0;
      const yaw = (a.side === 'home' ? 0 : Math.PI) - a.look;
      const skin = linear(SKIN[u % 7]), hair = linear(HAIR[(u >> 3) % 7]);
      groups[ROLE_LIST.indexOf(a.role)].push(a.x, a.y + BASE_H, a.z, yaw, ...f, lean, ...i, FIG_SCALE, ...skin, 0, ...hair, 0);
      bases.push(a.x, a.y, a.z, 0, ...kit[a.side].f, 0, ...kit[a.side].i, 1, ...skin, 0, ...hair, 0);
    }
    const white: V3 = [0.9, 0.92, 0.95];
    const still = (x: number, y: number, z: number) => [x, y, z, 0, ...white, 0, 0.55, 0.6, 0.66, 1, 0, 0, 0, 0, 0, 0, 0, 0];

    const shadowM = mul(ortho(14.5, 16.5, 1, 60), lookAt([SUN[0] * 30, SUN[1] * 30, SUN[2] * 30], [0, 0, 0]));
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    const casters = (mode: (m: number, boot: V3) => void) => {
      mode(0, [0.92, 0.92, 0.2]);
      groups.forEach((g, i) => this.instances(this.figs[i], g));
      mode(2, [1, 0.72, 0.28]);
      this.instances(this.base, bases);
      mode(3, [0, 0, 0]);
      this.instances(this.goals, still(0, 0, 0));
      mode(1, [0, 0, 0]);
      this.instances(this.ballPart, still(...this.ballPos));
    };

    // 1. Shadows.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFb);
    gl.viewport(0, 0, SHADOW, SHADOW);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.CULL_FACE);
    const dp = this.prog.depth;
    gl.useProgram(dp.p);
    gl.uniformMatrix4fv(dp.u('u_vp'), false, shadowM);
    gl.uniformMatrix3fv(dp.u('u_spin'), false, this.spin);
    casters(() => undefined);

    // 2. The arena.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.008, 0.016, 0.045, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const lit = (pr: { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null }) => {
      gl.useProgram(pr.p);
      gl.uniformMatrix4fv(pr.u('u_vp'), false, this.vp);
      gl.uniformMatrix4fv(pr.u('u_shadowM'), false, shadowM);
      gl.uniform3fv(pr.u('u_eye'), this.eye);
      gl.uniform3fv(pr.u('u_sun'), SUN);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
      gl.uniform1i(pr.u('u_shadow'), 1);
      gl.activeTexture(gl.TEXTURE0);
    };
    const pp = this.prog.pitch;
    lit(pp);
    gl.uniform1i(pp.u('u_tex'), 0);
    gl.uniform1f(pp.u('u_t'), this.calm ? 0 : t);
    gl.uniform3fv(pp.u('u_side'), linear(p.theme.frame));
    gl.uniform3fv(pp.u('u_ca'), kit.home.f);
    gl.uniform3fv(pp.u('u_cb'), kit.away.f);
    gl.enable(gl.CULL_FACE);
    const env = (part: Part, mode: number, tex?: WebGLTexture) => {
      gl.uniform1i(pp.u('u_mode'), mode);
      gl.bindTexture(gl.TEXTURE_2D, tex ?? this.pitchTex);
      gl.bindVertexArray(part.vao);
      gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0);
    };
    env(this.env.top, 0);
    env(this.env.side, 1);
    env(this.env.floor, 2);
    env(this.env.led, 3, this.ledTex);
    env(this.env.crowd, 4);

    // 3. Players, bases, ball, goals.
    const mp = this.prog.mesh;
    lit(mp);
    gl.uniformMatrix3fv(mp.u('u_spin'), false, this.spin);
    gl.uniform3fv(mp.u('u_ico'), new Float32Array(ICO));
    gl.disable(gl.CULL_FACE);
    casters((m, boot) => {
      gl.uniform1i(mp.u('u_mode'), m);
      gl.uniform3fv(mp.u('u_boot'), boot);
    });

    // 4. Glows on the grass, then nets, then tags and effects.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    const sp = this.prog.sprite;
    const sprites = (list: number[], flat: boolean) => {
      if (!list.length) return;
      gl.useProgram(sp.p);
      gl.uniformMatrix4fv(sp.u('u_vp'), false, this.vp);
      gl.uniform3fv(sp.u('u_right'), this.right);
      gl.uniform3fv(sp.u('u_up'), this.up);
      gl.uniform1f(sp.u('u_flat'), flat ? 1 : 0);
      gl.uniform1f(sp.u('u_t'), this.calm ? 0 : t);
      gl.uniform1i(sp.u('u_atlas'), 0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      gl.bindVertexArray(this.spriteVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list), gl.DYNAMIC_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.length / 16);
    };
    const css = (s: string) => linear(s).map((v) => Math.pow(v, 1 / 2.2)) as V3;
    const marks: number[] = [];
    p.marks.forEach((m, i) => marks.push(m.x, 0.012 + i * 0.0001, m.z, 0, m.w, m.h ?? m.w, m.rot ?? 0, m.shape, ...css(m.color), m.alpha ?? 1, m.dashes ?? 0, 0, 0, 0));
    sprites(marks, true);
    const np = this.prog.net;
    gl.useProgram(np.p);
    gl.uniformMatrix4fv(np.u('u_vp'), false, this.vp);
    gl.bindVertexArray(this.env.net.vao);
    gl.drawElements(gl.TRIANGLES, this.env.net.count, gl.UNSIGNED_INT, 0);

    const tags: number[] = [];
    const sorted = [...this.actors].sort((a, b) => this.project([b[1].x, 1, b[1].z])[2] - this.project([a[1].x, 1, a[1].z])[2]);
    for (const [id, a] of sorted) {
      const gk = a.role === 'GK';
      const flag = p.flagged.includes(id);
      const f = flag ? css('#ffd400') : css(gk ? p.kits[a.side].ink : p.kits[a.side].fill);
      const i = flag ? css('#111111') : css(gk ? p.kits[a.side].fill : p.kits[a.side].ink);
      tags.push(a.x, a.y + FIG_TOP + 0.24, a.z, 1, 0.38, 0.215, 0, 9, ...f, 1, ...i, ROLE_LIST.indexOf(a.role));
    }
    gl.depthMask(true);
    sprites(tags, false);
    gl.depthMask(false);
    if (this.confetti.length) {
      const now = performance.now();
      const c: number[] = [];
      for (const q of this.confetti) if (now >= q.born) c.push(...q.p, 0, 0.09, 0.14 * Math.abs(Math.cos(q.r * 1.7)) + 0.02, q.r, 10, ...q.c, 1, 0, 0, 0, 0);
      sprites(c, false);
    }
    // Floodlights at the corners of the ground.
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    const fl: number[] = [];
    for (const x of [-21, 21]) for (const z of [-25, 25]) fl.push(x, 14.5, z, 2, 6, 6, 0, 8, 0.6, 0.75, 1, 0.5, 0, 0, 0, 0, x, 14.5, z, 2, 1.8, 1.1, 0, 8, 1, 1, 1, 1, 0, 0, 0, 0);
    sprites(fl, false);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  private instances(part: Part, data: number[]) {
    if (!data.length) return;
    const gl = this.gl;
    gl.bindVertexArray(part.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    gl.drawElementsInstanced(gl.TRIANGLES, part.count, gl.UNSIGNED_INT, 0, data.length / 20);
  }
}

const FOV = (30 * Math.PI) / 180;
