import { BUILDINGS, LINES, FOUNDATION, insetOf, PIPE_Y, PORT_Y, type BuildingDef, type Port } from './catalog.ts';
import { canSupply, GOODS, hasPurity, MAX_CLOCK, PUMPS, RECIPES, suppliesFluid } from './recipes.ts';

export type V3 = [number, number, number];
export interface Item {
  id: string; t: string; x: number; y: number; z: number;
  /** Quarts de tour, sens horaire vu de dessus. */
  r: number;
  w?: number; l?: number; h?: number;
  label?: string;
  /** Ascenseur descendant. */
  down?: boolean;
  /** Ascenseur : quarts de tour de son entrée et de sa sortie, orientables séparément comme dans le jeu. */
  turnIn?: number; turnOut?: number;
  /** Tuyau vertical : pompe fixée dessus, et sa hauteur par rapport au bas. */
  pump?: { t: string; at: number };
  /** Recette, cadence (1 = 100 %), pureté du nœud, apport extérieur (objet, quantité/min). */
  rec?: string; clock?: number; purity?: number; src?: { g: string; q: number };
  /** Passage d'une ligne de production : ce qui y arrive ou en part. Gardé quand une liaison le remplace par un convoyeur vertical. */
  io?: { g: string; q: number; way: 'in' | 'out' };
  /** Répartiteur intelligent : connecteur de trop-plein, qui ne reçoit que ce que les autres sorties refusent. */
  over?: number;
}
/** Extrémité libre, ou accrochée au connecteur `port` d'un bâtiment (-1 : sommet, pour l'électricité). */
export type End = { p: V3 } | { b: string; port: number };
export interface Line { id: string; t: string; a: End; b: End; pts: V3[] }
export type Door = '' | 'wall' | 'floor';
/** Ce que l'on demande à une ligne de production. */
export interface Rules {
  /** `door` : départ propre à ce produit. */
  goods: { good: string; rate: number; door?: Door }[];
  /** Ressources : quantité par minute (`q`), nombre d'entrées (`n`), arrivée propre (`door`), ligne ou stock qui la fournit (`from`), ne pas la prendre d'office dans le stock (`apart`). */
  avail: Record<string, { q?: number; n?: number; door?: Door; from?: string; apart?: boolean }>;
  choices: Record<string, string>;
  belt: string; pipe: string;
  /** En cas de manque : les premiers produits d'abord, au lieu de réduire tout le monde. */
  priority: boolean;
  /** Réduire la production si les ressources ou la place manquent. */
  shrink: boolean;
  /** Éclats de charge : jamais, seulement si la place manque, ou partout où ils font gagner de la place. */
  shards: '' | 'auto' | 'max';
  /** Nombre d'éclats disponibles ; absent : illimité. */
  shardMax?: number;
  /** Arrivée des ressources et départ des produits : conteneur, trou dans un mur au bord du terrain, ou passage de sol. */
  enter: Door; leave: Door;
}
/** Recherche d'une implantation (factory.ts) dans un rectangle de `w` × `l` fondations, éventuellement fractionnaires. */
export interface Site extends Rules {
  w: number; l: number;
  /** Départ imposé pour certains objets, sous-produits compris. */
  doors?: Record<string, Door>;
  /** Côtés du rectangle où il y a un mur ; absent : tous. */
  borders?: Side[];
}
export type Side = 'n' | 'e' | 's' | 'w';
/** Ligne de production d'une usine, modifiable séparément. */
export interface Production extends Rules {
  id: string; name: string;
  /** Étage, 0 pour le rez-de-chaussée. */
  floor: number;
  /** Emplacement choisi par l'utilisateur, en fondations depuis le coin du terrain ; absent : automatique. */
  zone?: { x: number; z: number; w: number; l: number };
  /** Éléments posés, à remplacer à la prochaine modification. */
  ids: string[];
}
/** Conteneurs du rez-de-chaussée pour un objet : ce qui arrive dans l'usine, ou ce qu'elle a produit. */
export interface Stock {
  id: string; way: 'in' | 'out'; good: string;
  /** Arrivage par minute ; absent : autant que les convoyeurs en portent. */
  q?: number;
  /** Nombre de conteneurs au moins, chacun avec son convoyeur. */
  n?: number;
  /** Convoyeur ou tuyau raccordé à chaque conteneur. */
  line: string;
  /** Bâtiment, et côté de l'usine où il est rangé de préférence. */
  t: string; side: Side;
  /** Créé par l'outil pour un produit ; retiré quand il ne sert plus. */
  auto?: boolean;
  /** Éléments posés, trois par conteneur : le conteneur, son passage, le convoyeur entre les deux. */
  ids: string[];
}
/** Usine : un terrain, des étages, et les lignes de production qu'ils contiennent. */
export interface Factory {
  /** Terrain, en fondations, et coin où il est posé (mètres). */
  w: number; l: number; x: number; y: number; z: number;
  /** Quarts de tour donnés à l'usine, sens horaire ; les lignes refaites ensuite gardent cette orientation. */
  r?: number;
  floors: number;
  /** Hauteur d'un étage, en mètres. */
  height: number;
  /** Hauteur du rez-de-chaussée, si elle diffère. */
  ground?: number;
  /** Ramener au rez-de-chaussée tout ce que les lignes produisent. */
  collect: boolean;
  /** Les liaisons peuvent sortir par les murs et longer la façade. */
  outside: boolean;
  /** Fondations posées : aucune, sous les lignes, ou sur tout le terrain. */
  slab: '' | 'used' | 'full';
  lines: Production[]; stocks: Stock[];
  /** Fondations et liaisons posées par l'outil. */
  slabs: string[]; links: string[];
}
export interface Plan { name: string; items: Record<string, Item>; lines: Record<string, Line>; factory?: Factory }
export interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }
export interface Dir { x: number; z: number }

