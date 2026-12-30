import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { COLS, ROWS, canShootFrom, getPiece, type Cell, type GameState, type Side } from '../engine';
import { Board, type BoardProps, type OverlayKind } from './Board';
import { Scene, loadFigures, wx, wz, type Mark, type View } from './gl/scene';

/**
 * The stadium view of the board. Takes the same props as the flat Board and
 * reports taps in the same way, so the rules and controls are identical in both.
 * Falls back to the flat board wherever WebGL2 is missing or fails.
 */
interface Props extends BoardProps {
  moment?: { side: Side; phase: 'splash' | 'replay' } | null;
  /** Home page: no controls, slow camera drift. */
  showcase?: boolean;
}

const MARK: Record<OverlayKind, Pick<Mark, 'shape' | 'color' | 'w'>> = {
  move: { shape: 0, color: '#ffffff', w: 0.36 },
  moveDanger: { shape: 0, color: '#ff4d4d', w: 0.42 },
  moveTackle: { shape: 0, color: '#4dffa0', w: 0.42 },
  pass: { shape: 1, color: '#7fdcff', w: 0.62 },
  passLost: { shape: 1, color: '#ff4d4d', w: 0.62 },
  passOffside: { shape: 1, color: '#ffd400', w: 0.62 },
  oneTwo: { shape: 2, color: '#ffcf5c', w: 0.64 },
  run: { shape: 3, color: '#ffcf5c', w: 0.44 },
  pending: { shape: 4, color: '#ffcf5c', w: 0.6 },
};

/** A dashed glowing line between two squares. */
function streak(a: Cell, b: Cell, color: string): Mark {
  const x0 = wx(a.c), z0 = wz(a.r), x1 = wx(b.c), z1 = wz(b.r);
  const l = Math.hypot(x1 - x0, z1 - z0);
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: l / 2, h: 0.09, rot: Math.atan2(z1 - z0, x1 - x0), shape: 7, color, dashes: Math.max(1, l * 0.9) };
}

function marksFor(p: Props): Mark[] {
  const out: Mark[] = [];
  if (p.zone) for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (canShootFrom(p.zone, { c, r })) out.push({ x: wx(c), z: wz(r), w: 0.5, shape: 6, color: '#ffcf5c' });
  if (p.offside) {
    const z = p.offside.side === 'home' ? ROWS - 1 - p.offside.line - ROWS / 2 : p.offside.line + 1 - ROWS / 2;
    out.push({ x: 0, z, w: COLS / 2, h: 0.07, shape: 7, color: '#ffd400', dashes: 12 });
  }
  const sel = p.selected ? p.state.pieces.find((q) => q.id === p.selected) : undefined;
  if (sel) out.push({ x: wx(sel.pos.c), z: wz(sel.pos.r), w: 0.7, shape: 5, color: '#ffcf5c' });
  for (const o of p.overlays ?? []) {
    out.push({ x: wx(o.cell.c), z: wz(o.cell.r), ...MARK[o.kind] });
    if (o.kind === 'pending' && sel) out.push(streak(sel.pos, o.cell, '#ffcf5c'));
  }
  if (p.shot && p.shot.path.length) {
    const end = p.shot.path[p.shot.path.length - 1];
    out.push({ ...streak(p.shot.from, end, p.shot.outcome === 'goal' ? '#4dffa0' : '#ff4d4d'), h: 0.13 });
  }
  if (p.arrow) out.push({ ...streak(p.arrow.from, p.arrow.to, '#ffd400'), h: 0.13 });
  return out;
}

const VIEWS: Array<[View, string]> = [['broadcast', 'TV'], ['top', 'Top'], ['close', 'Close']];

