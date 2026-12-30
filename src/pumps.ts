import { floorY } from './links.ts';
import { analyse, dims, isBuildingEnd, portWorld, type Item, type Line, type Plan } from './model.ts';
import { GOODS, goodName, PUMPS, recipesFor } from './recipes.ts';

/*
 * Pression des liquides. Chaque tuyau a une altitude maximale que le liquide peut atteindre : 10 m au-dessus de la sortie d'une machine,
 * ou la portée de la dernière pompe. Les hauteurs de refoulement ne se cumulent pas : une pompe repart de sa propre altitude.
 * Une pompe se fixe sur un tuyau vertical (`Item.pump`), dans son emprise.
 */

/** Hauteur, en mètres, à laquelle une machine pousse sa production. */
const FREE = 10;
/** Position la plus basse d'une pompe sur sa colonne : au-dessus du coude. */
const FOOT = 2.5, SLACK = 0.01;

/** Altitudes atteignables et nécessaires ; `fit`, appelé pour chaque colonne montante d'amont en aval, peut y poser une pompe. */
function pressure(plan: Plan, fit?: (it: Item, reach: number, need: number) => void) {
  const { paths } = analyse(plan), ins = new Map<string, Line[]>(), outs = new Map<string, Line[]>();
  const put = (m: Map<string, Line[]>, k: string, l: Line) => { const a = m.get(k); if (a) a.push(l); else m.set(k, [l]); };
  const pipes = Object.values(plan.lines).filter((l) => l.t.startsWith('pipe'));
  for (const l of pipes) { if (isBuildingEnd(l.a)) put(outs, l.a.b, l); if (isBuildingEnd(l.b)) put(ins, l.b.b, l); }
  const machine = (it: Item) => recipesFor(it.t).length > 0;
  const tops = new Map<string, number>(), given = new Map<string, number>();
  /** Altitude la plus haute de `l` et de tout ce qu'elle alimente. */
  const need = (l: Line): number => {
    const known = tops.get(l.id);
    if (known !== undefined) return known;
    let top = Math.max(...paths[l.id].map((p) => p[1]));
    tops.set(l.id, top);
    const it = isBuildingEnd(l.b) ? plan.items[l.b.b] : undefined;
    if (it && !machine(it)) for (const k of outs.get(it.id) ?? []) top = Math.max(top, need(k));
    tops.set(l.id, top);
    return top;
  };
  /** Altitude atteignable à la sortie d'un élément. Infinie si l'origine est inconnue : arrivée extérieure, réservoir. */
  const after = (it: Item): number => {
    const known = given.get(it.id);
    if (known !== undefined) return known;
    given.set(it.id, Infinity);
    const reach = Math.min(Infinity, ...(it.src ? [] : ins.get(it.id) ?? []).map(reachOf)), own = PUMPS.get(it.t);
    if (it.t === 'riser' && !it.down) fit?.(it, reach, Math.max(-Infinity, ...(outs.get(it.id) ?? []).map(need)));
    const pump = it.t === 'riser' && !it.down && it.pump ? it.y + it.pump.at + PUMPS.get(it.pump.t)!.lift : own ? it.y + own.lift : -Infinity;
    const out = Math.max(reach, pump);
    given.set(it.id, out);
    return out;
  };
  const reachOf = (l: Line): number => {
    if (!isBuildingEnd(l.a)) return Infinity;
    const it = plan.items[l.a.b];
    return !it ? Infinity : machine(it) ? portWorld(it, l.a.port).p[1] + FREE : after(it);
  };
  return { pipes, paths, outs, reachOf };
}

/** Tuyaux que le liquide ne peut pas remplir jusqu'en haut. */
export function dryPipes(plan: Plan): Line[] {
  const p = pressure(plan);
  return p.pipes.filter((l) => p.reachOf(l) < Math.max(...p.paths[l.id].map((k) => k[1])) - SLACK);
}

/** Pose les pompes nécessaires sur les liaisons ; renvoie les liaisons qui manquent encore de pression. */
export function placePumps(plan: Plan): string[] {
  const f = plan.factory!, links = new Set(f.links), wet = Object.values(plan.lines).filter((l) => links.has(l.id) && l.t.startsWith('pipe'));
  if (!wet.length) return [];
  const linked = new Set(wet.flatMap((l) => [l.a, l.b].filter(isBuildingEnd).map((e) => e.b)));
  // Une pompe ne peut pas être prise dans le sol d'un étage.
  const free = (y0: number, y1: number) => Array.from({ length: f.floors }, (_, i) => floorY(f, i)).every((y) => y1 <= y - 1 || y0 >= y);
  const p = pressure(plan, (it, reach, need) => {
    if (!linked.has(it.id)) return;
    delete it.pump;
    if (reach >= need - SLACK) return;
    const top = dims(it).h - 1;
    const spots = [...PUMPS].flatMap(([t, k]) => {
      const here: { t: string; at: number; reach: number }[] = [];
      for (let at = FOOT; at + k.size <= top && it.y + at <= reach; at += 0.5) if (free(it.y + at, it.y + at + k.size)) here.push({ t, at, reach: it.y + at + k.lift });
      return here;
    }).filter((k) => k.reach > reach);
    // La plus petite qui suffit, le plus bas possible ; sinon la plus forte, et une autre colonne prendra le relais plus loin.
    const best = spots.find((k) => k.reach >= need - SLACK) ?? spots.sort((a, b) => b.reach - a.reach)[0];
    if (best) it.pump = { t: best.t, at: best.at };
  });
  // Tous les tuyaux, pour visiter aussi les colonnes qui débouchent chez un client.
  for (const l of p.pipes) p.reachOf(l);
  // Ce qui suit une liaison, jusque dans la ligne cliente.
  const seen = new Set<Line>(), todo = [...wet];
  while (todo.length) {
    const l = todo.pop()!;
    if (seen.has(l)) continue;
    seen.add(l);
    if (isBuildingEnd(l.b) && plan.items[l.b.b] && !recipesFor(plan.items[l.b.b].t).length) todo.push(...(p.outs.get(l.b.b) ?? []));
  }
  const bad = dryPipes(plan).filter((l) => seen.has(l));
  if (!bad.length) return [];
  const goods = new Set(f.lines.flatMap((k) => k.ids.flatMap((id) => { const i = plan.items[id]; return i?.io?.way === 'in' && linked.has(id) && GOODS.get(i.io.g)?.fluid ? [goodName(i.io.g)] : []; })));
  return [`Pression insuffisante sur une liaison (${[...goods].join(', ')}) : aucune pompe ne suffit. Réduisez la hauteur des étages, ou ajoutez une pompe à la main.`];
}
