// Dimensions (mètres) : satisfactory.wiki.gg, infobox "size_width / size_length / size_height".
// Connecteurs : positions exactes dans MEASURED, lues dans les fichiers du jeu (tools/ports-from-game.py).
// Un bâtiment absent de MEASURED reçoit des positions approximatives (entraxe de 4 m, 2 m à l'intérieur).

export type Medium = 'belt' | 'pipe';
export type Flow = 'in' | 'out' | 'io';
/** Position locale (x, y, z) et direction sortante (dx, dz) ; bâtiment non tourné, centré en x/z. */
export interface Port { m: Medium; f: Flow; x: number; y: number; z: number; dx: number; dz: number }
export type Shape = 'block' | 'tower' | 'tank' | 'pole' | 'slab' | 'ramp' | 'wall' | 'lift' | 'attach' | 'zone';

export interface BuildingDef {
  id: string; name: string; cat: string;
  w: number; l: number; h: number;
  color: number; shape: Shape; ports: Port[];
  /** MW : positif = consommation, négatif = production. */
  power: number;
  /** Dimensions modifiables dans l'inspecteur. */
  editable?: ('w' | 'l' | 'h')[];
  note?: string;
  /** Position des connecteurs relevée dans le jeu. */
  measured?: boolean;
}

export interface LineDef {
  id: string; name: string; cat: string; kind: 'belt' | 'pipe' | 'hyper' | 'power' | 'rail';
  color: number; rate?: number;
}

export const FOUNDATION = 8;
/** Hauteur d'un convoyeur / d'un tuyau raccordé à une machine posée au sol. */
export const PORT_Y = 1;
export const PIPE_Y = 1.75;

export const CATEGORIES = [
  'Production', 'Logistique', 'Lignes', 'Stockage', 'Extraction', 'Énergie', 'Transport', 'Structure', 'Spécial',
];

type Side = 'back' | 'front' | 'left' | 'right';
const PITCH = 4;

/** Répartit une liste de connecteurs ("belt:in", ...) sur une face, à entraxe de 4 m. */
function face(w: number, l: number, side: Side, specs: string): Port[] {
  const list = specs.split(' ').filter(Boolean);
  return list.map((s, i) => {
    const [m, f] = s.split(':') as [Medium, Flow];
    const o = (i - (list.length - 1) / 2) * PITCH;
    const base = { m, f, y: m === 'pipe' ? PIPE_Y : PORT_Y }, z = l / 2 - Math.min(2, l / 4), x = w / 2 - Math.min(2, w / 4);
    switch (side) {
      case 'back': return { ...base, x: o, z: -z, dx: 0, dz: -1 };
      case 'front': return { ...base, x: o, z, dx: 0, dz: 1 };
      case 'left': return { ...base, x: -x, z: o, dx: -1, dz: 0 };
      case 'right': return { ...base, x, z: o, dx: 1, dz: 0 };
    }
  });
}

const COLORS: Record<string, number> = {
  Production: 0xe08a3c, Logistique: 0xd9b23c, Stockage: 0x4f9d8f, Extraction: 0x8f7a5c,
  'Énergie': 0xc4574e, Transport: 0x5b7fb8, Structure: 0x7c828c, 'Spécial': 0x8d6bb0,
};

const defs: BuildingDef[] = [];
function add(
  cat: string, id: string, name: string, w: number, l: number, h: number, power = 0,
  sides: Partial<Record<Side, string>> = {}, extra: Partial<BuildingDef> = {},
) {
  const ports = (Object.entries(sides) as [Side, string][]).flatMap(([s, p]) => face(w, l, s, p));
  defs.push({ id, name, cat, w, l, h, power, ports, color: COLORS[cat], shape: 'block', ...extra });
}

const B = 'belt:in', BO = 'belt:out', P = 'pipe:in', PO = 'pipe:out', PX = 'pipe:io';