export const emptyPlan = (name = 'Mon usine'): Plan => ({ name, items: {}, lines: {} });
export const uid = () => Math.random().toString(36).slice(2, 10);
export const defOf = (it: Item): BuildingDef => BUILDINGS.get(it.t)!;
export const isSlab = (it: Item) => defOf(it).shape === 'slab';
export const isBuildingEnd = (e: End): e is { b: string; port: number } => 'b' in e;

export function dims(it: Item) {
  const d = defOf(it);
  return { w: it.w ?? d.w, l: it.l ?? d.l, h: it.h ?? d.h };
}

/** Rotation d'un vecteur horizontal de r quarts de tour. */
export function rot(x: number, z: number, r: number): [number, number] {
  switch (((r % 4) + 4) % 4) {
    case 1: return [-z, x];
    case 2: return [-x, -z];
    case 3: return [z, -x];
    default: return [x, z];
  }
}

/** Volume occupé. Une fondation s'étend SOUS son niveau : les machines du même niveau reposent dessus. */
export function boxOf(it: Item): Box {
  const { w, l, h } = dims(it);
  const [a, b] = it.r % 2 ? [l, w] : [w, l];
  const y0 = isSlab(it) ? it.y - h : it.y;
  return { x0: it.x - a / 2, x1: it.x + a / 2, y0, y1: y0 + h, z0: it.z - b / 2, z1: it.z + b / 2 };
}

export function portsOf(it: Item): Port[] {
  const d = defOf(it);
  if (d.shape !== 'lift') return d.ports;
  const top = dims(it).h - 1;
  const wet = it.t === 'riser', low = wet ? PIPE_Y : PORT_Y, high = top - PORT_Y + low;
  const end = (f: 'in' | 'out', turn = 0): Port => {
    const [dx, dz] = rot(0, f === 'in' ? -1 : 1, turn);
    return { m: wet ? 'pipe' : 'belt', f: wet ? 'io' : f, x: dx, y: (f === 'in') === !!it.down ? high : low, z: dz, dx, dz };
  };
  return [end('in', it.turnIn), end('out', it.turnOut)];
}

export function portWorld(it: Item, i: number): { p: V3; dir: Dir | null; stub: number } {
  const port = portsOf(it)[i];
  if (!port) return { p: [it.x, boxOf(it).y1, it.z], dir: null, stub: 0 };
  const [x, z] = rot(port.x, port.z, it.r);
  const [dx, dz] = rot(port.dx, port.dz, it.r);
  // Le connecteur est à l'intérieur de l'emprise : la ligne en sort tout droit avant de tourner.
  const { w, l } = dims(it);
  return { p: [it.x + x, it.y + port.y, it.z + z], dir: { x: dx, z: dz }, stub: insetOf(port, w, l) + STUB };
}

/** Point où la ligne franchit la face du bâtiment : c'est là que le connecteur est visible et cliquable. */
export function portFace(it: Item, i: number): V3 {
  const { p, dir, stub } = portWorld(it, i), d = stub - STUB;
  return dir ? [p[0] + dir.x * d, p[1], p[2] + dir.z * d] : p;
}

const EPS = 0.05;
/** Tronçon droit imposé devant une machine (rayon de virage d'un convoyeur). */
const STUB = 2;
export const overlap = (a: Box, b: Box) =>
  a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.z0 < b.z1 - EPS && b.z0 < a.z1 - EPS &&
  a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS;

