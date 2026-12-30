import { BUILDINGS, LINES } from './catalog.ts';
import { isBuildingEnd, portsOf, type End, type Item, type Plan, type Problem } from './model.ts';
import { GOODS, goodName, PASSAGES, recipeOf, recipesFor, SINKS, speedOf, STATIONS, STORES } from './recipes.ts';

/*
 * Régime permanent. Deux grandeurs se propagent jusqu'à stabilisation :
 *  - `acc` : ce que l'aval peut accepter (remonte les lignes) ;
 *  - `flow` : ce qui circule réellement (descend les lignes).
 * Une machine demande toujours sa consommation nominale ; elle produit au prorata de son ingrédient le moins fourni.
 */

export type Goods = Map<string, number>;
export interface LineFlow { goods: Goods; total: number; cap: number; /** Débit qu'aurait la ligne sans limite de capacité. */ ideal: number }
export interface Machine { eff: number; lacks: { g: string; got: number; need: number }[] }
export interface Balance { made: number; used: number; ext: number }
export interface FlowResult {
  lines: Record<string, LineFlow>;
  machines: Record<string, Machine>;
  balance: Map<string, Balance>;
  problems: Problem[];
  saturated: Set<string>;
}

type Role = 'machine' | 'store' | 'station' | 'sink' | 'relay' | 'none';
interface Edge { id: string; /** Connecteur de départ. */ port: number; cap: number; m: 'belt' | 'pipe'; to: Node | null; flow: Goods; acc: Goods; accTotal: number }
interface Node { it: Item; role: Role; ins: Edge[]; outs: Edge[]; need: Goods; make: Goods; eff: number }

const EPS = 1e-6;
const sum = (m: Goods) => { let s = 0; for (const v of m.values()) s += v; return s; };
const fluidGood = (m: 'belt' | 'pipe') => m === 'pipe';

function roleOf(it: Item): Role {
  if (recipesFor(it.t).length) return 'machine';
  if (STORES.has(it.t)) return 'store';
  if (STATIONS.has(it.t)) return 'station';
  if (SINKS.has(it.t)) return 'sink';
  return portsOf(it).length ? 'relay' : 'none';
}

function build(plan: Plan, capped: boolean) {
  const nodes = new Map<string, Node>(), edges: Edge[] = [], goods = new Set<string>();
  for (const it of Object.values(plan.items)) {
    const role = roleOf(it);
    if (role === 'none') continue;
    const k = speedOf(it), r = role === 'machine' ? recipeOf(it) : null;
    const scale = (l: [string, number][]): Goods => new Map(l.map(([g, q]) => [g, q * k]));
    const make = r ? scale(r.out) : (role === 'store' || role === 'station') && it.src ? new Map([[it.src.g, it.src.q]]) : new Map<string, number>();
    for (const g of make.keys()) goods.add(g);
    nodes.set(it.id, { it, role, ins: [], outs: [], need: r ? scale(r.in) : new Map(), make, eff: 0 });
  }
  const at = (e: End) => (isBuildingEnd(e) ? nodes.get(e.b) ?? null : null);
  for (const l of Object.values(plan.lines)) {
    const d = LINES.get(l.t)!;
    if (d.kind !== 'belt' && d.kind !== 'pipe') continue;
    const to = at(l.b);
    const e: Edge = { id: l.id, port: isBuildingEnd(l.a) ? l.a.port : -1, cap: capped ? d.rate! : Infinity, m: d.kind, to, flow: new Map(), acc: new Map(), accTotal: 0 };
    edges.push(e); to?.ins.push(e); at(l.a)?.outs.push(e);
  }
  // Un passage raccordé des deux côtés ne stocke rien : il transmet, comme un répartiteur.
  for (const n of nodes.values()) if (PASSAGES.has(n.it.t) && !n.it.src && n.ins.length && n.outs.length) n.role = 'relay';
  // Ordre topologique (à l'exception des boucles, que les itérations absorbent).
  const order: Node[] = [], seen = new Set<Node>();
  for (const root of nodes.values()) {
    const stack: [Node, number][] = seen.has(root) ? [] : [[root, 0]];
    seen.add(root);
    while (stack.length) {
      const top = stack[stack.length - 1], e = top[0].outs[top[1]++];
      if (!e) { order.push(top[0]); stack.pop(); } else if (e.to && !seen.has(e.to)) { seen.add(e.to); stack.push([e.to, 0]); }
    }
  }
  return { nodes, edges, goods, order: order.reverse() };
}