export default function Board3D(props: Props) {
  const { showcase } = props;
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [view, setView] = useState<View>('broadcast');

  const push = () => {
    const p = latest.current;
    scene.current?.update({
      pieces: p.state.pieces, ball: p.state.ball, theme: p.theme, kits: p.kits, marks: marksFor(p), flagged: p.flagged ?? [], selected: p.selected ?? null, moment: p.moment ?? null,
    });
  };

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let off = false;
    let ro: ResizeObserver | undefined;
    let io: IntersectionObserver | undefined;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    loadFigures()
      .then((meshes) => {
        if (off) return;
        el.prepend(canvas);
        const s = new Scene(canvas, meshes, () => setStatus('failed'));
        s.orbit = !!latest.current.showcase;
        scene.current = s;
        ro = new ResizeObserver(() => s.kick());
        ro.observe(el);
        io = new IntersectionObserver((e) => s.setVisible(e[e.length - 1].isIntersecting));
        io.observe(el);
        push();
        setStatus('ready');
      })
      .catch((e) => {
        console.warn('3D board unavailable, using the flat board:', e);
        if (!off) setStatus('failed');
      });
    return () => {
      off = true;
      ro?.disconnect();
      io?.disconnect();
      scene.current?.destroy();
      scene.current = null;
      canvas.remove();
    };
  }, []);

  useLayoutEffect(push);

  // One finger or the mouse: tap to play, drag sideways to turn the camera. Two fingers: pinch to zoom.
  const ptr = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: false, pinch: 0 });
  const local = (e: { clientX: number; clientY: number }) => {
    const b = host.current!.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const target = (e: { clientX: number; clientY: number }) => {
    const q = local(e);
    const hit = scene.current?.pick(q.x, q.y);
    if (!hit) return null;
    // An offered square on the grass wins over a figure standing in front of it.
    const on = (c: Cell | null) => !!c && (latest.current.overlays ?? []).some((o) => o.cell.c === c.c && o.cell.r === c.r);
    if (on(hit.cell) && !(hit.figure && on(hit.figure))) return { cell: hit.cell!, at: hit.at };
    if (hit.figure) return { cell: hit.figure, at: { x: hit.figure.c + 0.5, y: hit.figure.r + 0.5 } };
    return hit.cell ? { cell: hit.cell, at: hit.at } : null;
  };
  const down = (e: React.PointerEvent) => {
    ptr.current.set(e.pointerId, local(e));
    if (ptr.current.size === 1) gesture.current = { moved: false, pinch: 0 };
    else gesture.current.moved = true;
  };
  const move = (e: React.PointerEvent) => {
    const prev = ptr.current.get(e.pointerId);
    const q = local(e);
    if (!prev) {
      if (e.pointerType === 'mouse') props.onHover?.(target(e)?.cell ?? null);
      return;
    }
    const s = scene.current;
    if (!s) return;
    if (ptr.current.size === 1) {
      const dx = q.x - prev.x, dy = q.y - prev.y;
      if (!gesture.current.moved && Math.hypot(dx, dy) < 7) return;
      if (!gesture.current.moved) {
        gesture.current.moved = true;
        host.current!.setPointerCapture?.(e.pointerId);
      }
      if (s.zoomed) s.pan(dx, dy);
      else s.nudge(-dx * 0.28, e.pointerType === 'mouse' ? dy * 0.2 : 0);
      ptr.current.set(e.pointerId, q);
      return;
    }
    ptr.current.set(e.pointerId, q);
    const [a, b] = [...ptr.current.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (gesture.current.pinch) s.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / gesture.current.pinch);
    gesture.current.pinch = d;
  };
  const up = (e: React.PointerEvent) => {
    const was = ptr.current.delete(e.pointerId);
    gesture.current.pinch = 0;
    if (!was || gesture.current.moved || e.type !== 'pointerup') return;
    const t = target(e);
    if (t) props.onCell?.(t.cell, t.at);
  };
  useEffect(() => {
    const el = host.current;
    if (!el || showcase) return;
    // Ctrl/⌘ + wheel zooms (also how trackpads report a pinch); a plain wheel still scrolls the page.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const q = local(e);
      scene.current?.zoomAt(q.x, q.y, Math.exp(-e.deltaY * 0.004));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [showcase, status]);

  if (status === 'failed') return <Board {...props} />;
  const carrier = props.state.ball.carrier ? getPiece(props.state as GameState, props.state.ball.carrier) : undefined;
  const label = `SYNOCHÍ board, stadium view${carrier ? `. ${carrier.side === 'home' ? 'Blue' : 'Red'} have the ball` : ''}`;
  const play = showcase
    ? {}
    : { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up, onPointerLeave: () => props.onHover?.(null) };
  return (
    <div className={`stadium ${showcase ? 'showcase' : ''}`}>
      {!showcase && (
        <div className="cam" role="group" aria-label="Camera">
          <span>Drag to turn, pinch to zoom</span>
          {VIEWS.map(([v, name]) => (
            <button key={v} type="button" disabled={status !== 'ready'} aria-pressed={v === view} onClick={() => { setView(v); scene.current?.setView(v); }}>{name}</button>
          ))}
        </div>
      )}
      <div ref={host} className="board3d" role="img" aria-label={label} {...play}>
        {status === 'loading' && <p className="board3d-wait">Opening the stadium…</p>}
      </div>
    </div>
  );
}
