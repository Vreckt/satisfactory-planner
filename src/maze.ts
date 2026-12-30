import type { Box, Dir, V3 } from './model.ts';

/*
 * Plus court chemin horizontal entre deux connecteurs, à angles droits, avec peu de virages (A*).
 * Sert aux liaisons quand les tracés simples sont tous bloqués.
 */

const PITCH = 2, HALF = 0.85, STUB = 3, TURN = 6;
interface Tip { p: V3; dir: Dir }
const WAYS: Dir[] = [{ x: 1, z: 0 }, { x: 0, z: 1 }, { x: -1, z: 0 }, { x: 0, z: -1 }];

/** Coordonnées de la grille : tous les 2 m, plus celles des deux extrémités. */
function ticks(lo: number, hi: number, own: number[]): number[] {
  const out = [...new Set(own)];
  for (let v = lo + 1; v < hi; v += PITCH) if (own.every((o) => Math.abs(o - v) >= PITCH)) out.push(v);
  return out.filter((v) => v > lo + HALF && v < hi - HALF).sort((a, b) => a - b);
}

/** Virages du chemin de `a` (départ) à `b` (arrivée, `dir` dans le sens de la marche), ou null. `blocks` : volumes à cette hauteur. */
export function maze(a: Tip, b: Tip, blocks: Box[], land: Box): V3[] | null {
  const from = [a.p[0] + a.dir.x * STUB, a.p[2] + a.dir.z * STUB], to = [b.p[0] - b.dir.x * STUB, b.p[2] - b.dir.z * STUB];
  const xs = ticks(land.x0, land.x1, [from[0], to[0]]), zs = ticks(land.z0, land.z1, [from[1], to[1]]), W = xs.length, L = zs.length;
  const start = xs.indexOf(from[0]) + W * zs.indexOf(from[1]), goal = xs.indexOf(to[0]) + W * zs.indexOf(to[1]);
  if (![from[0], to[0]].every((x) => xs.includes(x)) || ![from[1], to[1]].every((z) => zs.includes(z))) return null;
  // Passage fermé à droite (1) ou en bas (2) d'un point.
  const shut = new Uint8Array(W * L);
  const first = (list: number[], v: number) => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] > v) hi = m; else lo = m + 1; } return lo; };
  for (const k of blocks) {
    const x0 = k.x0 - HALF, x1 = k.x1 + HALF, z0 = k.z0 - HALF, z1 = k.z1 + HALF, i0 = first(xs, x0), j0 = first(zs, z0);
    for (let j = Math.max(0, j0 - 1); j < L && zs[j] < z1; j++) for (let i = Math.max(0, i0 - 1); i < W && xs[i] < x1; i++) {
      if (j >= j0) shut[i + W * j] |= 1;
      if (i >= i0) shut[i + W * j] |= 2;
    }
  }
  const N = W * L, cost = new Float64Array(N * 4).fill(Infinity), back = new Int32Array(N * 4).fill(-1), heap: [number, number][] = [];
  const push = (f: number, s: number) => {
    let i = heap.push([f, s]) - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], end = heap.pop()!;
    if (heap.length) {
      heap[0] = end;
      for (let i = 0; ;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; }
    }
    return top;
  };
  const side = (d: Dir) => WAYS.findIndex((w) => w.x === d.x && w.z === d.z), last = side(b.dir);
  const rest = (n: number) => Math.abs(xs[n % W] - to[0]) + Math.abs(zs[Math.floor(n / W)] - to[1]);
  const s0 = start * 4 + side(a.dir);
  cost[s0] = 0; push(rest(start), s0);
  while (heap.length) {
    const [f, s] = pop(), n = s >> 2, d = s & 3, i = n % W, j = Math.floor(n / W);
    if (f > cost[s] + rest(n) + 1e-6 + (n === goal && d !== last ? TURN : 0)) continue;
    if (n === goal && d === last) {
      const pts: V3[] = [];
      for (let k = s; k >= 0; k = back[k]) pts.unshift([xs[(k >> 2) % W], a.p[1], zs[Math.floor((k >> 2) / W)]]);
      // Seuls les virages comptent.
      const all = [a.p, ...pts, b.p];
      return pts.filter((p, k) => { const u = all[k], v = all[k + 2]; return !((u[0] === p[0] && p[0] === v[0]) || (u[2] === p[2] && p[2] === v[2])); });
    }
    for (let e = 0; e < 4; e++) {
      if ((e + 2) % 4 === d) continue;
      const turn = e === d ? 0 : TURN;
      const stay = n === goal && e === last && e !== d;
      const ni = i + (stay ? 0 : WAYS[e].x), nj = j + (stay ? 0 : WAYS[e].z);
      if (ni < 0 || nj < 0 || ni >= W || nj >= L) continue;
      const m = ni + W * nj, gate = Math.min(n, m), t = m * 4 + e;
      if (!stay && shut[gate] & (WAYS[e].x ? 1 : 2)) continue;
      const c = cost[s] + turn + Math.abs(xs[ni] - xs[i]) + Math.abs(zs[nj] - zs[j]);
      if (c < cost[t] - 1e-9) { cost[t] = c; back[t] = s; push(c + rest(m), t); }
    }
  }
  return null;
}