export function union(boxes: Iterable<Box>): Box | null {
  let u: Box | null = null;
  for (const b of boxes) {
    u = u ? {
      x0: Math.min(u.x0, b.x0), x1: Math.max(u.x1, b.x1), y0: Math.min(u.y0, b.y0),
      y1: Math.max(u.y1, b.y1), z0: Math.min(u.z0, b.z0), z1: Math.max(u.z1, b.z1),
    } : { ...b };
  }
  return u;
}

/* ---------- Tracé des lignes ---------- */

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

function hits(ax: number, az: number, bx: number, bz: number, y0: number, y1: number, obstacles: Box[]) {
  const s: Box = {
    x0: Math.min(ax, bx) - 0.8, x1: Math.max(ax, bx) + 0.8, z0: Math.min(az, bz) - 0.8, z1: Math.max(az, bz) + 0.8,
    y0: y0 - 0.4, y1: y1 + 0.4,
  };
  let n = 0;
  for (const o of obstacles) if (overlap(s, o)) n++;
  return n;
}

/**
 * Relie A à B par des segments orthogonaux.
 * `from` / `to` : sens de déplacement imposé au départ / à l'arrivée ; `stub*` : longueur droite requise à un connecteur.
 */
function leg(A: V3, B: V3, from: Dir | null, to: Dir | null, stubA: number, stubB: number, obstacles: Box[]): V3[] {
  const [ax, , az] = A, [bx, , bz] = B;
  if (near(ax, bx) && near(az, bz)) return [A, B];
  let sa = from ? stubA : 0, sb = to ? stubB : 0;
  if (sa && sb && from!.x === to!.x && from!.z === to!.z) {
    const gap = (bx - ax) * from!.x + (bz - az) * from!.z;
    if (gap > 0 && gap < sa + sb) { const k = gap / (sa + sb); sa *= k; sb *= k; }
  }
  const p = { x: ax + (from?.x ?? 0) * sa, z: az + (from?.z ?? 0) * sa };
  const q = { x: bx - (to?.x ?? 0) * sb, z: bz - (to?.z ?? 0) * sb };
  const y0 = Math.min(A[1], B[1]), y1 = Math.max(A[1], B[1]);

  const cuts = (u: number, v: number) => {
    const lo = Math.min(u, v), hi = Math.max(u, v);
    return [u, v, Math.round((u + v) / 2), lo - 3, hi + 3, lo - 7, hi + 7];
  };
  let best: Dir[] = [], bestCost = Infinity;
  const consider = (raw: Dir[]) => {
    const path: Dir[] = [];
    for (const k of raw) {
      const n = path.length;
      if (n && near(path[n - 1].x, k.x) && near(path[n - 1].z, k.z)) continue;
      path.push(k);
    }
    let cost = 0, dir = from;
    const turn = (d: Dir) => {
      if (dir) {
        const dot = dir.x * d.x + dir.z * d.z;
        if (dot < -0.5) cost += 1000; else if (dot < 0.5) cost += 4;
      }
      dir = d;
    };
    for (let i = 1; i < path.length; i++) {
      const u = path[i - 1], v = path[i], len = Math.abs(v.x - u.x) + Math.abs(v.z - u.z);
      turn({ x: Math.sign(v.x - u.x), z: Math.sign(v.z - u.z) });
      cost += len + 60 * hits(u.x, u.z, v.x, v.z, y0, y1, obstacles);
    }
    if (to) turn(to);
    if (cost < bestCost - 1e-6) { bestCost = cost; best = path; }
  };
  const a = { x: ax, z: az }, b = { x: bx, z: bz };
  for (const x of cuts(p.x, q.x)) consider([a, p, { x, z: p.z }, { x, z: q.z }, q, b]);
  for (const z of cuts(p.z, q.z)) consider([a, p, { x: p.x, z }, { x: q.x, z }, q, b]);

  // Points alignés superflus, puis hauteur répartie sur la longueur.
  const out = best.filter((k, i) => {
    if (!i || i === best.length - 1) return true;
    const u = best[i - 1], v = best[i + 1];
    return !((near(u.x, k.x) && near(k.x, v.x)) || (near(u.z, k.z) && near(k.z, v.z)));
  });
  let total = 0;
  const acc = out.map((k, i) => (total += i ? Math.abs(k.x - out[i - 1].x) + Math.abs(k.z - out[i - 1].z) : 0));
  return out.map((k, i): V3 => [k.x, A[1] + ((B[1] - A[1]) * acc[i]) / (total || 1), k.z]);
}

