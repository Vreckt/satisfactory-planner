import { BUILDS, ITEM_PATHS, RECIPE_PATHS, type RawBuild } from './blueprint.data.ts';
import { FOUNDATION, LINES } from './catalog.ts';
import * as M from './model.ts';
import type { Box, End, Item, Line, Plan, V3 } from './model.ts';
import { GOODS, PASSAGES, PUMPS } from './recipes.ts';

/* Écrit une zone du plan dans le format des blueprints du jeu (.sbp et .sbpcfg), relevé sur des blueprints de la version 1.2.6. */

/** Concepteurs de plans du jeu : côté du cube, en fondations. */
export const DESIGNERS = { mk1: { name: 'Mk.1', n: 4 }, mk2: { name: 'Mk.2', n: 5 } } as const;
export type Designer = keyof typeof DESIGNERS;

/** Volume d'un concepteur dont le coin est en (x, y, z). */
export function frameBox(mk: Designer, x: number, y: number, z: number): Box {
  const s = DESIGNERS[mk].n * FOUNDATION;
  return { x0: x, x1: x + s, y0: y, y1: y + s, z0: z, z1: z + s };
}

export interface Zone {
  frame: Box; items: Item[]; lines: Line[];
  /** Éléments et lignes qui dépassent du cadre, donc laissés de côté. */
  cut: string[];
  /** Éléments du cadre qu'un blueprint ne peut pas contenir : nom et nombre. */
  refused: Map<string, number>;
  /** Machines à plus de 100 % : la cadence demande des éclats, à insérer dans le jeu. */
  fast: number;
  /** Passages dans un mur ou le sol, remplacés par un simple bout de ligne. */
  passages: number;
}

const EPS = 0.05;
const within = (f: Box, b: Box) => b.x0 > f.x0 - EPS && b.x1 < f.x1 + EPS && b.y0 > f.y0 - EPS && b.y1 < f.y1 + EPS && b.z0 > f.z0 - EPS && b.z1 < f.z1 + EPS;
const lifting = (it: Item) => it.t === 'lift' || it.t === 'riser';

/** Contenu exportable du cadre. Les fondations sont ignorées : le blueprint se pose sur celles du jeu. `shown` : éléments affichés, seuls pris. */
export function zoneOf(plan: Plan, paths: Record<string, V3[]>, frame: Box, shown: (id: string) => boolean = () => true): Zone {
  const z: Zone = { frame, items: [], lines: [], cut: [], refused: new Map(), fast: 0, passages: 0 };
  const refuse = (name: string) => z.refused.set(name, (z.refused.get(name) ?? 0) + 1);
  for (const it of Object.values(plan.items)) {
    const b = M.boxOf(it);
    if (M.isSlab(it) || !shown(it.id) || !M.overlap(frame, b)) continue;
    if (!within(frame, b)) z.cut.push(it.id);
    else if (PASSAGES.has(it.t)) { z.items.push(it); z.passages++; }
    else if (!lifting(it) && !BUILDS.has(it.t)) refuse(M.defOf(it).name);
    else { z.items.push(it); if ((it.clock ?? 1) > 1) z.fast++; }
  }
  const kept = new Set(z.items.map((i) => i.id));
  for (const l of Object.values(plan.lines)) {
    const path = paths[l.id], box = path && M.union(path.map((p) => ({ x0: p[0], x1: p[0], y0: p[1], y1: p[1], z0: p[2], z1: p[2] })));
    if (!box || !shown(l.id)) continue;
    const { kind, name } = LINES.get(l.t)!;
    if (kind === 'power') {
      const n = [l.a, l.b].filter((e) => M.isBuildingEnd(e) && kept.has(e.b) && BUILDS.get(plan.items[e.b].t)?.w).length;
      if (n === 2) z.lines.push(l); else if (n) z.cut.push(l.id);
    } else if (!within(frame, box)) {
      if (M.lineBoxes(path).some((b) => M.overlap(frame, b))) z.cut.push(l.id);
    } else if (kind === 'belt' || kind === 'pipe') z.lines.push(l);
    else refuse(name);
  }
  return z;
}

/* ---------- Écriture binaire ---------- */

