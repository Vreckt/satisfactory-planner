"""Génère src/game-assets.bin : modèles et textures des bâtiments, lus dans le jeu installé (lecture seule, aucun téléchargement).

    python -I tools/gen-textures.py "D:/SteamLibrary/steamapps/common/Satisfactory"

Nécessite numpy et Pillow. À relancer après une mise à jour du jeu ou l'ajout d'un bâtiment au catalogue.
Format du fichier (gzip) : longueur de l'en-tête (u32), en-tête JSON, puis les données que l'en-tête décrit.
"""
import gzip, io, json, math, re, struct, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import numpy as np
from PIL import Image
import mesh, texture
from gamefiles import Archive
from uasset import Package, Reader

ROOT = Path(__file__).parent.parent
TRIANGLES = 11000  # par pièce ; on garde le niveau de détail le plus fin qui ne dépasse pas ce nombre
PRIMARY, SECONDARY = (0.95, 0.3021, 0.0665), (0.117, 0.133, 0.262)  # peinture FICSIT par défaut, linéaire
# Emplacement 16 de BP_BuildableSubsystem : couleurs par défaut des fondations et des rampes.
FOUNDATION = (.1098, .1098, .1098), (.9529, .3020, .0667)

# Identifiant du catalogue -> plan (Build_…) du jeu.
BLUEPRINTS = dict(
    smelter='SmelterMk1', foundry='FoundryMk1', constructor='ConstructorMk1', assembler='AssemblerMk1', manufacturer='ManufacturerMk1',
    refinery='OilRefinery', packager='Packager', blender='Blender', accelerator='HadronCollider', converter='Converter', quantum='QuantumEncoder',
    splitter='ConveyorAttachmentSplitter', merger='ConveyorAttachmentMerger', junction='PipelineJunction_Cross', pump1='PipelinePump', pump2='PipelinePumpMk2',
    container='StorageContainerMk1', container2='StorageContainerMk2', depot='CentralStorage', box='StoragePlayer', buffer='PipeStorageTank', buffer2='IndustrialTank',
    miner1='MinerMk1', miner2='MinerMk2', miner3='MinerMk3', water='WaterPump', oil='OilPump', well='FrackingSmasher', biomass='GeneratorBiomass_Automated',
    coal='GeneratorCoal', fuel='GeneratorFuel', nuclear='GeneratorNuclear', geothermal='GeneratorGeoThermal', augmenter='AlienPowerBuilding', battery='PowerStorageMk1',
    pole1='PowerPoleMk1', pole2='PowerPoleMk2', pole3='PowerPoleMk3', ptower='PowerTower', truck='TruckStation', drone='DroneStation', train='TrainStation',
    freight='TrainDockingStation', foundation1='Foundation_8x1_01', foundation2='Foundation_8x2_01', foundation4='Foundation_8x4_01', ramp1='Ramp_8x1_01', ramp2='Ramp_8x2_01',
    ramp4='Ramp_8x4_01', wall='Wall_8x4_01', pillar='PillarMiddle', sink='ResourceSink', shop='ResourceSinkShop', mam='Mam', bench='WorkBench', workshop='Workshop',
    elevator='SpaceElevator', radar='RadarTower', hub='TradingPost',
) | {'splitter-smart': 'ConveyorAttachmentSplitterSmart', 'splitter-prog': 'ConveyorAttachmentSplitterProgrammable', 'well-ext': 'FrackingExtractor',
     'truck-fluid': 'FluidTruckStation', 'freight-fluid': 'TrainDockingStationLiquid'}
# Pièces à prendre d'office quand le plan ne les donne pas simplement.
FIXED = {'hub': ['SM_Hub_Stg_06'], 'mam': ['SM_Mam_02'], 'elevator': ['SpaceElevator']}
# Effets, repères invisibles, décorations de fête, et pièces placées par rapport à un parent que l'on ne suit pas.
SKIP = re.compile(r'(?i)smoke|fog|spool|^cube|hat_|liquid_0|mercer|legs|proxy_0|_proxy$|freight_|_RO_|powerpolewall|glow|dockingcontainer|buildeffect|factoryleg$')
# Pièces isolées, laissées dans le repère du jeu (axe X = longueur) ; nombre de triangles visé.
PARTS = {'belt1': ('SM_ConveyorBelt_Mk1', 400), 'belt2': ('SM_ConveyorBelt_Mk2', 400), 'belt3': ('SM_ConveyorBelt_Mk3', 600), 'belt4': ('SM_ConveyorBelt_Mk4', 600),
         'belt5': ('SM_ConveyorBelt_Mk5', 800), 'belt6': ('SM_ConveyorBelt_Mk6', 500), 'pipe': ('SM_Pipe', 230), 'hyper': ('SM_HyperTube_01', 330), 'rail': ('SM_TrainTrack_02', 1600),
         'lift-bottom': ('SM_ConveyorLift_Bottom_01', 1800), 'lift-mid': ('SM_ConveyorLiftMid_MK1_01', 300), 'lift-top': ('SM_ConveyorLift_Top_01', 1800)}