/** Répartit `supply` à parts égales entre les sorties ; ce qu'une sortie refuse va aux autres. `over` : connecteur de trop-plein, servi en dernier. */
function distribute(supply: Goods, outs: Edge[], over?: number) {
  const left = new Map(supply), room = outs.map((e) => Math.min(e.cap, e.accTotal));
  const flow = outs.map((): Goods => new Map());
  let spare = over !== undefined && outs.some((e) => e.port === over);
  for (let round = 0; round < 32; round++) {
    let moved = 0;
    const asks = outs.map((): Goods => new Map());
    for (const [g, q] of left) {
      if (q < EPS) continue;
      const open = outs.map((_, i) => i).filter((i) => !(spare && outs[i].port === over) && room[i] > EPS && (outs[i].acc.get(g) ?? 0) - (flow[i].get(g) ?? 0) > EPS);
      for (const i of open) asks[i].set(g, Math.min(q / open.length, (outs[i].acc.get(g) ?? 0) - (flow[i].get(g) ?? 0)));
    }
    asks.forEach((ask, i) => {
      const total = sum(ask), k = total > room[i] ? room[i] / total : 1;
      for (const [g, q] of ask) {
        const v = q * k;
        flow[i].set(g, (flow[i].get(g) ?? 0) + v); left.set(g, left.get(g)! - v); room[i] -= v; moved += v;
      }
    });
    if (moved < EPS) { if (!spare) break; spare = false; }
  }
  return flow;
}

/** Part équitable d'une entrée : les entrées peu chargées laissent leur reste aux autres. */
function fairShare(total: number, others: number[]): number {
  let left = total, n = others.length + 1;
  for (const f of [...others].sort((a, b) => a - b)) {
    if (f >= left / n) break;
    left -= f; n--;
  }
  return Math.max(0, left / n);
}

function solve(plan: Plan, capped: boolean) {
  const net = build(plan, capped);
  const back = [...net.order].reverse();
  for (let iter = 0; iter < 80; iter++) {
    let delta = 0;
    for (const n of back) n.ins.forEach((e, idx) => {
      const others = n.ins.filter((o) => o !== e && o.m === e.m);
      let limit: (g: string) => number, total = Infinity;
      if (n.role === 'machine') {
        // Plusieurs lignes peuvent fournir le même ingrédient : les premières sont prioritaires.
        limit = (g) => Math.max(0, (n.need.get(g) ?? 0) - n.ins.slice(0, idx).reduce((s, o) => s + (o.flow.get(g) ?? 0), 0));
      } else if (n.role === 'relay') {
        const outs = n.outs.filter((o) => o.m === e.m);
        total = fairShare(outs.reduce((s, o) => s + Math.min(o.cap, o.accTotal), 0), others.map((o) => sum(o.flow)));
        limit = (g) => fairShare(outs.reduce((s, o) => s + Math.min(o.cap, o.acc.get(g) ?? 0), 0), others.map((o) => o.flow.get(g) ?? 0));
      } else limit = () => Infinity;
      for (const g of net.goods) {
        const v = limit(g), old = e.acc.get(g) ?? 0;
        if (v !== old) { delta = Math.max(delta, Math.abs(v - old)); e.acc.set(g, v); }
      }
      if (total !== e.accTotal) { delta = Math.max(delta, Math.abs(total - e.accTotal)); e.accTotal = total; }
    });
    for (const n of net.order) {
      const supply: Goods = new Map();
      if (n.role === 'machine') {
        n.eff = n.make.size || n.need.size ? 1 : 0;
        for (const [g, q] of n.need) n.eff = Math.min(n.eff, n.ins.reduce((s, e) => s + (e.flow.get(g) ?? 0), 0) / q);
        for (const [g, q] of n.make) supply.set(g, q * n.eff);
      } else {
        for (const [g, q] of n.make) supply.set(g, q);
        if (n.role === 'relay' || n.role === 'store') for (const e of n.ins) for (const [g, q] of e.flow) supply.set(g, (supply.get(g) ?? 0) + q);
      }
      for (const m of ['belt', 'pipe'] as const) {
        const outs = n.outs.filter((o) => o.m === m);
        if (!outs.length) continue;
        distribute(new Map([...supply].filter(([g]) => isFluid(g) === fluidGood(m))), outs, n.it.over).forEach((f, i) => {
          for (const g of new Set([...f.keys(), ...outs[i].flow.keys()])) delta = Math.max(delta, Math.abs((f.get(g) ?? 0) - (outs[i].flow.get(g) ?? 0)));
          outs[i].flow = f;
        });
      }
    }
    if (delta < 1e-5) break;
  }
  return net;
}