class Writer {
  private buf = new Uint8Array(1 << 16);
  private view = new DataView(this.buf.buffer);
  private n = 0;
  private room(k: number) {
    if (this.n + k > this.buf.length) {
      const b = new Uint8Array(Math.max(this.buf.length * 2, this.n + k)); b.set(this.buf);
      this.buf = b; this.view = new DataView(b.buffer);
    }
    const at = this.n; this.n += k; return at;
  }
  u8(v: number) { const p = this.room(1); this.view.setUint8(p, v); return this; }
  i32(v: number) { const p = this.room(4); this.view.setInt32(p, v, true); return this; }
  i64(v: number) { const p = this.room(8); this.view.setBigInt64(p, BigInt(v), true); return this; }
  f32(...l: number[]) { for (const v of l) { const p = this.room(4); this.view.setFloat32(p, v, true); } return this; }
  f64(...l: number[]) { for (const v of l) { const p = this.room(8); this.view.setFloat64(p, v, true); } return this; }
  raw(b: Uint8Array) { const p = this.room(b.length); this.buf.set(b, p); return this; }
  hex(s: string) { for (let i = 0; i < s.length; i += 2) this.u8(parseInt(s.slice(i, i + 2), 16)); return this; }
  /** Chaîne d'Unreal : longueur avec le zéro final, négative en UTF-16. */
  str(s: string) {
    if (!s) return this.i32(0);
    if (/^[\x01-\x7f]*$/.test(s)) { this.i32(s.length + 1); for (const c of s) this.u8(c.charCodeAt(0)); return this.u8(0); }
    this.i32(-s.length - 1);
    for (let i = 0; i <= s.length; i++) { const c = s.charCodeAt(i) || 0; this.u8(c & 255).u8(c >> 8); }
    return this;
  }
  /** Bloc précédé de sa taille. */
  sized(w: Writer) { return this.i32(w.n).raw(w.bytes()); }
  bytes() { return this.buf.slice(0, this.n); }
  get length() { return this.n; }
}

/* ---------- Propriétés ---------- */

const LEVEL = 'Persistent_Level', ROOT = 'Persistent_Level:PersistentLevel.';
const GAME = '/Script/FactoryGame', CORE = '/Script/CoreUObject';
type Tag = [string, ...Tag[]];
type Prop = (w: Writer) => void;
const tag = (w: Writer, [name, ...rest]: Tag) => { w.str(name).i32(rest.length); for (const t of rest) tag(w, t); };
const struct = (name: string, from: string): Tag => ['StructProperty', [name, [from]]];

function prop(name: string, type: Tag, value: Prop, flags = 0, index = 0): Prop {
  return (w) => {
    const v = new Writer(); value(v);
    w.str(name); tag(w, type); w.i32(v.length).u8(flags | (index ? 1 : 0));
    if (index) w.i32(index);
    w.raw(v.bytes());
  };
}
const list = (l: Prop[]): Prop => (w) => { for (const p of l) p(w); w.str('None'); };
/** Référence : élément du blueprint, ou fichier du jeu (chemin commençant par « / »), ou rien. */
const ref = (path: string): Prop => (w) => { if (!path || path[0] === '/') w.str('').str(path); else w.str(LEVEL).str(ROOT + path); };
const object = (name: string, path: string) => prop(name, ['ObjectProperty'], ref(path));
const int = (name: string, v: number) => prop(name, ['IntProperty'], (w) => w.i32(v));
const float = (name: string, v: number) => prop(name, ['FloatProperty'], (w) => w.f32(v));
const vector = (name: string, v: V3, index = 0) => prop(name, struct('Vector', CORE), (w) => w.f64(...v), 8, index);
const array = (name: string, type: Tag, l: Prop[]) => prop(name, ['ArrayProperty', type], (w) => { w.i32(l.length); for (const p of l) p(w); });
const objects = (name: string, l: string[]) => array(name, ['ObjectProperty'], l.map(ref));

/* ---------- Éléments du jeu ---------- */

type Quat = [number, number, number, number];
interface Actor { cls: string; name: string; at: V3; turn: Quat; props: Prop[]; kids: Part[]; tail: Writer }
interface Part { cls: string; name: string; own: boolean; props: Prop[] }

