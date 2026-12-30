"""Compare les connecteurs du catalogue à ceux des plans du jeu installé (lecture seule).

    python -I tools/ports-from-game.py "D:/SteamLibrary/steamapps/common/Satisfactory"

Positions [x, z, hauteur] en mètres, dans le repère du catalogue (centre de l'emprise, r = 0).
Pour les pièces à insérer dans une ligne (répartiteurs, pompes...), la hauteur du jeu est relative à la ligne.
"""
import importlib.util, json, subprocess, sys
from pathlib import Path
import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location('gen', HERE / 'gen-textures.py')
gen = importlib.util.module_from_spec(spec); spec.loader.exec_module(gen)

script = "import('./src/catalog.ts').then(m => console.log(JSON.stringify([...m.BUILDINGS.values()])))"
catalog = json.loads(subprocess.run(['node', '-e', script], cwd=HERE.parent, capture_output=True, text=True, encoding='utf-8', check=True).stdout)
worst = 0
for d in catalog:
    # Le plan de la foreuse Mk.3 hérite ses connecteurs de la Mk.2.
    name = gen.BLUEPRINTS.get('miner2' if d['id'] == 'miner3' else d['id'])
    if not name or not d['ports']: continue
    _, ports, boxes, _ = gen.components(name)
    hull = np.concatenate(boxes)
    # `align` cale le repère du jeu sur les connecteurs du catalogue : seuls les écarts entre connecteurs comptent.
    r, shift, _ = gen.align(d, ports, (hull.min(0), hull.max(0)))
    left = [(p['m'], p['f'], *(gen.TURN[r] @ p['d']), *(gen.TURN[r] @ p['p'][:2] + shift), p['p'][2]) for p in ports]
    high = lambda q: 0 if d['shape'] == 'attach' else q['y']
    for i, q in enumerate(d['ports']):
        same = [p for p in left if p[:4] == (q['m'], q['f'], q['dx'], q['dz'])]
        if not same: print(d['id'], i, 'ABSENT du jeu sur cette face'); worst = 99; continue
        gap = lambda p: max(abs(p[4] - q['x']), abs(p[5] - q['z']), abs(p[6] - high(q)))
        p = min(same, key=gap); left.remove(p); worst = max(worst, gap(p))
        print(f"{d['id']:14} {i} {q['m']} {q['f']:3} jeu [{p[4]:.2f}, {p[5]:.2f}, {p[6]:.2f}]" + (f'  ÉCART {gap(p):.2f} m' if gap(p) > .06 else ''))
    for p in left: print(d['id'], 'EN PLUS dans le jeu :', p[0], p[1], [round(float(v), 2) for v in p[4:]])
print('écart maximal :', round(float(worst), 2), 'm')