export function endPos(plan: Pick<Plan, 'items'>, e: End): { p: V3; dir: Dir | null; stub: number } {
  return isBuildingEnd(e) ? portWorld(plan.items[e.b], e.port) : { p: e.p, dir: null, stub: 0 };
}

/** Polyligne (non arrondie) suivie par une ligne. */
export function route(plan: Pick<Plan, 'items'>, line: Pick<Line, 't' | 'a' | 'b' | 'pts'>, obstacles: Box[]): V3[] {
  const kind = LINES.get(line.t)!.kind;
  const a = endPos(plan, line.a), b = endPos(plan, line.b);
  if (kind === 'power') return [a.p, ...line.pts, b.p];
  const stops = [a.p, ...line.pts, b.p];
  let dir = a.dir;
  const path: V3[] = [a.p];
  for (let i = 1; i < stops.length; i++) {
    const last = i === stops.length - 1;
    const to = last && b.dir ? { x: -b.dir.x, z: -b.dir.z } : null;
    const part = leg(stops[i - 1], stops[i], dir, to, i === 1 ? a.stub : 0, last ? b.stub : 0, obstacles);
    path.push(...part.slice(1));
    const n = path.length, dx = path[n - 1][0] - path[n - 2][0], dz = path[n - 1][2] - path[n - 2][2];
    if (!near(dx, 0) || !near(dz, 0)) dir = { x: Math.sign(Math.round(dx * 1e6)), z: Math.sign(Math.round(dz * 1e6)) };
  }
  return path;
}

/** Arrondit les virages (rayon max. donné). */
export function smooth(path: V3[], radius: number): V3[] {
  if (path.length < 3 || !radius) return path;
  const out: V3[] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const [u, k, v] = [path[i - 1], path[i], path[i + 1]];
    const du = distance(u, k), dv = distance(k, v);
    const r = Math.min(radius, du / 2, dv / 2);
    if (r < 0.01) { out.push(k); continue; }
    const mix = (from: V3, to: V3, t: number): V3 => [0, 1, 2].map((j) => from[j] + (to[j] - from[j]) * t) as V3;
    const s = mix(k, u, r / du), e = mix(k, v, r / dv);
    for (let n = 0; n <= 6; n++) out.push(mix(mix(s, k, n / 6), mix(k, e, n / 6), n / 6));
  }
  out.push(path[path.length - 1]);
  return out;
}

export const distance = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const pathLength = (p: V3[]) => p.reduce((s, k, i) => (i ? s + distance(p[i - 1], k) : 0), 0);

/* ---------- Contrôles ---------- */

export interface Problem { text: string; ids: string[]; level: 'error' | 'warn' }
export interface Analysis {
  paths: Record<string, V3[]>;
  problems: Problem[];
  /** Éléments en collision. */
  bad: Set<string>;
}

export const MAX_SLOPE = 35;

export function lineBoxes(path: V3[]): Box[] {
  const out: Box[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const n = near(a[1], b[1]) ? 1 : Math.max(1, Math.ceil(distance(a, b) / 2));
    for (let k = 0; k < n; k++) {
      const at = (j: number, t: number) => a[j] + ((b[j] - a[j]) * t) / n;
      const lo = (j: number) => Math.min(at(j, k), at(j, k + 1)), hi = (j: number) => Math.max(at(j, k), at(j, k + 1));
      out.push({ x0: lo(0) - 0.8, x1: hi(0) + 0.8, y0: lo(1) - 0.4, y1: hi(1) + 0.4, z0: lo(2) - 0.8, z1: hi(2) + 0.8 });
    }
  }
  return out;
}

/** Partie d'une ligne hors des bâtiments qu'elle raccorde : à l'intérieur, plusieurs lignes se rejoignent normalement. */
export function outside(plan: Pick<Plan, 'items'>, line: Line, path: V3[]): V3[] {
  const cut = [...path];
  if (isBuildingEnd(line.a)) cut[0] = portFace(plan.items[line.a.b], line.a.port);
  if (isBuildingEnd(line.b)) cut[cut.length - 1] = portFace(plan.items[line.b.b], line.b.port);
  return cut;
}

const nameOf = (it: Item) => it.label || defOf(it).name;

/** Un ascenseur traverse les planchers via une trémie : pas une collision. */
const mayCross = (a: Item, b: Item) =>
  (defOf(a).shape === 'lift' && isSlab(b)) || (defOf(b).shape === 'lift' && isSlab(a));