/** Rotation de `q` quarts de tour autour de la verticale. */
const yaw = (q: number): Quat => { const a = ((((q % 4) + 4) % 4) * Math.PI) / 4; return [0, 0, Math.sin(a), Math.cos(a)]; };
/** Quarts de tour qui amènent l'axe X du jeu sur une direction du plan. */
const quarters = (dx: number, dz: number) => Math.round(Math.atan2(dz, dx) / (Math.PI / 2));
const leaf = (path: string) => path.split('.').pop()!;
const SWATCH = '/Game/FactoryGame/Buildable/-Shared/Customization/Swatches/SwatchDesc_Slot0.SwatchDesc_Slot0_C';
const RULES = '/Game/FactoryGame/Resource/FilteringRules/';
const DIRECTIONS = new Map([['merger', ['INPUT', 'OUTPUT', 'INPUT', 'INPUT']],
  ...['splitter', 'splitter-smart', 'splitter-prog'].map((t): [string, string[]] => [t, ['OUTPUT', 'INPUT', 'OUTPUT', 'OUTPUT']])]);
/** Emplacements des conteneurs. */
const SLOTS = new Map([['container', 24], ['container2', 48]]);
/** Un fluide est compté en litres : 50 m³ par emplacement. */
const TANK = 50000;

/** Inventaire vide ; `goods` : ce que chaque emplacement accepte. */
function inventory(sizes: number[], goods: string[]): Prop[] {
  return [
    array('mInventoryStacks', struct('InventoryStack', GAME), sizes.map(() => list([
      prop('Item', struct('InventoryItem', GAME), (w) => w.i32(0).i32(0).i32(0), 8), int('NumItems', 0)]))),
    array('mArbitrarySlotSizes', ['IntProperty'], sizes.map((s): Prop => (w) => w.i32(s))),
    objects('mAllowedItemDescriptors', goods),
  ];
}

/* ---------- Tracés ---------- */

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const plus = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const size = (a: V3) => Math.hypot(...a);
const unit = (a: V3) => mul(a, 1 / (size(a) || 1));

export interface Knot { p: V3; arrive: V3; leave: V3 }
/** Courbe du jeu (Hermite) suivant une polyligne aux virages arrondis. `full` : un virage peut prendre tout le bout de la ligne. */
export function curve(raw: V3[], radius: number, full = false): Knot[] {
  const pts = raw.filter((p, i) => !i || M.distance(p, raw[i - 1]) > 1e-3);
  if (pts.length < 2) return [];
  const out: Knot[] = [{ p: pts[0], arrive: unit(sub(pts[1], pts[0])), leave: [0, 0, 0] }];
  const to = (p: V3) => {
    const last = out[out.length - 1], d = sub(p, last.p);
    if (size(d) < 1e-3) return last;
    last.leave = d; const k: Knot = { p, arrive: d, leave: d }; out.push(k); return k;
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, k, b] = [pts[i - 1], pts[i], pts[i + 1]], u = unit(sub(k, a)), v = unit(sub(b, k));
    const angle = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2])));
    if (angle < 0.01) continue;
    const du = M.distance(a, k), dv = M.distance(k, b);
    const r = Math.min(radius, full && i === 1 ? du : du / 2, full && i === pts.length - 2 ? dv : dv / 2);
    const s = to(plus(k, mul(u, -r))), pull = (4 * Math.tan(angle / 4) * r) / Math.tan(Math.min(angle, 3.1) / 2);
    s.leave = mul(u, pull);
    out.push({ p: plus(k, mul(v, r)), arrive: mul(v, pull), leave: mul(v, pull) });
  }
  const last = pts[pts.length - 1], end = to(last);
  end.leave = unit(end.arrive);
  return out;
}

/** Longueur maximale d'un convoyeur ou d'un tuyau posé d'un seul tenant (56 m dans le jeu). */
const MAX_LENGTH = 50;
/** Coupe un tracé trop long, au milieu de ses parties droites. */
export function pieces(path: V3[], radius: number): V3[][] {
  const out: V3[][] = []; let now: V3[] = [path[0]], done = 0;
  for (let i = 1; i < path.length; i++) {
    let a = path[i - 1]; const b = path[i];
    for (;;) {
      const len = M.distance(a, b);
      if (done + len <= MAX_LENGTH) { done += len; break; }
      const at = Math.max(Math.min(MAX_LENGTH - done, len - radius), Math.min(radius, len / 2)), c = plus(a, mul(sub(b, a), at / len));
      if (len - at < 0.5) { done += len; break; }
      now.push(c); out.push(now); now = [c]; done = 0; a = c;
    }
    now.push(b);
  }
  out.push(now);
  return out;
}