/** Objets susceptibles d'atteindre chaque ligne, sans tenir compte de la demande : révèle les mélanges bloquants. */
function reach(net: ReturnType<typeof build>) {
  const sets = new Map(net.edges.map((e) => [e, new Set<string>()]));
  for (let changed = true; changed;) {
    changed = false;
    for (const n of net.order) {
      const all = new Set(n.eff > EPS || n.role !== 'machine' ? n.make.keys() : []);
      if (n.role === 'relay' || n.role === 'store') for (const e of n.ins) for (const g of sets.get(e)!) all.add(g);
      const filtered = n.it.t === 'splitter-smart' || n.it.t === 'splitter-prog';
      for (const e of n.outs) for (const g of all) {
        const s = sets.get(e)!;
        if (!s.has(g) && isFluid(g) === fluidGood(e.m) && (!filtered || (e.acc.get(g) ?? 0) > EPS)) { s.add(g); changed = true; }
      }
    }
  }
  return sets;
}

const isFluid = (g: string) => GOODS.get(g)?.fluid ?? false;
const nf = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });

export function analyseFlow(plan: Plan): FlowResult {
  const real = solve(plan, true), ideal = solve(plan, false);
  const out: FlowResult = { lines: {}, machines: {}, balance: new Map(), problems: [], saturated: new Set() };
  const bal = (g: string) => { let b = out.balance.get(g); if (!b) out.balance.set(g, (b = { made: 0, used: 0, ext: 0 })); return b; };
  const warn = (ids: string[], text: string) => out.problems.push({ level: 'warn', ids, text });

  real.edges.forEach((e, i) => {
    const wanted = sum(ideal.edges[i].flow);
    out.lines[e.id] = { goods: new Map([...e.flow].filter(([, q]) => q > 1e-3)), total: sum(e.flow), cap: e.cap, ideal: wanted };
    if (wanted > e.cap + 0.01) {
      out.saturated.add(e.id);
      warn([e.id], `${LINES.get(plan.lines[e.id].t)!.name} saturé : ${nf(wanted)}/min nécessaires, ${nf(e.cap)} max.`);
    }
  });

  const idle: string[] = [], sets = reach(real);
  for (const n of real.nodes.values()) {
    const name = n.it.label || BUILDINGS.get(n.it.t)!.name;
    if (n.role !== 'machine') {
      if (n.it.src) {
        const g = n.it.src.g, inflow = n.ins.reduce((s, e) => s + (e.flow.get(g) ?? 0), 0);
        const sent = n.outs.reduce((s, e) => s + (e.flow.get(g) ?? 0), 0);
        bal(g).ext += Math.max(0, n.role === 'store' ? sent - inflow : sent);
      }
      continue;
    }
    if (!n.make.size && !n.need.size) { idle.push(n.it.id); continue; }
    const m: Machine = { eff: n.eff, lacks: [] };
    out.machines[n.it.id] = m;
    for (const [g, need] of n.need) {
      const got = n.ins.reduce((s, e) => s + (e.flow.get(g) ?? 0), 0);
      bal(g).used += need * n.eff;
      if (got < need * 0.999) m.lacks.push({ g, got, need });
    }
    for (const [g, q] of n.make) bal(g).made += q * n.eff;
    if (m.lacks.length) warn([n.it.id], `${name} à ${Math.floor(n.eff * 100)} % : manque ${m.lacks.map((l) => `${goodName(l.g)} (${nf(l.got)}/${nf(l.need)})`).join(', ')}`);
    const stray = new Set(n.ins.flatMap((e) => [...sets.get(e)!]).filter((g) => !n.need.has(g)));
    if (stray.size) warn([n.it.id], `${name} reçoit un objet inutile à sa recette : ${[...stray].map(goodName).join(', ')}`);
    // Un sous-produit non évacué finit par bloquer toute la machine.
    const linked = [...n.make.keys()].map((g) => n.outs.some((e) => fluidGood(e.m) === isFluid(g)));
    if (linked.includes(true) && linked.includes(false)) warn([n.it.id], `${name} : ${goodName([...n.make.keys()][linked.indexOf(false)])} non évacué, la machine finira par se bloquer`);
  }
  if (idle.length) warn(idle, `${idle.length} machine${idle.length > 1 ? 's' : ''} sans recette`);
  return out;
}

/** Plus petite ligne du même genre supportant `rate` (la plus rapide à défaut). */
export function fittingLine(kind: 'belt' | 'pipe', rate: number): string {
  const all = [...LINES.values()].filter((d) => d.kind === kind);
  return (all.find((d) => d.rate! >= rate - 0.01) ?? all[all.length - 1]).id;
}