archive = Archive(sys.argv[1])
INDEX = {f.split('/')[-1][:-7].lower(): '/Game/' + f[len('FactoryGame/Content/'):-7] for f in archive.files if f.startswith('FactoryGame/Content/') and f.endswith('.uasset')}
FILES = {f.lower(): f for f in archive.files}  # le jeu ne respecte pas toujours la casse


def load(path):
    return Package(archive.read(FILES[('FactoryGame/Content/' + path[6:] + '.uasset').lower()]))


# ---------- Textures ----------

def linear(rgb):
    v = np.asarray(rgb, np.float32) / 255
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


def srgb(v):
    v = np.clip(v, 0, 1)
    return (np.where(v <= 0.0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - 0.055) * 255 + 0.5).astype(np.uint8)


def paint(image, primary=None, secondary=None, shade=None, first=PRIMARY, second=SECONDARY):
    """Applique la peinture là où les masques (0 à 1) le demandent, et l'ombrage."""
    v = linear(image.convert('RGB'))
    for mask, color in ((primary, first), (secondary, second)):
        if mask is not None: v = v * (1 + mask[..., None] * (np.asarray(color, np.float32) - 1))
    if shade is not None: v = v * (0.35 + 0.65 * shade[..., None])
    return Image.fromarray(srgb(v))


textures, materials = {}, {}  # clé -> image ; matériau -> clé