export function analyse(plan: Plan): Analysis {
  const items = Object.values(plan.items);
  const obstacles = items.filter((i) => !isSlab(i)).map(boxOf);
  const paths: Analysis['paths'] = {};
  const problems: Problem[] = [];
  const bad = new Set<string>();

  const sorted = items.map((it) => ({ it, box: boxOf(it) })).sort((a, b) => a.box.x0 - b.box.x0);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].box.x0 < a.box.x1 - EPS; j++) {
      const b = sorted[j];
      if (!overlap(a.box, b.box) || mayCross(a.it, b.it)) continue;
      bad.add(a.it.id).add(b.it.id);
      problems.push({ level: 'error', ids: [a.it.id, b.it.id], text: `Collision : ${nameOf(a.it)} / ${nameOf(b.it)}` });
    }
  }

  const solid: { line: Line; boxes: Box[]; hull: Box }[] = [];
  for (const line of Object.values(plan.lines)) {
    const def = LINES.get(line.t)!;
    const path = (paths[line.id] = route(plan, line, obstacles));
    if (def.kind !== 'belt' && def.kind !== 'pipe') continue;
    const warn = (text: string) => problems.push({ level: 'warn', ids: [line.id], text: `${def.name} : ${text}` });
    if (!isBuildingEnd(line.a) || !isBuildingEnd(line.b)) warn('extrémité non raccordée');
    if (def.kind === 'belt') {
      const slope = Math.max(...path.slice(1).map((k, i) => {
        const p = path[i];
        return (Math.atan2(Math.abs(k[1] - p[1]), Math.hypot(k[0] - p[0], k[2] - p[2])) * 180) / Math.PI;
      }));
      if (slope > MAX_SLOPE + 0.1) warn(`pente de ${Math.round(slope)}° (max. ${MAX_SLOPE}°), utiliser un convoyeur vertical`);
    }
    const boxes = lineBoxes(outside(plan, line, path)), hull = union(boxes)!;
    for (const { it, box } of sorted) {
      if ([line.a, line.b].some((e) => isBuildingEnd(e) && e.b === it.id)) continue;
      if (overlap(hull, box) && boxes.some((b) => overlap(b, box))) {
        bad.add(line.id);
        problems.push({ level: 'warn', ids: [line.id, it.id], text: `${def.name} traverse ${nameOf(it)}` });
      }
    }
    for (const o of solid) {
      // De part et d'autre d'un même trou mural, épais de 1 m.
      if (isBuildingEnd(line.a) && isBuildingEnd(o.line.b) && line.a.b === o.line.b.b && plan.items[line.a.b].t.startsWith('wall-')) continue;
      if (isBuildingEnd(line.b) && isBuildingEnd(o.line.a) && line.b.b === o.line.a.b && plan.items[line.b.b].t.startsWith('wall-')) continue;
      if (overlap(hull, o.hull) && boxes.some((b) => o.boxes.some((c) => overlap(b, c)))) {
        bad.add(line.id).add(o.line.id);
        problems.push({ level: 'warn', ids: [line.id, o.line.id], text: `${def.name} croise ${LINES.get(o.line.t)!.name}` });
      }
    }
    solid.push({ line, boxes, hull });
  }
  problems.sort((a, b) => Number(a.level === 'warn') - Number(b.level === 'warn'));
  return { paths, problems, bad };
}

/** Fondations manquantes, au niveau `y`, sous tout ce qui repose à ce niveau, ou dans toute la zone `whole`. */
export function missingFoundations(plan: Plan, analysis: Analysis, y: number, type: string, whole?: Box): Item[] {
  const F = FOUNDATION;
  const boxes: Box[] = whole ? [whole] : Object.values(plan.items).filter((i) => !isSlab(i) && near(i.y, y)).map(boxOf);
  if (!whole) for (const l of Object.values(plan.lines)) {
    const kind = LINES.get(l.t)!.kind;
    if (kind !== 'power') boxes.push(...lineBoxes(analysis.paths[l.id]).filter((b) => b.y0 >= y - 0.5 && b.y0 < y + 1.6));
  }
  const u = union(boxes);
  if (!u) return [];
  const taken = new Set(Object.values(plan.items).filter((i) => isSlab(i) && near(i.y, y)).map((i) => `${i.x},${i.z}`));
  const out: Item[] = [];
  for (let x = Math.floor((u.x0 + EPS) / F) * F; x < u.x1 - EPS; x += F)
    for (let z = Math.floor((u.z0 + EPS) / F) * F; z < u.z1 - EPS; z += F)
      if (!taken.has(`${x + F / 2},${z + F / 2}`)) out.push({ id: uid(), t: type, x: x + F / 2, y, z: z + F / 2, r: 0 });
  return out;
}

/* ---------- Édition ---------- */