let c = 'Production';
add(c, 'smelter', 'Fonderie', 5, 10, 8.5, 4, { back: B, front: BO });
add(c, 'foundry', 'Fonderie avancée', 10, 10, 9, 16, { back: `${B} ${B}`, front: BO });
add(c, 'constructor', 'Constructeur', 8, 10, 8.5, 4, { back: B, front: BO });
add(c, 'assembler', 'Assembleuse', 9, 16, 11, 15, { back: `${B} ${B}`, front: BO });
add(c, 'manufacturer', 'Façonneuse', 18, 20, 12, 55, { back: `${B} ${B} ${B} ${B}`, front: BO });
add(c, 'refinery', 'Raffinerie', 10, 22, 30, 30, { back: `${B} ${P}`, front: `${BO} ${PO}` }, { shape: 'tower' });
add(c, 'packager', 'Conditionneur', 8, 8, 12, 10, { back: `${B} ${P}`, front: `${BO} ${PO}` });
add(c, 'blender', 'Mélangeur', 18, 16, 15, 75, { back: `${P} ${P} ${B} ${B}`, front: `${BO} ${PO}` });
add(c, 'accelerator', 'Accélérateur de particules', 38, 24, 32, 1500, { back: `${B} ${B} ${P}`, front: BO }, { shape: 'tower', note: 'Consommation variable : maximum sans recette, moyenne une fois la recette choisie.' });
add(c, 'converter', 'Convertisseur', 16, 16, 18, 400, { back: `${B} ${B}`, front: `${BO} ${PO}` }, { note: 'Consommation variable : maximum sans recette, moyenne une fois la recette choisie.' });
add(c, 'quantum', 'Encodeur quantique', 22, 50, 18, 2000, { back: `${B} ${B} ${B} ${P}`, front: `${BO} ${PO}` }, { note: 'Consommation variable : maximum sans recette, moyenne une fois la recette choisie.' });

c = 'Logistique';
const splitter = { back: B, front: BO, left: BO, right: BO };
add(c, 'splitter', 'Répartiteur de convoyeurs', 4, 4, 2, 0, splitter, { shape: 'attach' });
add(c, 'splitter-smart', 'Répartiteur intelligent', 4, 4, 2, 0, splitter, { shape: 'attach', color: 0x4fa3d1 });
add(c, 'splitter-prog', 'Répartiteur programmable', 4, 4, 2, 0, splitter, { shape: 'attach', color: 0x9a6fd0 });
add(c, 'merger', 'Groupeur de convoyeurs', 4, 4, 2, 0, { back: B, left: B, right: B, front: BO }, { shape: 'attach', color: 0x6fae5a });
add(c, 'lift', 'Convoyeur vertical', 2, 2, 7, 0, {}, {
  shape: 'lift', editable: ['h'], note: "Hauteur réglable (7 à 51 m). L'entrée est en bas, ou en haut en mode descendant.",
});
add(c, 'junction', 'Jonction de pipeline', 4, 4, 2, 0, { back: PX, front: PX, left: PX, right: PX }, { shape: 'attach', color: 0x4f7fc0 });
add(c, 'pump1', 'Pompe de pipeline Mk.1', 2, 4, 2, 4, { back: P, front: PO }, { shape: 'attach', color: 0x4f7fc0 });
add(c, 'pump2', 'Pompe de pipeline Mk.2', 2, 5, 2, 8, { back: P, front: PO }, { shape: 'attach', color: 0x3f9fd0 });
// Passages : l'arrière et l'avant sont les deux côtés. Côté non raccordé : la ligne continue hors du plan.
const wallNote = "À poser sur un mur. Point d'arrivée ou de départ d'une ligne, sans conteneur.";
const floorNote = "À poser sur une fondation : la ligne vient de l'étage du dessous, ou y descend. Dimensions approximatives.";
add(c, 'wall-belt', 'Trou mural pour convoyeur', 2, 1, 2, 0, { back: B, front: BO }, { note: wallNote });
add(c, 'wall-pipe', 'Trou mural pour pipeline', 2, 1, 3, 0, { back: PX, front: PX }, { note: wallNote, color: 0x4f7fc0 });
add(c, 'floor-belt', 'Passage de sol pour convoyeurs verticaux', 2, 2, 2, 0, { back: B, front: BO }, { note: floorNote });
add(c, 'floor-pipe', 'Passage de sol pour pipelines', 2, 2, 3, 0, { back: PX, front: PX }, { note: floorNote, color: 0x4f7fc0 });
for (const d of defs.slice(-4)) for (const p of d.ports) p.z = (p.dz * d.l) / 2;
add(c, 'riser', 'Tuyau vertical', 2, 2, 7, 0, {}, {
  shape: 'lift', editable: ['h'], color: 0x4f7fc0, note: 'Tuyau montant ou descendant, à travers un passage de sol. Un liquide qui monte de plus de 10 m au-dessus de la machine d\'origine demande une pompe : elle se fixe sur ce tuyau.',
});

