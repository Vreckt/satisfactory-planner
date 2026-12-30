"""Génère src/blueprint.data.ts : noms internes, coûts et repères nécessaires pour écrire un blueprint du jeu (lecture seule du jeu).

    python -I tools/gen-blueprint.py "D:/SteamLibrary/steamapps/common/Satisfactory"

Nécessite numpy et Pillow. À relancer après une mise à jour du jeu ou l'ajout d'un bâtiment au catalogue.
"""
import importlib.util, json, re, struct, subprocess, sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location('gen', HERE / 'gen-textures.py')
gen = importlib.util.module_from_spec(spec); spec.loader.exec_module(gen)
from uasset import Reader

# Impossibles à mettre dans un blueprint (gisement, voie ferrée, bâtiment unique), ou sans équivalent dans le jeu.
SKIP = {'miner1', 'miner2', 'miner3', 'water', 'oil', 'well', 'well-ext', 'geothermal', 'train', 'freight', 'freight-fluid', 'hub', 'elevator'}
LINES = {f'belt{i}': f'ConveyorBeltMk{i}' for i in range(1, 7)} | {f'lift{i}': f'ConveyorLiftMk{i}' for i in range(1, 7)} | dict(pipe1='Pipeline', pipe2='PipelineMK2', power='PowerLine')

docs = json.loads((Path(sys.argv[1]) / 'CommunityResources/Docs/fr.json').read_text('utf-16'))
classes = {k['ClassName']: k for g in docs for k in g['Classes']}
full = lambda k: k['FullName'].split(' ', 1)[1]
recipes = {n: k for n, k in classes.items() if n.startswith('Recipe_') and 'mProduct' in k}
items = {}


def amounts(text):
    return [(p, int(n)) for p, n in re.findall(r"BlueprintGeneratedClass'(/[^']+)'\\?\",Amount=(\d+)", text)]


def build(name):
    """Chemin de la classe, chemin et coût de sa recette de construction."""
    key = f'build_{name.lower()}'
    path = gen.INDEX[key]
    leaf = path.split('/')[-1]
    want = f'desc_{name.lower()}_c'
    r = next((k for k in recipes.values() if 'BuildGun' in k['mProducedIn'] and any(p.split('.')[-1].lower() == want for p, _ in amounts(k['mProduct']))), None) \
        or next((k for n, k in recipes.items() if n.lower() == f'recipe_{name.lower()}_c'), None)
    if not r: raise SystemExit(f'Recette de construction introuvable : {name}')
    return dict(c=f'{path}.{leaf}_C', b=full(r), k=amounts(r['mIngredients']))


def parts(name):
    """Connecteurs, prises électriques et composants internes d'un bâtiment, dans le repère du jeu (cm)."""
    k = gen.load(gen.INDEX['build_' + name.lower()])
    ports, plugs, inside = [], [], set()
    for e in k.exports:
        n = e['name'].replace('_GEN_VARIABLE', '')
        try: v = k.props(Reader(k.d, e['off']), True)
        except (struct.error, IndexError, KeyError): continue
        if n in ('PowerInfo', 'InventoryPotential', 'InputInventory', 'OutputInventory', 'StorageInventory', 'FGFactoryLegs'): inside.add(n)
        if not e['name'].endswith('_GEN_VARIABLE') or 'RelativeLocation' not in v and not re.match(r'(Input|Output|Connection)\w*\d$', n): continue
        at = [round(c, 2) for c in v.get('RelativeLocation', (0, 0, 0))]
        if re.match(r'(FG)?Power\w*(Connection|Input)\d*$', n): plugs.append([n, *at, v.get('mMaxNumConnectionLinks', 1)])
        elif re.match(r'(Fuel)?(Input|Output)\d$|Connection\w*\d$|Pipe(In|Out)put\w*$|FGPipeConnectionFactory\d*$', n):
            wet = bool(re.search('Pipe|Connection', n))
            kind = str(v.get('mPipeConnectionType') or v.get('mDirection') or '')
            flow = 'out' if re.search('PRODUCER|OUTPUT', kind) else 'in' if 'CONSUMER' in kind or not wet else 'io'
            d = gen.rotator(v.get('RelativeRotation') or (0, 0, 0)) @ np.array([1.0, 0, 0])
            ports.append(dict(n=n, at=at, m='pipe' if wet else 'belt', f=flow, d=np.round(d[:2]).astype(int)))
    return ports, plugs, inside