export interface Clip { items: Item[]; lines: Line[] }

/** Lignes entraînées par un déplacement / une copie de `ids`. */
export function carriedLines(plan: Plan, ids: Set<string>): Line[] {
  return Object.values(plan.lines).filter((l) => {
    const ends = [l.a, l.b].filter(isBuildingEnd);
    return ids.has(l.id) ? true : ends.length === 2 && ends.every((e) => ids.has(e.b));
  });
}

/** Extrait une sélection. Une extrémité accrochée à un bâtiment non copié devient libre. */
export function extract(plan: Plan, ids: Set<string>): Clip {
  const items = [...ids].map((i) => plan.items[i]).filter(Boolean);
  const free = (e: End): End => (isBuildingEnd(e) && !ids.has(e.b) ? { p: endPos(plan, e).p } : e);
  const lines = carriedLines(plan, ids).map((l) => ({ ...l, a: free(l.a), b: free(l.b) }));
  return structuredClone({ items, lines });
}

const mapEnd = (e: End, f: (p: V3) => V3): End => (isBuildingEnd(e) ? e : { p: f(e.p) });

/** Rotation autour de (cx, cz) puis translation. */
export function transform(clip: Clip, r: number, cx: number, cz: number, dx: number, dy: number, dz: number): Clip {
  const f = (p: V3): V3 => {
    const [x, z] = rot(p[0] - cx, p[2] - cz, r);
    return [x + cx + dx, p[1] + dy, z + cz + dz];
  };
  return {
    items: clip.items.map((it) => {
      const [x, y, z] = f([it.x, it.y, it.z]);
      return { ...it, x, y, z, r: (it.r + r) % 4 };
    }),
    lines: clip.lines.map((l) => ({ ...l, a: mapEnd(l.a, f), b: mapEnd(l.b, f), pts: l.pts.map(f) })),
  };
}

export function withNewIds(clip: Clip): Clip {
  const ids = new Map(clip.items.map((i) => [i.id, uid()]));
  const e = (x: End): End => (isBuildingEnd(x) ? { b: ids.get(x.b)!, port: x.port } : x);
  return {
    items: clip.items.map((i) => ({ ...i, id: ids.get(i.id)! })),
    lines: clip.lines.map((l) => ({ ...l, id: uid(), a: e(l.a), b: e(l.b) })),
  };
}

export function insert(plan: Plan, clip: Clip) {
  for (const i of clip.items) plan.items[i.id] = i;
  for (const l of clip.lines) plan.lines[l.id] = l;
}

export function remove(plan: Plan, ids: Set<string>) {
  for (const id of ids) { delete plan.items[id]; delete plan.lines[id]; }
  for (const l of Object.values(plan.lines))
    if ([l.a, l.b].some((e) => isBuildingEnd(e) && !plan.items[e.b])) delete plan.lines[l.id];
}

/** Retire les réglages de production invalides ou inconnus. */
function settings(it: Item): Item {
  if (it.rec !== undefined && RECIPES.get(it.rec)?.m !== it.t) delete it.rec;
  if (it.clock !== undefined && !(typeof it.clock === 'number' && it.clock >= 0.01 && it.clock <= MAX_CLOCK)) delete it.clock;
  if (it.purity !== undefined && !(hasPurity(it.t) && [0.5, 1, 2].includes(it.purity))) delete it.purity;
  if (it.src !== undefined && !(canSupply(it.t) && GOODS.get(it.src?.g)?.fluid === suppliesFluid(it.t)
    && typeof it.src.q === 'number' && it.src.q > 0 && Number.isFinite(it.src.q))) delete it.src;
  for (const k of ['turnIn', 'turnOut'] as const) if (it[k] !== undefined && ![1, 2, 3].includes(it[k])) delete it[k];
  if (it.pump !== undefined && !(it.t === 'riser' && PUMPS.has(it.pump?.t) && Number.isFinite(it.pump.at) && it.pump.at >= 0 && it.pump.at <= 51)) delete it.pump;
  if (it.over !== undefined && !(it.t === 'splitter-smart' && [1, 2, 3].includes(it.over))) delete it.over;
  if (it.io !== undefined && !(GOODS.has(it.io?.g) && it.io.q > 0 && (it.io.way === 'in' || it.io.way === 'out'))) delete it.io;
  return it;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v), pos = (v: unknown): v is number => num(v) && v > 0;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((i) => typeof i === 'string') : []);