c = 'Stockage';
add(c, 'container', 'Conteneur', 5, 11, 4, 0, { back: B, front: BO }, { note: '24 emplacements, empilable.' });
add(c, 'container2', 'Conteneur industriel', 5, 11, 8, 0, {}, { note: '48 emplacements, empilable.' });
for (const y of [PORT_Y, PORT_Y + 4]) defs[defs.length - 1].ports.push(
  { m: 'belt', f: 'in', x: 0, y, z: -4, dx: 0, dz: -1 }, { m: 'belt', f: 'out', x: 0, y, z: 4, dx: 0, dz: 1 });
add(c, 'depot', 'Relais du dépôt dimensionnel', 5, 10, 4.25, 0, { back: B });
add(c, 'box', 'Coffre individuel', 2, 1, 1);
add(c, 'buffer', 'Réservoir', 6, 6, 8, 0, { back: PX, front: PX }, { shape: 'tank', note: '400 m³' });
add(c, 'buffer2', 'Réservoir industriel', 14, 14, 12, 0, { back: PX, front: PX }, { shape: 'tank', note: '2400 m³' });

c = 'Extraction';
add(c, 'miner1', 'Foreuse Mk.1', 6, 14, 18, 5, { front: BO }, { shape: 'tower' });
add(c, 'miner2', 'Foreuse Mk.2', 6, 14, 18, 15, { front: BO }, { shape: 'tower' });
add(c, 'miner3', 'Foreuse Mk.3', 6, 14, 18, 45, { front: BO }, { shape: 'tower' });
add(c, 'water', 'Pompe à eau', 20, 19.5, 26, 20, { front: PO }, { shape: 'tower' });
add(c, 'oil', 'Puit de pétrole', 8, 14, 20, 40, { front: PO }, { shape: 'tower' });
add(c, 'well', 'Pressuriseur de puits de ressources', 20, 20, 23, 150, {}, { shape: 'tower' });
add(c, 'well-ext', 'Extracteur de puits de ressources', 4, 4, 5, 0, { front: PO });

c = 'Énergie';
add(c, 'biomass', 'Brûleur de biomasse', 8, 8, 10, -30, { back: B });
add(c, 'coal', 'Générateur à charbon', 10, 26, 36, -75, { back: `${B} ${P}` }, { shape: 'tower' });
add(c, 'fuel', 'Générateur à carburant', 20, 20, 27, -250, { back: P }, { shape: 'tower' });
add(c, 'nuclear', 'Centrale nucléaire', 36, 43, 39, -2500, { back: `${B} ${P} ${BO}` }, { shape: 'tower' });
add(c, 'geothermal', 'Générateur géothermique', 19, 20, 34, -200, {}, { shape: 'tower', note: 'Production variable : 200 MW en moyenne sur un geyser normal.' });
add(c, 'augmenter', 'Accélérateur extraterrestre', 28, 28, 28, -500, { back: B }, { shape: 'tower' });
add(c, 'battery', 'Onduleur', 6, 6, 12);
add(c, 'pole1', 'Poteau électrique Mk.1', 0.8, 0.8, 7, 0, {}, { shape: 'pole', note: '4 connexions' });
add(c, 'pole2', 'Poteau électrique Mk.2', 0.8, 0.8, 8, 0, {}, { shape: 'pole', note: '7 connexions' });
add(c, 'pole3', 'Poteau électrique Mk.3', 0.8, 0.8, 9, 0, {}, { shape: 'pole', note: '10 connexions' });
add(c, 'ptower', 'Pylône électrique', 14, 12, 30, 0, {}, { shape: 'pole' });

