// Génère src/recipes.data.ts depuis une réponse de l'API satisfactory.wiki.gg contenant
// Template:DocsRecipes.json, DocsItems.json et DocsBuildings.json.
// Usage : node tools/gen-recipes.mjs reponse.json CHEMIN/Satisfactory/CommunityResources/Docs/fr.json
import { readFileSync, writeFileSync } from 'node:fs';

const D = {};
for (const p of Object.values(JSON.parse(readFileSync(process.argv[2], 'utf8')).query.pages))
  D[p.title.replace(/.*Docs|\.json/g, '')] = JSON.parse(p.revisions[0].slots.main['*']);
const short = (s) => s.replace(/^(Desc|BP|Recipe)_|_C$/g, '');
const stable = (list) => list?.find((v) => v.stable);

const MACHINES = {
  ConstructorMk1: 'constructor', SmelterMk1: 'smelter', AssemblerMk1: 'assembler', FoundryMk1: 'foundry', OilRefinery: 'refinery',
  ManufacturerMk1: 'manufacturer', Blender: 'blender', HadronCollider: 'accelerator', Packager: 'packager', Converter: 'converter', QuantumEncoder: 'quantum',
};
const GENERATORS = { GeneratorBiomass_Automated: 'biomass', GeneratorCoal: 'coal', GeneratorFuel: 'fuel', GeneratorNuclear: 'nuclear' };
const FESTIVE = /Xmas|CandyCane|Fireworks|Snow/;

// Noms français officiels : documentation livrée avec le jeu (CommunityResources/Docs/fr.json, UTF-16).
const game = new Map(JSON.parse(readFileSync(process.argv[3], 'utf16le').replace(/^\uFEFF/, ''))
  .flatMap((g) => g.Classes.map((c) => [c.ClassName, c.mDisplayName])));

const recipes = {}, used = new Set();
const put = (id, m, name, alt, dur, ins, outs, mw) => {
  const rate = (l) => l.map(({ item, amount }) => { used.add(item); return [short(item), Math.round((amount * 60 / dur) * 1e4) / 1e4]; });
  if (recipes[id]) throw new Error(`Recette en double : ${id}`);
  const local = game.get(`Recipe_${id}_C`)?.replace(/^Alternative\s*:\s*|\s*\(alternative\)$/gi, '');
  recipes[id] = { m, name, ...(local && { fr: local }), ...(alt && { alt: 1 }), in: rate(ins), out: rate(outs), ...(mw && { mw }) };
};
for (const [cls, versions] of Object.entries(D.Recipes)) {
  const r = stable(versions), m = MACHINES[short(r?.producedIn?.[0] ?? '')];
  if (!m || r.seasons?.length || [...r.ingredients, ...r.products].some((i) => FESTIVE.test(i.item))) continue;
  put(short(cls), m, r.name, r.alternate, r.duration, r.ingredients, r.products, r.maxPower ? (r.minPower + r.maxPower) / 2 : 0);
}
for (const [cls, m] of Object.entries(GENERATORS)) {
  const b = stable(D.Buildings[`Desc_${cls}_C`]);
  for (const f of b.burnsFuel) {
    const fuel = stable(D.Items[f.fuel]), perMin = (b.powerGenerated * 60) / fuel.energy;
    put(`burn_${m}_${short(f.fuel)}`, m, `${fuel.name} (burning)`, false, 60,
      [{ item: f.fuel, amount: perMin }, ...(f.supplement ? [{ item: f.supplement, amount: b.supplementPerMinute }] : [])],
      f.byproduct ? [{ item: f.byproduct, amount: perMin * f.byproductAmount }] : []);
  }
}

const items = {};
for (const cls of used) {
  const it = stable(D.Items[cls]), id = short(cls);
  const fr = game.get(cls);
  if (!fr) throw new Error(`Nom manquant : ${id}`);
  if (items[id]) throw new Error(`Objet en double : ${id}`);
  items[id] = { fr, en: it.name, ...(it.form !== 'solid' && { fluid: 1 }) };
}
const body = (o) => Object.entries(o).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n');
writeFileSync(new URL('../src/recipes.data.ts', import.meta.url), `// Fichier généré par tools/gen-recipes.mjs (source : satisfactory.wiki.gg). Ne pas modifier à la main.
// Quantités par minute à 100 %, en objets ou en m³.
export interface RawItem { fr: string; en: string; fluid?: 1 }
export interface RawRecipe { m: string; name: string; fr?: string; alt?: 1; in: [string, number][]; out: [string, number][]; mw?: number }
export const RAW_ITEMS: Record<string, RawItem> = {
${body(items)}
};
export const RAW_RECIPES: Record<string, RawRecipe> = {
${body(recipes)}
};
`);
console.log(Object.keys(recipes).length, 'recettes,', Object.keys(items).length, 'objets');