def main():
    script = "Promise.all([import('./src/catalog.ts'), import('./src/recipes.data.ts')]).then(([m, r]) => console.log(JSON.stringify([[...m.BUILDINGS.values()], Object.keys(r.RAW_ITEMS), Object.keys(r.RAW_RECIPES)])))"
    catalog, goods, made = json.loads(subprocess.run(['node', '-e', script], cwd=HERE.parent, capture_output=True, text=True, encoding='utf-8', check=True).stdout)
    out = {}
    for d in catalog:
        i = d['id']
        if i in SKIP or i not in gen.BLUEPRINTS: continue
        name = gen.BLUEPRINTS[i]
        e = build(name)
        ports, plugs, inside = parts(name)
        pieces, loose, boxes, _ = gen.components(name)
        points = np.concatenate([p * s @ t.T + at for m, t, at, s, o in pieces for p, _, _ in gen.piece(m, 1500, o).values()])
        hull = np.concatenate(boxes) if boxes and i != 'mam' else points
        r, shift, up = gen.align(d, loose, (hull.min(0), hull.max(0)))
        if d['shape'] == 'slab': up = -np.floor(points[:, 2].max() * 2) / 2
        elif d['shape'] in ('ramp', 'wall'): up = -points[:, 2].min()
        order = []
        for q in d['ports']:
            left = [p for p in ports if p not in order and (p['m'], p['f'], *(gen.TURN[r] @ p['d'])) == (q['m'], q['f'], q['dx'], q['dz'])]
            at = lambda p: [*(gen.TURN[r] @ np.array(p['at'][:2]) / 100 + shift), p['at'][2] / 100 + up]
            gap = lambda p: float(np.abs(np.array(at(p)) - [q['x'], q['z'], q['y']]).max())
            if not left: raise SystemExit(f'{i} : connecteur sans équivalent {q}')
            p = min(left, key=gap); order.append(p)
            if gap(p) > 1.3: print('  écart', i, p['n'], round(gap(p), 2))
        e.update(r=int(r), at=[round(float(shift[0]), 3), round(float(up), 2), round(float(shift[1]), 3)], p=[[p['n'], *p['at']] for p in order])
        if plugs: e['w'] = plugs
        # Une jonction ou une pompe n'a pas d'emplacements d'éclats.
        e['i'] = sorted(inside - ({'InventoryPotential'} if d['shape'] == 'attach' else set()))
        out[i] = e
        print(f"{i:14} r={r} {e['at']} {[p[0] for p in e['p']]} {[p[0] for p in plugs]} {e['i']} {len(e['k'])}")
    for i, name in LINES.items(): out[i] = build(name)
    paths = {}
    for i in goods:
        leaf = next(n for n in (f'Desc_{i}_C', f'BP_{i}_C', f'{i}_C') if n in classes)
        paths[i] = f"{gen.INDEX[leaf[:-2].lower()]}.{leaf}"
    found = {i: full(recipes[f'Recipe_{i}_C']) for i in made if f'Recipe_{i}_C' in recipes}
    # Ordre des emplacements d'une machine : celui de la recette du jeu.
    short = {p: i for i, p in paths.items()}
    slots = {i: [[short.get(p, p) for p, _ in amounts(recipes[f'Recipe_{i}_C'][k])] for k in ('mIngredients', 'mProduct')] for i in found}
    print('recettes sans équivalent :', [i for i in made if i not in found and not i.startswith('burn_')])
    lines = lambda o: '\n'.join(f'  {json.dumps(k)}: {json.dumps(v, separators=(",", ":"))},' for k, v in o.items())
    (HERE.parent / 'src/blueprint.data.ts').write_text(f'''// Fichier généré par tools/gen-blueprint.py (source : jeu installé). Ne pas modifier à la main.
/**
 * Bâtiment du jeu : classe `c`, recette de construction `b` et son coût `k` ; quarts de tour `r` et décalage `at` (x, y, z en mètres)
 * qui amènent son repère sur celui du catalogue ; connecteurs `p` dans l'ordre du catalogue et prises électriques `w`
 * (nom, position en cm dans le repère du jeu, nombre de câbles) ; composants internes `i`.
 */
export interface RawBuild {{ c: string; b: string; k: [string, number][]; r?: number; at?: [number, number, number]; p?: [string, number, number, number][]; w?: [string, number, number, number, number][]; i?: string[] }}
export const BUILDS: ReadonlyMap<string, RawBuild> = new Map<string, RawBuild>([
{chr(10).join('  ' + json.dumps([k, v], separators=(",", ":")) + ',' for k, v in out.items())}
]);
export const ITEM_PATHS: Record<string, string> = {{
{lines(paths)}
}};
/** Recette de fabrication : chemin, ingrédients et produits dans l'ordre du jeu. */
export const RECIPE_PATHS: Record<string, [string, string[], string[]]> = {{
{lines({i: [p, *slots[i]] for i, p in found.items()})}
}};
''', 'utf-8', newline='\n')


main()