c = 'Transport';
add(c, 'truck', 'Station pour camions', 17, 15, 10.2, 20, { front: `${B} ${B} ${BO} ${BO} ${B}` });
add(c, 'truck-fluid', 'Station pour camions-citernes', 17, 15, 10.2, 20, { front: `${P} ${P} ${PO} ${PO} ${B}` });
add(c, 'drone', 'Héliport', 24, 24, 15, 100, { front: `${B} ${B} ${BO}` });
add(c, 'train', 'Gare ferroviaire', 34, 16, 20, 50);
add(c, 'freight', 'Plateforme de chargement', 34, 16, 20, 50, { right: `${B} ${BO} ${B} ${BO}` });
add(c, 'freight-fluid', 'Plateforme de chargement de fluide', 34, 16, 20, 50, { right: `${P} ${PO} ${P} ${PO}` });

c = 'Structure';
for (const t of [1, 2, 4]) add(c, `foundation${t}`, `Fondation 8 × 8 × ${t}`, 8, 8, t, 0, {}, { shape: 'slab', color: 0x4b525e, note: 'Le dessus est aligné sur le niveau courant. Glisser pour remplir une zone.' });
for (const t of [1, 2, 4]) add(c, `ramp${t}`, `Rampe 8 × 8 × ${t}`, 8, 8, t, 0, {}, { shape: 'ramp' });
add(c, 'wall', 'Mur 8 × 4', 8, 1, 4, 0, {}, { shape: 'wall' });
add(c, 'pillar', 'Pilier 4 × 4', 4, 4, 4, 0, {}, { shape: 'wall', editable: ['h'] });

c = 'Spécial';
add(c, 'zone', 'Bloc personnalisé', 8, 8, 4, 0, {}, { shape: 'zone', editable: ['w', 'l', 'h'], note: 'Dimensions libres, pour réserver un espace ou représenter un élément absent du catalogue.' });
add(c, 'sink', 'Broyeur A.W.E.S.O.M.E.', 16, 13, 24, 30, { back: B }, { shape: 'tower' });
add(c, 'shop', 'Boutique A.W.E.S.O.M.E.', 4, 6, 5);
add(c, 'hub', 'Le H.U.B.', 14, 26, 28, 0, {}, { shape: 'tower' });
add(c, 'mam', 'M.A.M.', 5, 9, 6);
add(c, 'bench', 'Établi', 6, 3, 3);
add(c, 'workshop', "Atelier d'équipement", 10, 7, 5);
add(c, 'elevator', 'Ascenseur orbital', 48, 54, 118, 0, { front: `${B} ${B} ${B}`, back: `${B} ${B} ${B}` }, { shape: 'tower' });
add(c, 'radar', 'Tour radar', 10, 10, 118, 30, {}, { shape: 'pole' });

/**
 * [x, z, hauteur] par connecteur, dans l'ordre des `ports`, par rapport au centre de l'emprise.
 * Les bâtiments dont les entrées sont côté +Y dans le jeu sont tournés de 180° pour garder les entrées à l'arrière.
 */