/** Relit les réglages d'une ligne de production ; ce qui est inconnu ou invalide est ignoré. */
function parseRules(raw: Partial<Rules>): Rules {
  const line = (id: unknown, kind: string, or: string) => (LINES.get(String(id))?.kind === kind ? String(id) : or);
  const isDoor = (v: unknown): v is Door => v === 'wall' || v === 'floor' || v === '', door = (v: unknown): Door => (isDoor(v) ? v : '');
  return {
    goods: (Array.isArray(raw.goods) ? raw.goods : []).filter((g) => GOODS.has(g?.good) && pos(g.rate)).map((g) => ({ good: g.good, rate: g.rate, ...(isDoor(g.door) && { door: g.door }) })),
    avail: Object.fromEntries(Object.entries(raw.avail ?? {}).filter(([g, a]) => GOODS.has(g) && a).map(([g, a]) => [g, {
      ...(num(a.q) && a.q >= 0 && { q: a.q }), ...(pos(a.n) && { n: Math.ceil(a.n) }), ...(isDoor(a.door) && { door: a.door }), ...(typeof a.from === 'string' && a.from && { from: a.from }), ...(a.apart === true && { apart: true }),
    }])),
    choices: Object.fromEntries(Object.entries(raw.choices ?? {}).filter(([g, r]) => GOODS.has(g) && (r === 'ext' || RECIPES.has(r)))),
    belt: line(raw.belt, 'belt', 'belt3'), pipe: line(raw.pipe, 'pipe', 'pipe1'),
    priority: raw.priority === true, shrink: raw.shrink !== false,
    shards: raw.shards === 'auto' || raw.shards === 'max' ? raw.shards : '', ...(num(raw.shardMax) && raw.shardMax >= 0 && { shardMax: Math.floor(raw.shardMax) }),
    enter: door(raw.enter), leave: door(raw.leave),
  };
}

/** Bâtiments de stockage possibles, et nombre de conteneurs au plus pour un objet. */
export const STOCK_TYPES = { belt: ['container', 'container2'], pipe: ['buffer', 'buffer2'] }, MAX_STOCK = 20;
export const MAX_FLOORS = 20, MIN_HEIGHT = 8, STOREY = 20;
function parseFactory(raw: Partial<Factory>): Factory | undefined {
  if (!pos(raw.w) || !pos(raw.l)) return undefined;
  const at = (v: unknown) => (num(v) ? v : 0), floors = Math.min(MAX_FLOORS, Math.max(1, Math.floor(at(raw.floors))));
  const lines = (Array.isArray(raw.lines) ? raw.lines : []).filter((k) => k && typeof k.id === 'string').map((k, i): Production => {
    const z = k.zone;
    return {
      ...parseRules(k), id: k.id, name: String(k.name || `Ligne ${i + 1}`).slice(0, 40), floor: Math.min(floors - 1, Math.max(0, Math.floor(at(k.floor)))),
      ...(z && num(z.x) && num(z.z) && pos(z.w) && pos(z.l) && { zone: { x: z.x, z: z.z, w: z.w, l: z.l } }), ids: strings(k.ids),
    };
  });
  const seen = new Set<string>(), stocks = (Array.isArray(raw.stocks) ? raw.stocks : []).filter((s) => {
    const key = `${s?.way} ${s?.good}`, ok = s && typeof s.id === 'string' && (s.way === 'in' || s.way === 'out') && GOODS.has(s.good) && !seen.has(key);
    if (ok) seen.add(key);
    return ok;
  }).map((s): Stock => {
    const wet = GOODS.get(s.good)!.fluid, kind = wet ? 'pipe' : 'belt', types = STOCK_TYPES[kind];
    return { id: s.id, way: s.way, good: s.good, ...(pos(s.q) && { q: s.q }), ...(pos(s.n) && { n: Math.min(MAX_STOCK, Math.ceil(s.n)) }), line: LINES.get(s.line)?.kind === kind ? s.line : wet ? 'pipe1' : 'belt3',
      t: types.includes(s.t) ? s.t : types[0], side: ['n', 'e', 's', 'w'].includes(s.side) ? s.side : s.way === 'in' ? 'n' : 's', ...(s.auto === true && { auto: true }), ids: strings(s.ids) };
  });
  // Une ligne ou un stock supprimé ne fournit plus rien.
  for (const k of lines) for (const a of Object.values(k.avail)) if (a.from && !lines.some((o) => o.id === a.from) && !stocks.some((s) => s.way === 'in' && s.id === a.from)) delete a.from;
  return {
    w: raw.w, l: raw.l, x: at(raw.x), y: at(raw.y), z: at(raw.z), ...([1, 2, 3].includes(raw.r!) && { r: raw.r }), floors, height: Math.max(MIN_HEIGHT, at(raw.height) || STOREY), ...(pos(raw.ground) && { ground: Math.max(MIN_HEIGHT, raw.ground) }),
    collect: raw.collect === true, outside: raw.outside !== false, stocks,
    slab: raw.slab === '' || raw.slab === 'full' ? raw.slab : 'used', lines, slabs: strings(raw.slabs), links: strings(raw.links),
  };
}
/** Usine enregistrée avant les étages : ses réglages deviennent ceux de sa première ligne. */
function fromSite(plan: Plan, raw: Partial<Site & Factory> & { ids?: string[] }): Factory | undefined {
  const ids = strings(raw.ids).filter((i) => plan.items[i] || plan.lines[i]), slab = (i: string) => !!plan.items[i] && isSlab(plan.items[i]);
  const f = parseFactory({ w: raw.w, l: raw.l, x: raw.x, y: raw.y, z: raw.z, slab: !ids.length || ids.some(slab) ? 'used' : '', slabs: ids.filter(slab) });
  if (f && ids.length) f.lines = [{ ...parseRules(raw), id: uid(), name: 'Ligne 1', floor: 0, ids: ids.filter((i) => !slab(i)) }];
  return f;
}