/* ---------- Conversion ---------- */

/** Fin de l'en-tête : versions du moteur et du jeu, reprises d'un blueprint enregistré par le jeu. */
const BUILD = 588266, SAVE = 60;
const VERSIONS = '000000000a020000f903000003000000050006000100eaf908801d0000002b2b466163746f727947616d652b72656c2d6d61696e2d312e322e3600080000002f3e0421d61fe613519d3b5130a236363c000000c11de6f4ce9a027c61d5d7853d6a2fe41c00000081d57d69ab414fe6ec514aaa28b6b7be79000000525dda5948493212785978b88be9b87009000000425e9bd8464dbd24a8ac1284791764df3800000086181d60844f64acded316aad6c7ea0dcf0000003f74fccf8044b043df14919373201d1725000000686308e7584c236b701b3984915e261611000000';

export interface Blueprint { head: Uint8Array; body: Uint8Array; config: Uint8Array; actors: number }

export function makeBlueprint(plan: Plan, paths: Record<string, V3[]>, zone: Zone, mk: Designer, description = ''): Blueprint {
  const { frame } = zone, middle = { x: (frame.x0 + frame.x1) / 2, z: (frame.z0 + frame.z1) / 2 };
  /** Mètres du plan vers centimètres du jeu, depuis le centre du concepteur. */
  const place = (p: V3): V3 => [(p[0] - middle.x) * 100, (p[2] - middle.z) * 100, (p[1] - frame.y0) * 100];
  const along = (v: V3): V3 => [v[0] * 100, v[2] * 100, v[1] * 100];

  const actors: Actor[] = [], cost = new Map<string, number>(), recipes = new Set<string>();
  const parts = new Map<string, Part>();
  let serial = 2147480000;
  const spend = (b: RawBuild, n = 1) => { recipes.add(b.b); for (const [i, q] of b.k) cost.set(i, (cost.get(i) ?? 0) + q * n); };
  function spawn(b: RawBuild, at: V3, turn: Quat): Actor {
    const a: Actor = { cls: b.c, name: `${leaf(b.c)}_${serial--}`, at, turn, props: [], kids: [], tail: new Writer().i32(0) };
    actors.push(a); return a;
  }
  /** `own` : composant créé par le code du jeu, et non par le plan du bâtiment. */
  function part(a: Actor, cls: string, name: string, own: boolean, props: Prop[] = []) {
    const k: Part = { cls: `${GAME}.${cls}`, name: `${a.name}.${name}`, own, props };
    a.kids.push(k); parts.set(k.name, k); return k;
  }
  function finish(a: Actor, b: RawBuild, paint = true) {
    a.props.push(prop('BuiltBy', struct('PlayerInfoHandle', GAME), (w) => w.u8(6).i32(0), 8));
    if (paint) a.props.push(prop('mCustomizationData', struct('FactoryCustomizationData', GAME), list([object('SwatchDesc', SWATCH)])));
    a.props.push(object('mBuiltWithRecipe', b.b));
  }
  function join(a: string | undefined, b: string | undefined) {
    if (!a || !b) return;
    parts.get(a)!.props.push(object('mConnectedComponent', b)); parts.get(b)!.props.push(object('mConnectedComponent', a));
  }

  /** Composant du jeu pour chaque connecteur du plan (`élément:index`), et point exact où la ligne doit y arriver. */
  const sockets = new Map<string, { name: string; at: V3 }>();
  const kept = new Map(zone.items.map((i) => [i.id, i]));
  const plugs = new Map<string, { name: string; at: V3; free: number; wires: string[] }[]>();

  /** Convoyeur ou tuyau d'un seul tenant : noms de ses deux bouts. */
  function strip(b: RawBuild, wet: boolean, knots: Knot[]): [string, string] {
    const start = knots[0].p, a = spawn(b, place(start), yaw(0)), T = struct('SplinePointData', '/Script/Engine');
    a.props.push(array('mSplineData', T, knots.map((k) => list([
      vector('Location', along(sub(k.p, start))), vector('ArriveTangent', along(k.arrive)), vector('LeaveTangent', along(k.leave))]))));
    if (wet) a.props.push(objects('mSnappedPassthroughs', ['', '']));
    else a.tail.i32(0);
    finish(a, b);
    let len = 0;
    for (let i = 1; i < knots.length; i++) len += M.distance(knots[i - 1].p, knots[i].p);
    spend(b, Math.max(1, Math.round(len / 2)));
    const [cls, name] = wet ? ['FGPipeConnectionComponent', 'PipelineConnection'] : ['FGFactoryConnectionComponent', 'ConveyorAny'];
    return [0, 1].map((i) => part(a, cls, name + i, true).name) as [string, string];
  }
  function chain(b: RawBuild, wet: boolean, runs: Knot[][]): [string, string] | null {
    const ends = runs.filter((k) => k.length > 1).map((k) => strip(b, wet, k));
    ends.forEach((e, i) => { if (i) join(ends[i - 1][1], e[0]); });
    return ends.length ? [ends[0][0], ends[ends.length - 1][1]] : null;
  }

  /** Meilleur modèle parmi les lignes raccordées. */
  const grade = (it: Item, kind: 'belt' | 'pipe') => Math.max(1, ...zone.lines.filter((l) => LINES.get(l.t)!.kind === kind && [l.a, l.b].some((e) => M.isBuildingEnd(e) && e.b === it.id)).map((l) => Number(l.t.slice(-1))));

  function lift(it: Item) {
    const b = BUILDS.get(`lift${grade(it, 'belt')}`)!, [i, o] = [M.portWorld(it, 0), M.portWorld(it, 1)];
    const from: V3 = [it.x, i.p[1], it.z], to: V3 = [it.x, o.p[1], it.z], q = quarters(i.dir!.x, i.dir!.z), high = (to[1] - from[1]) * 100;
    const a = spawn(b, place(from), yaw(q));
    const top: Prop[] = [vector('Translation', [0, 0, high])], turn = quarters(o.dir!.x, o.dir!.z) - q;
    if (turn % 4) top.unshift(prop('Rotation', struct('Quat', CORE), (w) => w.f64(...yaw(turn)), 8));
    a.props.push(prop('mTopTransform', struct('Transform', CORE), list(top)), objects('mSnappedPassthroughs', ['', '']));
    a.tail.i32(0);
    finish(a, b); spend(b, Math.floor(Math.abs(high) / 200) + 1);
    // Le jeu place les deux bouts dans l'axe de l'ascenseur.
    [from, to].forEach((at, n) => sockets.set(`${it.id}:${n}`, { name: part(a, 'FGFactoryConnectionComponent', `ConveyorAny${n}`, true).name, at }));
  }

  function pump(t: string, at: V3): [string, string] {
    const b = BUILDS.get(t)!, a = spawn(b, place(at), [0, -Math.SQRT1_2, 0, Math.SQRT1_2]);
    machineParts(a, b, t);
    finish(a, b); spend(b);
    return [`${a.name}.Connection0`, `${a.name}.Connection1`];
  }
  /** Tuyau vertical : dans le jeu, un simple tuyau coudé, coupé en deux par sa pompe. */
  function riser(it: Item) {
    const b = BUILDS.get(`pipe${grade(it, 'pipe')}`)!, i = M.portWorld(it, 0).p, o = M.portWorld(it, 1).p;
    const low: V3 = [it.x, i[1], it.z], high: V3 = [it.x, o[1], it.z];
    let ends: [string, string] | null;
    if (it.pump) {
      const y = Math.max(low[1] + 1.5, Math.min(high[1] - 1.5, it.y + it.pump.at)), at: V3 = [it.x, y, it.z];
      const under = chain(b, true, [curve([i, low, at], 1, true)])!, over = chain(b, true, [curve([at, high, o], 1, true)])!, [a, z] = pump(it.pump.t, at);
      join(under[1], a); join(z, over[0]);
      ends = [under[0], over[1]];
    } else ends = chain(b, true, [curve([i, low, high, o], 1, true)]);
    if (ends) ends.forEach((name, n) => sockets.set(`${it.id}:${n}`, { name, at: n ? o : i }));
  }

  /** Composants internes et réglages d'un bâtiment. */
  function machineParts(a: Actor, b: RawBuild, t: string, it?: Item) {
    const has = new Set(b.i), own = (n: string) => `${a.name}.${n}`, recipe = it?.rec ? RECIPE_PATHS[it.rec] : undefined;
    const ports = b.p!.map(([name]) => name), makes = M.defOf({ t } as Item).cat === 'Production';
    if (it?.t.startsWith('splitter-')) a.props.push(array('mSortRules', struct('SplitterSortRule', GAME), (it.over ? [1, 2, 3] : [1]).map((n) => {
      const rule = n === it.over ? 'Desc_Overflow' : 'Desc_Wildcard';
      return list([object('ItemClass', `${RULES}${rule}.${rule}_C`), int('OutputIndex', n - 1)]);
    })));
    const ways = DIRECTIONS.get(t), slots = SLOTS.get(t);
    if (ways) {
      a.props.push(int(t === 'merger' ? 'mCurrentInputIndex' : 'mCurrentOutputIndex', 0), object('mBufferInventory', own('StorageInventory')),
        array('mSavedDirections', ['EnumProperty', ['EFactoryConnectionDirection', [GAME]], ['ByteProperty']], ways.map((d): Prop => (w) => w.str(`EFactoryConnectionDirection::FCD_${d}`))));
      part(a, 'FGInventoryComponent', 'StorageInventory', true, inventory(Array(9).fill(0), Array(9).fill('')));
    }
    if (makes) {
      const wet = (g: string) => (GOODS.get(g)?.fluid ? TANK : 0), item = (g: string) => ITEM_PATHS[g] ?? '', [, ins, outs] = recipe ?? ['', null, null];
      const count = (f: 'in' | 'out') => M.defOf({ t } as Item).ports.filter((p) => p.f === f).length;
      a.props.push(object('mInputInventory', own('InputInventory')), object('mOutputInventory', own('OutputInventory')));
      // Le jeu garde des emplacements bloqués : autant d'entrées que de connecteurs, et une sortie de plus.
      const none = `${GAME}.FGItemDescriptor`, pad = (l: string[], n: number, v: string) => [...l, ...Array(Math.max(0, n - l.length)).fill(v)];
      const inside = ins ? pad(ins.map(item), count('in'), none) : Array(count('in')).fill(''), out = [...(outs ? pad(outs.map(item), count('out'), none) : Array(count('out')).fill('')), none];
      part(a, 'FGInventoryComponent', 'InputInventory', true, inventory(inside.map((_, i) => (ins?.[i] ? wet(ins[i]) : 0)), inside));
      part(a, 'FGInventoryComponent', 'OutputInventory', true, inventory(out.map((_, i) => (outs?.[i] ? wet(outs[i]) : 0)), out));
      if (recipe) a.props.push(object('mCurrentRecipe', recipe[0]));
    }
    if (slots) {
      a.props.push(object('mStorageInventory', own('StorageInventory')));
      part(a, 'FGInventoryComponent', 'StorageInventory', true, inventory(Array(slots).fill(0), Array(slots).fill('')));
    }
    if (has.has('PowerInfo')) {
      a.props.push(object('mPowerInfo', own('powerInfo')), float('mTimeSinceStartStopProducing', 3.3999999521443642e38));
      part(a, 'FGPowerInfoComponent', 'powerInfo', true);
      // Sans éclats, le jeu plafonne la cadence à 100 %.
      if (it?.clock !== undefined && it.clock < 1) a.props.push(float('mPendingPotential', it.clock));
      a.props.push(object('mInventoryPotential', has.has('InventoryPotential') ? own('InventoryPotential') : ''));
      if (has.has('InventoryPotential')) part(a, 'FGInventoryComponent', 'InventoryPotential', true, [array('mArbitrarySlotSizes', ['IntProperty'], [1, 1, 1].map((s): Prop => (w) => w.i32(s)))]);
      if (it?.clock !== undefined && it.clock < 1) a.props.push(float('mCurrentPotential', it.clock));
    }
    if (has.has('FGFactoryLegs')) part(a, 'FGFactoryLegsComponent', 'FGFactoryLegs', false);
    const attach = M.defOf({ t } as Item).shape === 'attach', tank = M.defOf({ t } as Item).shape === 'tank';
    ports.forEach((name, i) => part(a, M.defOf({ t } as Item).ports[i].m === 'belt' ? 'FGFactoryConnectionComponent' : attach || tank ? 'FGPipeConnectionComponent' : 'FGPipeConnectionFactory', name, false));
    for (const [name] of b.w ?? []) part(a, 'FGPowerConnectionComponent', name, false);
  }

  function building(it: Item) {
    const b = BUILDS.get(it.t)!, [sx, sy, sz] = b.at!, turn = b.r! + it.r;
    // Un pilier plus haut que 4 m est un empilement.
    const stack = it.t === 'pillar' ? Math.max(1, Math.round(M.dims(it).h / 4)) : 1;
    for (let n = 0; n < stack; n++) {
      const [ox, oz] = M.rot(sx, sz, it.r), at: V3 = [it.x + ox, it.y + sy + 4 * n, it.z + oz], a = spawn(b, place(at), yaw(turn));
      const world = (x: number, y: number, z: number): V3 => { const [dx, dz] = M.rot(x / 100, y / 100, turn); return [at[0] + dx, at[1] + z / 100, at[2] + dz]; };
      machineParts(a, b, it.t, it);
      finish(a, b, M.defOf(it).shape !== 'ramp'); spend(b);
      // Une pompe est enfilée sur son tuyau : les deux morceaux se rejoignent en son centre.
      const through = PUMPS.has(it.t);
      b.p!.forEach(([name, x, y, z], i) => sockets.set(`${it.id}:${i}`, { name: `${a.name}.${name}`, at: through ? at : world(x, y, z) }));
      if (b.w) plugs.set(it.id, b.w.map(([name, x, y, z, free]) => ({ name: `${a.name}.${name}`, at: world(x, y, z), free, wires: [] })));
    }
  }
  for (const it of zone.items) if (it.t === 'lift') lift(it); else if (it.t === 'riser') riser(it); else if (!PASSAGES.has(it.t)) building(it);

  /** Lignes qui se rejoignent dans un passage : elles sont raccordées l'une à l'autre. */
  const meet = new Map<string, string[]>();
  const flowOf = (e: End) => (M.isBuildingEnd(e) && plan.items[e.b] ? M.portsOf(plan.items[e.b])[e.port]?.f : undefined);
  for (const line of zone.lines) {
    const { kind } = LINES.get(line.t)!, b = BUILDS.get(line.t)!;
    if (kind === 'power') { wire(line, b); continue; }
    let ends = [line.a, line.b], path = paths[line.id];
    // Un convoyeur du jeu va toujours de son premier bout vers le second.
    if (flowOf(line.a) === 'in' || flowOf(line.b) === 'out') { ends = [line.b, line.a]; path = [...path].reverse(); }
    const at = ends.map((e) => (M.isBuildingEnd(e) && kept.has(e.b) ? sockets.get(`${e.b}:${e.port}`) : undefined));
    const pass = ends.map((e) => (M.isBuildingEnd(e) && kept.has(e.b) && PASSAGES.has(kept.get(e.b)!.t) ? kept.get(e.b)! : undefined));
    // Amène chaque bout exactement sur le connecteur du jeu, ou au milieu du passage.
    const tips = [path[0], path[path.length - 1]].map((p, i): V3 => at[i]?.at ?? (pass[i] ? [pass[i]!.x, p[1], pass[i]!.z] : p));
    const full = [tips[0], ...straight(path, tips[0], tips[1]), tips[1]];
    const radius = kind === 'belt' ? 2 : 1.5, got = chain(b, kind === 'pipe', pieces(full, radius).map((p) => curve(p, radius)));
    if (!got) { join(at[0]?.name, at[1]?.name); continue; }
    got.forEach((name, i) => {
      join(at[i]?.name, name);
      if (pass[i]) meet.set(pass[i]!.id, [...(meet.get(pass[i]!.id) ?? []), name]);
    });
  }
  for (const l of meet.values()) if (l.length === 2) join(l[0], l[1]);

  function wire(line: Line, b: RawBuild) {
    const ids = [line.a, line.b].map((e) => (e as { b: string }).b), far = ids.every((i) => kept.get(i)!.t === 'ptower');
    const ends = ids.map((i) => { const l = plugs.get(i)!; return (far ? l[1] : undefined) ?? l[0]; });
    if (ends[0] === ends[1] || ends.some((e) => e.wires.length >= e.free)) return;
    const [p, q] = ends.map((e) => place(e.at)), a = spawn(b, q, yaw(0)), len = M.distance(p, q);
    a.props.push(array('mWireInstances', struct('WireInstance', GAME), [list([
      vector('Locations', p), vector('Locations', q, 1), vector('CachedRelativeLocations', sub(p, q)), vector('CachedRelativeLocations', [0, 0, 0], 1)])]), float('mCachedLength', len));
    finish(a, b); spend(b, Math.max(1, Math.ceil(len / 2500)));
    for (const e of ends) { ref(e.name)(a.tail); e.wires.push(a.name); }
  }
  for (const l of plugs.values()) for (const e of l) if (e.wires.length) parts.get(e.name)!.props.push(objects('mWires', e.wires));

  /* Corps : en-têtes de tous les objets, puis leurs données, dans le même ordre. */
  const heads = new Writer(), data = new Writer(), kids = actors.flatMap((a) => a.kids.map((k) => ({ a, k })));
  heads.i32(actors.length + kids.length); data.i32(actors.length + kids.length);
  for (const a of actors) {
    heads.i32(1).str(a.cls).str(LEVEL).str(ROOT + a.name).i32(8).i32(1).f32(...a.turn, ...a.at, 1, 1, 1).i32(0);
    const w = new Writer(); ref('BuildableSubsystem')(w);
    w.i32(a.kids.length); for (const k of a.kids) ref(k.name)(w);
    w.u8(0); list(a.props)(w); w.raw(a.tail.bytes()); data.sized(w);
  }
  for (const { a, k } of kids) {
    heads.i32(0).str(k.cls).str(LEVEL).str(ROOT + k.name).i32(k.own ? 0x40008 : 0x200000).str(ROOT + a.name);
    const w = new Writer().u8(0); list(k.props)(w); data.sized(w.i32(0).i32(0));
  }
  const inner = new Writer().sized(heads).sized(data), n = DESIGNERS[mk].n;
  const head = new Writer().i32(2).i32(SAVE).i32(BUILD).i32(n).i32(n).i32(n).i32(cost.size);
  for (const [i, q] of cost) head.str('').str(i).i32(q);
  head.i32(recipes.size); for (const r of recipes) head.str('').str(r);
  head.hex(VERSIONS);
  const config = new Writer().i32(6).str(description).i32(59).f32(0.107, 0.434, 0.558, 1).str('/Game/FactoryGame/-Shared/Blueprint/IconLibrary').str('IconLibrary').u8(6).i32(0);
  return { head: head.bytes(), body: new Writer().sized(inner).bytes(), config: config.bytes(), actors: actors.length };
}