const MEASURED = new Map<string, readonly (readonly [number, number, number?])[]>([
  ['smelter', [[0, -3], [0, 2]]],
  ['foundry', [[-2, -2.5], [2, -2.5], [-2, 2.5]]],
  ['constructor', [[0, -3], [0, 3]]],
  ['assembler', [[-2, -5.5], [2, -5.5], [0, 5.5]]],
  ['refinery', [[-2, -9], [2, -9], [-2, 9], [2, 9]]],
  ['splitter', [[0, -1], [0, 1], [-1, 0], [1, 0]]],
  ['splitter-smart', [[0, -1], [0, 1], [-1, 0], [1, 0]]],
  ['merger', [[0, -1], [-1, 0], [1, 0], [0, 1]]],
  ['container', [[0, -4], [0, 4]]],
  ['container2', [[0, -4], [0, 4], [0, -4, 5], [0, 4, 5]]],
  ['buffer', [[0, -2], [0, 2]]],
  ['buffer2', [[0, -6], [0, 6]]],
  ['miner1', [[0, 6]]], ['miner2', [[0, 6]]],
  ['water', [[0, 8.6, 2.4]]],
  ['oil', [[0, 6.2]]],
  ['coal', [[-2, -11.5], [2, -11.92]]],
  ['fuel', [[0, -8.6]]],
  ['truck', [[-4.5, 4.5], [-0.5, 4.5], [5.5, 4.5], [5.5, 4.5, 3], [-0.5, 4.5, 3]]],
  ['sink', [[2, -5]]],
  ['manufacturer', [[-6, -7.75], [-2, -7.75], [2, -7.75], [6, -7.75], [0, 9]]],
  ['packager', [[0, -3], [0, -3.8, 3.75], [0, 3], [0, 3.5, 3.75]]],
  ['blender', [[-6, -7], [-2, -7], [2, -7], [6, -7], [-2, 7], [-6, 7.4]]],
  // Emprise de 27 m dans le jeu, 24 m ici : décalé de 1,1 m vers l'arrière pour que chaque connecteur reste à l'intérieur.
  ['accelerator', [[2.5, -10.6], [6.5, -10.6], [-1.5, -11.5], [4.5, 11.5]]],
  ['converter', [[-2, -6.8], [2, -6.8], [2, 6.6], [-2, 7]]],
  ['quantum', [[-6, -19], [-2, -22.6], [2, -22.6], [6, -18.9], [-2, 23], [2, 23.6]]],
  ['splitter-prog', [[0, -1], [0, 1], [-1, 0], [1, 0]]],
  ['junction', [[0, -1], [0, 1], [-1, 0], [1, 0]]],
  ['pump1', [[0, -1.72], [0, 1.73]]], ['pump2', [[0, -2], [0, 2]]],
  ['depot', [[0, -3.9]]],
  ['miner3', [[0, 6]]],
  ['well-ext', [[0, 1, 3.75]]],
  ['biomass', [[0, -3]]],
  ['nuclear', [[2, -19.88], [0, -20.65, 5.75], [-2, -19.88]]],
  ['augmenter', [[0, -9.1]]],
  ['truck-fluid', [[-0.5, 4.55, 1.8], [-0.5, 4.55, 3.8], [5.5, 4.55, 1.8], [5.5, 4.55, 3.8], [-4.5, 4.55]]],
  ['drone', [[-7, 12], [5, 12], [9, 12]]],
  ['freight', [[16, 3], [16, -3], [16, 3, 5], [16, -3, 5]]],
  ['freight-fluid', [[16, 3], [16, -3], [16, 3, 5.75], [16, -3, 5.75]]],
  ['elevator', [[9.75, 20], [12.75, 20], [15.75, 20], [9.75, -20], [12.75, -20], [15.75, -20]]],
]);
for (const d of defs) {
  const at = MEASURED.get(d.id);
  if (!at) continue;
  if (at.length !== d.ports.length) throw new Error(`Connecteurs incohérents : ${d.id}`);
  d.measured = true;
  at.forEach(([x, z, y], i) => { Object.assign(d.ports[i], { x, z }); if (y) d.ports[i].y = y; });
}
/** Distance entre un connecteur et la face par laquelle la ligne sort. */
export const insetOf = (p: Port, w: number, l: number) => (p.dx ? w / 2 - Math.abs(p.x) : l / 2 - Math.abs(p.z));

export const BUILDINGS: ReadonlyMap<string, BuildingDef> = new Map(defs.map((d) => [d.id, d]));

const beltColors = [0x8b9099, 0x5f9ed1, 0x64b06a, 0xd9a53c, 0xc9605a, 0xa877d6];
const lineDefs: LineDef[] = [
  ...[60, 120, 270, 480, 780, 1200].map((rate, i): LineDef => ({
    id: `belt${i + 1}`, name: `Convoyeur Mk.${i + 1}`, cat: 'Lignes', kind: 'belt', color: beltColors[i], rate,
  })),
  { id: 'pipe1', name: 'Tuyau Mk.1', cat: 'Lignes', kind: 'pipe', color: 0xd98b4a, rate: 300 },
  { id: 'pipe2', name: 'Tuyau Mk.2', cat: 'Lignes', kind: 'pipe', color: 0x4ab3c9, rate: 600 },
  { id: 'hyper', name: 'Hypertube', cat: 'Lignes', kind: 'hyper', color: 0x9fc7e8 },
  { id: 'power', name: 'Ligne électrique', cat: 'Lignes', kind: 'power', color: 0xf0d060 },
  { id: 'rail', name: 'Voie ferrée', cat: 'Lignes', kind: 'rail', color: 0x9a8f86 },
];
export const LINES: ReadonlyMap<string, LineDef> = new Map(lineDefs.map((d) => [d.id, d]));