/** Valide un plan importé ; lève une erreur lisible s'il est inutilisable. */
export function parsePlan(json: string): Plan {
  const raw = JSON.parse(json);
  if (!raw || typeof raw.items !== 'object' || typeof raw.lines !== 'object' || !raw.items || !raw.lines) throw new Error("Ce fichier n'est pas un plan d'usine.");
  const plan = emptyPlan(String(raw.name || 'Usine importée'));
  const pt = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(num);
  for (const [id, it] of Object.entries<Item>(raw.items))
    if (BUILDINGS.has(it?.t) && [it.x, it.y, it.z].every(num) && [0, 1, 2, 3].includes(it.r)
      && [it.w, it.l, it.h].every((v) => v === undefined || (num(v) && v > 0))) plan.items[id] = settings({ ...it, id });
  const endOk = (e: End) => !!e && (isBuildingEnd(e)
    ? !!plan.items[e.b] && (e.port === -1 || !!portsOf(plan.items[e.b])[e.port]) : pt(e.p));
  for (const [id, l] of Object.entries<Line>(raw.lines))
    if (LINES.has(l?.t) && endOk(l.a) && endOk(l.b) && Array.isArray(l.pts) && l.pts.every(pt)) plan.lines[id] = { ...l, id };
  const factory = raw.factory && typeof raw.factory === 'object' ? parseFactory(raw.factory) : raw.site && typeof raw.site === 'object' ? fromSite(plan, raw.site) : undefined;
  if (factory) plan.factory = factory;
  return plan;
}

/** Petite ligne de fonte : manifold de répartiteurs, 4 fonderies, groupeurs, conteneur. */
export function examplePlan(): Plan {
  const plan = emptyPlan('Exemple : ligne de fonte');
  const add = (id: string, t: string, x: number, z: number, r = 0) => (plan.items[id] = { id, t, x, y: 0, z, r } as Item);
  const link = (a: string, pa: number, b: string, pb: number) => {
    const id = uid();
    plan.lines[id] = { id, t: 'belt2', a: { b: a, port: pa }, b: { b, port: pb }, pts: [] };
  };
  const port = (id: string, dx: number, dz: number) =>
    portsOf(plan.items[id]).findIndex((_, i) => { const d = portWorld(plan.items[id], i).dir!; return d.x === dx && d.z === dz; });
  add('in', 'container', -10, 6, 3).src = { g: 'OreIron', q: 120 };
  add('out', 'container', 50, 34, 3);
  for (let i = 0; i < 4; i++) {
    const x = 4 + i * 8;
    add(`s${i}`, 'splitter', x, 6, 3); add(`f${i}`, 'smelter', x, 20).rec = 'IngotIron'; add(`m${i}`, 'merger', x, 34, 3);
    link(`s${i}`, port(`s${i}`, 0, 1), `f${i}`, 0);
    link(`f${i}`, 1, `m${i}`, port(`m${i}`, 0, -1));
    link(i ? `s${i - 1}` : 'in', port(i ? `s${i - 1}` : 'in', 1, 0), `s${i}`, port(`s${i}`, -1, 0));
    if (i) link(`m${i - 1}`, port(`m${i - 1}`, 1, 0), `m${i}`, port(`m${i}`, -1, 0));
  }
  link('m3', port('m3', 1, 0), 'out', port('out', -1, 0));
  for (const f of missingFoundations(plan, analyse(plan), 0, 'foundation1')) plan.items[f.id] = f;
  return plan;
}