/** Points intérieurs d'un tracé dont les bouts ont été déplacés : ceux qui feraient revenir la ligne en arrière sont retirés. */
function straight(path: V3[], a: V3, b: V3): V3[] {
  const inner = path.slice(1, -1);
  if (!inner.length) return [];
  // Un bout décalé de côté reste relié d'équerre : le premier et le dernier virage suivent le connecteur.
  const follow = (tip: V3, was: V3, k: V3): V3 => (Math.abs(was[0] - k[0]) < 1e-3 ? [tip[0], k[1], k[2]] : Math.abs(was[2] - k[2]) < 1e-3 ? [k[0], k[1], tip[2]] : k);
  inner[0] = follow(a, path[0], inner[0]);
  inner[inner.length - 1] = follow(b, path[path.length - 1], inner[inner.length - 1]);
  return inner;
}

/** Fichier .sbp : en-tête en clair, puis corps compressé par blocs de 128 Kio. */
export async function packBlueprint(b: Blueprint): Promise<Uint8Array> {
  const out = new Writer().raw(b.head), STEP = 131072;
  for (let i = 0; i < b.body.length; i += STEP) {
    const part = b.body.slice(i, i + STEP);
    const z = new Uint8Array(await new Response(new Blob([part]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    out.hex('c1832a9e22222222').i64(STEP).u8(3).i64(z.length).i64(part.length).i64(z.length).i64(part.length).raw(z);
  }
  return out.bytes();
}

/** Nom de fichier accepté par Windows et par le jeu ; vide s'il ne reste rien. */
export const fileName = (s: string) => {
  const n = s.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? `${n} usine` : n;
};