def factory(first, second):
    """Grille 3 × 3 des matières communes à toutes les machines, peinte."""
    key = 'factory:%s:%s' % (first, second)
    if key not in textures:
        layers = texture.read(archive, INDEX['tx2d_factorybase_bc'], 256)[2]
        sheet = Image.new('RGB', (768, 768))
        for i, tile in enumerate(layers): sheet.paste(tile.convert('RGB'), (i % 3 * 256, i // 3 * 256))
        a, b = np.zeros((768, 768), np.float32), np.zeros((768, 768), np.float32)
        a[:256, :256] = 1; b[256:512, :256] = 1
        textures[key] = paint(sheet, a, b, None, first, second)
    return key


def chain(path):
    """Paramètres d'un matériau et de ses parents, du plus précis au plus général."""
    tex, vec, names, last = {}, {}, [], []
    while path:
        name = path.split('/')[-1]; names.append(name)
        try: k = load(path)
        except KeyError: break
        v = k.main(name)[0]
        for field, into in (('TextureParameterValues', tex), ('VectorParameterValues', vec)):
            for q in v.get(field) or []:
                if q['ParameterValue']: into.setdefault(q['ParameterInfo']['Name'], q['ParameterValue'])
        last, path = k.packages, v.get('Parent')
    return names, tex, vec, last


def material(path):
    """Clé de texture d'un matériau ; None : à ne pas dessiner."""
    if not path: return None
    if path in materials: return materials[path]
    name = path.split('/')[-1]
    key = None
    if re.search(r'(?i)_imp|^decal_normal|effect|worldgrid', name): key = None
    elif name.startswith('DecalColor'):
        key = 'decal'
        textures.setdefault(key, texture.read(archive, INDEX['coloratlas_alb'], 1024)[2][0].convert('RGBA'))
    else:
        names, tex, vec, last = chain(path)
        color = lambda n, d: tuple(vec.get(n + 'PaintedMetal_Color', d)[:3])
        colors = color('Primary', PRIMARY), color('Secondary', SECONDARY)
        if 'FicsitSet' in name: colors = FOUNDATION
        if any(re.search('(?i)glass|window', n) for n in names): key = 'glass'
        elif any(n in ('MM_Factory_Array', 'MM_Factory_LOD', 'MM_Factory_VAT_Simple', 'MM_Factory') for n in names): key = factory(*colors)
        else:
            base = next((tex[n] for n in ('Albedo', 'TX_Albedo', 'BaseColour', 'ScreenTexture') if n in tex), None) or \
                next((p for p in last if re.search(r'(?i)(_bc|_alb|_albedo|_basecolor)$', p) and 'Default' not in p), None)
            if base:
                key = base.split('/')[-1]
                if key not in textures:
                    path_ = INDEX[key.lower()]
                    image = texture.read(archive, path_, 512)[2][0]
                    masks = tex.get('AOMasks') or tex.get('MaskAO')
                    if masks:
                        m = np.asarray(texture.read(archive, INDEX[masks.split('/')[-1].lower()], 512)[2][0].convert('RGB').resize(image.size), np.float32) / 255
                        textures[key] = paint(image, m[..., 1], m[..., 2], m[..., 0], *colors)
                    elif 'WaterPump' in key:  # l'alpha y sert de masque de peinture
                        textures[key] = paint(image, np.asarray(image.convert('RGBA'), np.float32)[..., 3] / 255, None, None, *colors)
                    else: textures[key] = image.convert('RGB')
            else: key = 'dark'
            if not base: print('  sans texture :', names)
    materials[path] = key
    return key


# ---------- Modèles ----------

def quat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def rotator(r):
    """FRotationMatrix d'Unreal, pour des vecteurs colonnes."""
    p, y, r = (math.radians(a) for a in r)
    sp, cp, sy, cy, sr, cr = math.sin(p), math.cos(p), math.sin(y), math.cos(y), math.sin(r), math.cos(r)
    return np.array([[cp * cy, cp * sy, sp], [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp], [-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp]]).T


def piece(name, most=TRIANGLES, override=()):
    """{clé de texture: (positions en mètres, normales, uv)} : sommets par triangle, repère du jeu."""
    slots, levels = mesh.lods(load(INDEX[name.lower()]), name)
    for i, m in enumerate(override or []):
        if m and i < len(slots): slots[i] = m
    usable = [l for l in levels if not any(slots[s[0]] and re.search('(?i)_imp', slots[s[0]].split('/')[-1]) for s in l['sections'])] or levels[:1]
    size = lambda l: sum(s[2] for s in l['sections'] if material(slots[s[0]]))
    l = next((l for l in usable if size(l) <= most), min(usable, key=size))
    out = {}
    for slot, first, count in l['sections']:
        key = material(slots[slot])
        if not key or not count: continue
        i = l['index'][first:first + 3 * count]
        uv = l['uv'][0][i] if l['uv'] else np.zeros((len(i), 2), np.float32)
        out.setdefault(key, []).append((l['pos'][i] / 100, l['normal'][i], uv))
    return {k: tuple(np.concatenate(c) for c in zip(*v)) for k, v in out.items()}


def components(name):
    """Pièces d'un plan : (maillage, rotation, translation, échelle, matériaux), connecteurs et boîtes d'emprise."""
    k = load(INDEX['build_' + name.lower()])
    parts, ports, boxes = [], [], []
    for e in k.exports:
        try: v = k.props(Reader(k.d, e['off']), True)
        except (struct.error, IndexError, KeyError): continue
        for c in v.get('mClearanceData') or []:
            b = (c or {}).get('ClearanceBox')
            if b:
                t = c['RelativeTransform']; corners = np.array([[b[i], b[j], b[h]] for i in (0, 3) for j in (1, 4) for h in (2, 5)])
                boxes.append((corners * t['Scale3D'] @ quat(t['Rotation']).T + t['Translation']) / 100)
        for c in v.get('Instances') or []:
            if c.get('StaticMesh'):
                t = c['RelativeTransform']
                parts.append((c['StaticMesh'].split('/')[-1], quat(t['Rotation']), np.array(t['Translation']) / 100, np.array(t['Scale3D']), c.get('OverridenMaterials')))
        at, turn = v.get('RelativeLocation') or (0, 0, 0), rotator(v.get('RelativeRotation') or (0, 0, 0))
        if isinstance(v.get('StaticMesh'), str) and v.get('bVisible', True):
            parts.append((v['StaticMesh'].split('/')[-1], turn, np.array(at) / 100, np.array(v.get('RelativeScale3D') or (1, 1, 1)), v.get('OverrideMaterials')))
        n = e['name'].lower()
        if 'RelativeLocation' in v and not v.get('StaticMesh') and not re.search('power|platform|snap|clear', n) and re.search('input|output|connection', n):
            wet = 'pipe' in n or 'mPipeConnectionType' in v or bool(re.match('connection', n))
            kind = str(v.get('mPipeConnectionType') or v.get('mDirection') or '')
            flow = 'out' if re.search('PRODUCER|OUTPUT', kind) else 'in' if 'CONSUMER' in kind or not wet else 'io'
            d = turn @ np.array([1.0, 0, 0])
            ports.append(dict(m='pipe' if wet else 'belt', f=flow, p=np.array(at) / 100, d=np.round(d[:2]).astype(int)))
    names = {p[0] for p in parts}
    parts = [p for i, p in enumerate(parts) if not SKIP.search(p[0]) and p[0].lower() in INDEX and p[0] not in [q[0] for q in parts[:i] if np.allclose(q[2], p[2], atol=.15) and np.allclose(q[1], p[1], atol=.01)]]
    return parts, ports, boxes, names


TURN = [np.array(m) for m in ([[1, 0], [0, 1]], [[0, -1], [1, 0]], [[-1, 0], [0, -1]], [[0, 1], [-1, 0]])]


def align(d, ports, hull):
    """Quart de tour et décalage qui amènent le repère du jeu (x, y) sur celui du catalogue (x, z)."""
    lo, hi = hull
    size, center = hi - lo, (hi + lo) / 2
    best = None
    for r in range(4):
        w, l = (size[1], size[0]) if r % 2 else size[:2]
        score = -100 if abs(w - d['w']) + abs(l - d['l']) > abs(l - d['w']) + abs(w - d['l']) + .5 else 0
        mine = [(p['m'], p['f'], *(TURN[r] @ p['d'])) for p in ports]
        for q in d['ports']:
            k = (q['m'], q['f'], q['dx'], q['dz'])
            if k in mine: mine.remove(k); score += 3
        if best is None or score > best[0]: best = (score, r)
    r = best[1]
    shift = -(TURN[r] @ center[:2])
    up = 0.0
    if d['shape'] == 'attach' and ports:
        up = d['ports'][0]['y'] - next((p['p'][2] for p in ports if p['m'] == d['ports'][0]['m']), d['ports'][0]['y'])
        if abs(up) < .5 or abs(up) > 2: up = 0.0
    if ports:
        if d.get('measured'):  # connecteurs exacts : meilleur calage possible
            pairs = []
            for q in d['ports']:
                c = [TURN[r] @ p['p'][:2] for p in ports if p['m'] == q['m'] and p['f'] == q['f'] and tuple(TURN[r] @ p['d']) == (q['dx'], q['dz'])]
                if c: pairs.append(min((np.array([q['x'], q['z']]) - v for v in c), key=lambda e: np.abs(e - shift).sum()))
            if pairs: shift = np.median(pairs, axis=0)
    return r, shift, up


def emit(groups, header, blob):
    """Sommets communs fusionnés, positions sur 16 bits, uv en demi-précision, normales sur 8 bits, octets regroupés par colonne."""
    everything = np.concatenate([g[0] for g in groups.values()])
    lo, span = everything.min(0), max(float(np.ptp(everything, axis=0).max()), 1e-3)
    out = []
    for key, (p, n, uv) in groups.items():
        rows = np.concatenate([np.round((p - lo) / span * 65535).astype(np.uint16), np.round(uv * 1024).astype(np.float32).__truediv__(1024).astype(np.float16).view(np.uint16),
                               np.round(n * 15).astype(np.int8).astype(np.int16).view(np.uint16)], 1)
        rows, index = np.unique(rows, axis=0, return_inverse=True)
        index = index.ravel().astype(np.uint32)
        # Numérotation dans l'ordre d'apparition : se compresse bien mieux.
        _, first = np.unique(index, return_index=True)
        order = np.argsort(first); rank = np.empty_like(order); rank[order] = np.arange(len(order))
        rows, index = rows[order], rank[index].astype(np.uint32)
        delta = np.diff(index.astype(np.int64), prepend=0).astype(np.int32)
        col = np.diff(rows[:, :5].astype(np.int32), axis=0, prepend=0).astype(np.uint16)
        out.append(dict(t=key, v=len(rows), i=len(index), o=sum(map(len, blob))))
        planes = lambda a, k: np.ascontiguousarray(a).view(np.uint8).reshape(-1, k).T.tobytes()
        for c in range(5): blob.append(planes(col[:, c], 2))
        blob.append((rows[:, 5:].view(np.int16) * 8).astype(np.int8).T.tobytes())
        blob.append(planes(delta, 4))
    header.update(min=[round(float(v), 5) for v in lo], span=span, groups=out)


def main():
    script = "import('./src/catalog.ts').then(m => console.log(JSON.stringify([...m.BUILDINGS.values()])))"
    catalog = json.loads(subprocess.run(['node', '-e', script], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', check=True).stdout)
    models, blob, report = {}, [], {}
    for d in catalog:
        name = BLUEPRINTS.get(d['id'])
        if not name:
            print(d['id'], ': reste en schéma'); continue
        parts, ports, boxes, _ = components(name)
        if d['id'] in FIXED: parts = [(m, np.eye(3), np.zeros(3), np.ones(3), None) for m in FIXED[d['id']]]
        merged = {}
        for m, turn, at, scale, override in parts:
            for key, (p, n, uv) in piece(m, 1500 if d['shape'] in ('attach', 'slab', 'ramp', 'wall') else TRIANGLES, override).items():
                n = n / scale @ turn.T
                n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-6)
                merged.setdefault(key, []).append((p * scale @ turn.T + at, n, uv))
        if not merged:
            print(d['id'], ': aucun modèle', [p[0] for p in parts]); continue
        groups = {k: tuple(np.concatenate(c) for c in zip(*v)) for k, v in merged.items()}
        points = np.concatenate([g[0] for g in groups.values()])
        hull = np.concatenate(boxes) if boxes and d['id'] != 'mam' else points
        r, shift, up = align(d, ports, (hull.min(0), hull.max(0)))
        if d['shape'] == 'slab': up = -np.floor(points[:, 2].max() * 2) / 2
        elif d['shape'] in ('ramp', 'wall'): up = -points[:, 2].min().round(2)
        final = {}
        for key, (p, n, uv) in groups.items():
            q = np.empty_like(p); m = np.empty_like(n)
            q[:, [0, 2]] = p[:, :2] @ TURN[r].T + shift; q[:, 1] = p[:, 2] + up
            m[:, [0, 2]] = n[:, :2] @ TURN[r].T; m[:, 1] = n[:, 2]
            final[key] = wind(q, m, uv)
        models[d['id']] = {}
        emit(final, models[d['id']], blob)
        q = np.concatenate([g[0] for g in final.values()])
        lo, hi = q.min(0), q.max(0)
        print(f"{d['id']:14} r={r} {len(q) // 3:6} tri  x {lo[0]:6.1f}…{hi[0]:5.1f} ({d['w']})  z {lo[2]:6.1f}…{hi[2]:5.1f} ({d['l']})  y {lo[1]:5.1f}…{hi[1]:5.1f} ({d['h']})  {[p[0] for p in parts]}")
    for key, (m, most) in PARTS.items():
        final = {k: wind(p[:, [0, 2, 1]], n[:, [0, 2, 1]], uv) for k, (p, n, uv) in piece(m, most).items()}
        models[key] = {}
        emit(final, models[key], blob)
        print(f"{key:14} {sum(len(g[0]) for g in final.values()) // 3:6} tri")

    images = {}
    used = {g['t'] for m in models.values() for g in m['groups']}
    for key in sorted(used & textures.keys()):
        buf = io.BytesIO(); textures[key].save(buf, 'WEBP', quality=82, method=6)
        images[key] = [sum(map(len, blob)), len(buf.getvalue()), mirrored(key)]
        blob.append(buf.getvalue())
    head = json.dumps(dict(models=models, images=images), separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    out = gzip.compress(struct.pack('<I', len(head)) + head + b''.join(blob), 9, mtime=0)
    (ROOT / 'src/game-assets.bin').write_bytes(out)
    print(len(models), 'modèles,', len(images), 'textures,', round(len(out) / 1e6, 1), 'Mo')


def mirrored(key):
    """1 si la texture se répète en miroir (dessus des fondations : un quart dessiné, quatre affichés)."""
    path = INDEX.get(key.lower())
    return int('Mirror' in str(load(path).main(path.split('/')[-1])[0].get('AddressX'))) if path else 0


def wind(p, n, uv):
    """Triangles dans le sens direct, d'accord avec leurs normales."""
    t = p.reshape(-1, 3, 3)
    face = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    flip = (face * n.reshape(-1, 3, 3).sum(1)).sum(1) < 0
    order = np.arange(len(p)).reshape(-1, 3)
    order[flip] = order[flip][:, [0, 2, 1]]
    order = order.ravel()
    return p[order], n[order], uv[order]


if __name__ == '__main__': main()
