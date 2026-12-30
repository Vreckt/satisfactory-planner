import { BUILDINGS } from './catalog.ts';
import { RAW_ITEMS, RAW_RECIPES } from './recipes.data.ts';

export interface Good { id: string; fr: string; en: string; fluid: boolean }
/** Quantités par minute à 100 % (nœud normal pour l'extraction). */
export interface Recipe { id: string; m: string; name: string; /** Nom affiché. */ fr: string; alt: boolean; in: [string, number][]; out: [string, number][]; mw?: number }

export const GOODS: ReadonlyMap<string, Good> = new Map(
  Object.entries(RAW_ITEMS).map(([id, g]) => [id, { id, fr: g.fr, en: g.en, fluid: !!g.fluid }]));
export const goodName = (id: string) => GOODS.get(id)?.fr ?? id;

const recipes = new Map<string, Recipe>(Object.entries(RAW_RECIPES).map(([id, r]) => [id, { ...r, id, fr: r.fr ?? r.name, alt: !!r.alt }]));
const ORES = ['OreIron', 'OreCopper', 'Stone', 'Coal', 'OreGold', 'RawQuartz', 'Sulfur', 'OreBauxite', 'OreUranium', 'SAM'];
const EXTRACTORS: Record<string, [string[], number]> = {
  miner1: [ORES, 60], miner2: [ORES, 120], miner3: [ORES, 240],
  water: [['Water'], 120], oil: [['LiquidOil'], 120], 'well-ext': [['Water', 'LiquidOil', 'NitrogenGas'], 60],
};
for (const [m, [goods, rate]] of Object.entries(EXTRACTORS))
  for (const g of goods) recipes.set(`ext_${m}_${g}`, { id: `ext_${m}_${g}`, m, name: GOODS.get(g)!.en, fr: GOODS.get(g)!.fr, alt: false, in: [], out: [[g, rate]] });

export const RECIPES: ReadonlyMap<string, Recipe> = recipes;
const byMachine = new Map<string, Recipe[]>();
for (const r of recipes.values()) byMachine.set(r.m, [...(byMachine.get(r.m) ?? []), r]);
const title = (r: Recipe) => goodName((r.out.length && !r.id.startsWith('burn_') ? r.out : r.in)[0][0]);
export const recipeTitle = title;
for (const l of byMachine.values()) l.sort((a, b) => Number(a.alt) - Number(b.alt) || title(a).localeCompare(title(b), 'fr'));
export const recipesFor = (m: string): readonly Recipe[] => byMachine.get(m) ?? [];
export const hasPurity = (m: string) => Object.hasOwn(EXTRACTORS, m) && m !== 'water'; // pas `in` : « constructor » y serait toujours
export const PURITIES: [number, string][] = [[0.5, 'Impur'], [1, 'Normal'], [2, 'Pur']];

/** Passages dans un mur ou dans le sol : la ligne continue hors du plan. */
export const PASSAGES = new Set(['wall-belt', 'wall-pipe', 'floor-belt', 'floor-pipe']);
/** Bâtiments pouvant représenter un apport venu de l'extérieur de l'usine. */
export const STORES = new Set(['container', 'container2', 'buffer', 'buffer2', ...PASSAGES]);
export const STATIONS = new Set(['truck', 'truck-fluid', 'drone', 'freight', 'freight-fluid']);
export const SINKS = new Set(['sink', 'depot', 'elevator']);
export const canSupply = (m: string) => STORES.has(m) || STATIONS.has(m);
export const suppliesFluid = (m: string) => BUILDINGS.get(m)!.ports.some((p) => p.m === 'pipe');

export interface Settings { t: string; rec?: string; clock?: number; purity?: number; src?: { g: string; q: number }; pump?: { t: string; at: number } }
export const MAX_CLOCK = 2.5;
/** Un éclat de charge ajoute 50 % à la cadence maximale ; trois au plus par machine. */
export const SHARD_BOOST = 0.5, MAX_SHARDS = 3;
export const shardsFor = (clock = 1) => Math.max(0, Math.ceil((clock - 1) / SHARD_BOOST - 1e-5));

export function recipeOf(it: Settings): Recipe | null {
  const r = it.rec ? RECIPES.get(it.rec) : undefined;
  if (r?.m === it.t) return r;
  const all = recipesFor(it.t);
  return all.length === 1 ? all[0] : null;
}
/** Multiplicateur de cadence : surcadençage × pureté du nœud. */
export const speedOf = (it: Settings) => (it.clock ?? 1) * (hasPurity(it.t) ? it.purity ?? 1 : 1);

/** Pompes de pipeline, de la plus faible à la plus forte : hauteur de refoulement (données du jeu) et longueur, en mètres. */
export const PUMPS = new Map([['pump1', { lift: 20, size: 4 }], ['pump2', { lift: 50, size: 5 }]]);

/** MW, négatif pour un générateur. */
export function powerOf(it: Settings): number {
  if (it.pump) return BUILDINGS.get(it.pump.t)!.power;
  const base = BUILDINGS.get(it.t)!.power, clock = it.clock ?? 1;
  if (base < 0) return base * clock;
  return (recipeOf(it)?.mw ?? base) * clock ** 1.321928;
}
