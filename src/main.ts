import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import './style.css';
import { analyseFlow, fittingLine } from './flow.ts';
import { areaOf, footprint } from './compact.ts';
import { defaultChoice, EXTERNAL, generate, makersOf, planChain, tally, targets, type Options } from './generate.ts';
import { outline, recipeFor } from './factory.ts';
import { answerJob, isIngot, sizesOf, type Job, type Origin, type Size, type Standard } from './standard.ts';
import { areaOfLine, describe, floorName, handmade, isError, madeBy as madeByLine, newFactory, newLine, suppliersOf, turnFactory, type Change, type Outcome, type Reply } from './workshop.ts';
import { collected, demandOn, floorY, isLift, ownerOf, stockName, type Owner } from './links.ts';
import { attach, loadsOf, newStock, SIDE_NAMES, supplyOf, useOf } from './stocks.ts';
import FactoryWorker from './factory.worker.ts?worker&inline';
import { canSupply, goodName, GOODS, hasPurity, MAX_CLOCK, powerOf, PUMPS, PURITIES, shardsFor, recipeOf, RECIPES, recipesFor, recipeTitle, STATIONS, suppliesFluid, type Recipe } from './recipes.ts';
import { BUILDINGS, CATEGORIES, FOUNDATION, insetOf, LINES, PIPE_Y, PORT_Y } from './catalog.ts';
import * as M from './model.ts';
import type { Clip, End, Factory, Item, Line, Plan, Production, V3 } from './model.ts';
import { hasAssets, loadAssets } from './assets.ts';
import { DESIGNERS, fileName, frameBox, makeBlueprint, packBlueprint, zoneOf, type Designer, type Zone } from './blueprint.ts';
import { buildItem, buildLine, centerOf, dispose, RADIUS, setAssets, shortName, type State } from './view.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const nf = (n: number, d = 1) => n.toLocaleString('fr-FR', { maximumFractionDigits: d });

/* ================= Projets et historique ================= */

const INDEX = 'sfp:index', CURRENT = 'sfp:current', key = (id: string) => `sfp:plan:${id}`;
let index: Record<string, string> = {};
let projectId = '';
let plan: Plan = M.emptyPlan();
let analysis = M.analyse(plan);
let flow = analyseFlow(plan);
let undoStack: string[] = [], redoStack: string[] = [];
let saved = JSON.stringify(plan);
const selection = new Set<string>();

/** Une autre fenêtre a pris la main : celle-ci ne doit plus rien enregistrer. */
let paused = false;
function store() {
  if (paused) return;
  try {
    index[projectId] = plan.name;
    localStorage.setItem(key(projectId), JSON.stringify(plan));
    localStorage.setItem(INDEX, JSON.stringify(index));
    localStorage.setItem(CURRENT, projectId);
  } catch { toast('Sauvegarde automatique impossible : pensez à exporter votre usine.'); }
}

/** Valide la modification en cours : historique, sauvegarde, rafraîchissement. */
function commit() {
  const now = JSON.stringify(plan);
  if (now !== saved) {
    undoStack.push(saved); if (undoStack.length > 100) undoStack.shift();
    redoStack = []; saved = now; store();
  }
  refresh();
}
function travel(from: string[], to: string[]) {
  const s = from.pop();
  if (!s) return;
  to.push(saved); saved = s; plan = JSON.parse(s); store(); refresh();
}
function open(id: string, p: Plan) {
  projectId = id; plan = p; saved = JSON.stringify(plan); undoStack = []; redoStack = [];
  selection.clear(); storey = null; setTool({ k: 'select' }); store(); refresh(); fit();
}
function loadStored(id: string): Plan | null {
  try { return M.parsePlan(localStorage.getItem(key(id)) ?? ''); } catch { return null; }
}

/* ================= Scène ================= */

const canvas = $<HTMLCanvasElement>('canvas'), stage = $('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x20242b);
scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7280, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(60, 140, 90); scene.add(sun);

const cam3 = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
const cam2 = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
cam2.up.set(0, 0, -1);
cam3.position.set(50, 60, 80); cam2.position.set(0, 2000, 0);
const ctl3 = new OrbitControls(cam3, canvas), ctl2 = new OrbitControls(cam2, canvas);
for (const c of [ctl2, ctl3]) {
  c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: c === ctl2 ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE };
  c.zoomToCursor = true; c.addEventListener('change', () => { moveGrid(); draw(); });
}
ctl2.enableRotate = false; ctl2.minZoom = 0.05; ctl2.maxZoom = 20;
ctl3.maxPolarAngle = Math.PI * 0.495; ctl3.maxDistance = 1500;
let mode: 2 | 3 = 2;
const cam = () => (mode === 2 ? cam2 : cam3), ctl = () => (mode === 2 ? ctl2 : ctl3);

const minor = new THREE.GridHelper(400, 400, 0x6b7585, 0x6b7585), major = new THREE.GridHelper(1600, 200, 0x6b7585, 0x5a6474);
for (const [g, o] of [[minor, 0.35], [major, 0.8]] as const) Object.assign(g.material, { transparent: true, opacity: o, depthWrite: false });
const grids = new THREE.Group(); grids.add(minor, major); minor.position.y = -0.01; scene.add(grids);
const world = new THREE.Group(), ghosts = new THREE.Group();
scene.add(world, ghosts);

function moveGrid() {
  const t = ctl().target, s = (v: number) => Math.round(v / 8) * 8;
  grids.position.set(s(t.x), level + 0.02, s(t.z));
  minor.visible = mode === 2 ? cam2.zoom > 0.6 : cam3.position.distanceTo(t) < 160;
}
let pending = false;
function draw() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; renderer.render(scene, cam()); });
}
/** Demi-hauteur visible en 2D pour un zoom de 1. */
const HALF = 60;
function resize() {
  const w = stage.clientWidth || 1, h = stage.clientHeight || 1;
  renderer.setSize(w, h, false);
  cam3.aspect = w / h; cam3.updateProjectionMatrix();
  cam2.left = (-HALF * w) / h; cam2.right = (HALF * w) / h; cam2.top = HALF; cam2.bottom = -HALF; cam2.updateProjectionMatrix();
  draw();
}
new ResizeObserver(resize).observe(stage);

function setMode(m: 2 | 3) {
  if (m !== mode) {
    const from = ctl().target.clone();
    mode = m;
    if (m === 2) { ctl2.target.set(from.x, 0, from.z); cam2.position.set(from.x, 2000, from.z); }
    else { const d = from.sub(ctl3.target); d.y = 0; ctl3.target.add(d); cam3.position.add(d); }
  }
  ctl2.enabled = mode === 2; ctl3.enabled = mode === 3;
  $('v2').classList.toggle('on', mode === 2); $('v3').classList.toggle('on', mode === 3);
  ctl().update(); moveGrid(); draw();
}

function boxesOf(ids?: Set<string>) {
  const items = Object.values(plan.items).filter((i) => !ids || ids.has(i.id)).map(M.boxOf);
  for (const [id, path] of Object.entries(analysis.paths)) if (!ids || ids.has(id))
    for (const p of path) items.push({ x0: p[0] - 1, x1: p[0] + 1, y0: p[1] - 0.2, y1: p[1] + 0.2, z0: p[2] - 1, z1: p[2] + 1 });
  return items;
}
function fit(ids?: Set<string>) {
  const b = M.union(boxesOf(ids?.size ? ids : undefined)) ?? { x0: -24, x1: 24, y0: 0, y1: 0, z0: -24, z1: 24 };
  const c = new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
  const w = b.x1 - b.x0 + 8, d = b.z1 - b.z0 + 8, aspect = (stage.clientWidth || 1) / (stage.clientHeight || 1);
  ctl2.target.set(c.x, 0, c.z); cam2.position.set(c.x, 2000, c.z);
  cam2.zoom = Math.min(8, (2 * HALF) / Math.max(d, w / aspect)); cam2.updateProjectionMatrix();
  const dist = Math.max(30, Math.hypot(w, d, b.y1 - b.y0) * (aspect < 1 ? 1.2 / aspect : 1.2));
  ctl3.target.copy(c); cam3.position.copy(c).add(new THREE.Vector3(0.5, 0.65, 0.75).normalize().multiplyScalar(dist));
  ctl2.update(); ctl3.update(); moveGrid(); draw();
}

/* ================= Synchronisation du rendu ================= */

const objects = new Map<string, { key: string; obj: THREE.Object3D }>();
/** Étage affiché seul ; null : tous. */
let storey: number | null = null;
let level = 0, grid = 1, hideAbove = false, showFlow = true, textured = false;

/** Étiquette d'une machine : ce qu'elle produit et son rendement. */
function itemCaption(it: Item): [string, string] | undefined {
  const r = recipeOf(it), name = shortName(M.defOf(it).name);
  if (r) return [it.label || goodName(recipeTitleId(r)), `${name} · ${Math.floor((flow.machines[it.id]?.eff ?? 0) * 100 + 0.01)} %`];
  return it.src ? [it.label || goodName(it.src.g), `${name} · ${nf(it.src.q)}/min`] : undefined;
}
const recipeTitleId = (r: Recipe) => (r.out.length && !r.id.startsWith('burn_') ? r.out : r.in)[0][0];
function lineCaption(l: Line): [string, string] | undefined {
  const f = flow.lines[l.id];
  if (!showFlow || !f || f.total < 0.01) return undefined;
  const goods = [...f.goods.keys()];
  return [goods.length === 1 ? goodName(goods[0]) : `${goods.length} objets`, `${nf(f.total)} / ${nf(f.cap)}`];
}

/** Limites du terrain de l'usine, à chaque étage. */
const border = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xfa9549 }));
border.frustumCulled = false; scene.add(border);
function drawBorder() {
  const s = plan.factory;
  border.visible = !!s;
  if (!s) return;
  const x = s.x + s.w * FOUNDATION, z = s.z + s.l * FOUNDATION, corners = [[s.x, s.z], [x, s.z], [x, z], [s.x, z]];
  // Nouvelle géométrie : le nombre d'étages peut changer.
  border.geometry.dispose();
  border.geometry = new THREE.BufferGeometry().setFromPoints(Array.from({ length: s.floors }, (_, i) => i).filter((i) => storey === null || i === storey)
    .flatMap((i) => corners.flatMap((c, k) => [c, corners[(k + 1) % 4]].map(([a, b]) => new THREE.Vector3(a, floorY(s, i) + 0.05, b)))));
}

function sync(moving = false) {
  analysis = M.analyse(plan);
  // Un déplacement ne change pas les raccordements : les débits restent valables.
  if (!moving) flow = analyseFlow(plan);
  const seen = new Set<string>();
  const f = plan.factory;
  if (storey !== null && (!f || storey >= f.floors)) storey = null;
  const [bottom, ceiling] = f && storey !== null ? [storey ? floorY(f, storey) : -Infinity, storey < f.floors - 1 ? floorY(f, storey + 1) : Infinity] : [-Infinity, Infinity];
  const put = (id: string, k: string, y: number, top: number, make: (s: State) => THREE.Object3D) => {
    const state: State = selection.has(id) ? 'selected' : analysis.bad.has(id) || flow.saturated.has(id) ? 'bad' : 'normal';
    let o = objects.get(id);
    seen.add(id);
    k += state + textured;
    if (o?.key !== k) {
      if (o) dispose(o.obj);
      objects.set(id, (o = { key: k, obj: make(state) }));
      o.obj.userData.id = id; world.add(o.obj);
    }
    o.obj.visible = (!hideAbove || y <= level + 0.01) && y < ceiling - 0.01 && top >= bottom - 0.01;
    return o.obj;
  };
  for (const it of Object.values(plan.items)) {
    const c = itemCaption(it);
    put(it.id, JSON.stringify([it.t, it.r, it.w, it.l, it.h, it.label, it.down, it.turnIn, it.turnOut, it.pump, c]), it.y, isLift(it) ? it.y + M.dims(it).h - 1 : it.y, (s) => buildItem(it, s, c)).position.set(it.x, it.y, it.z);
  }
  for (const l of Object.values(plan.lines)) {
    const p = analysis.paths[l.id], c = lineCaption(l);
    put(l.id, l.t + JSON.stringify([p, c]), Math.min(...p.map((k) => k[1])) - baseY(l.t), Math.max(...p.map((k) => k[1])) - baseY(l.t), (s) => buildLine(l.t, p, s, c));
  }
  for (const [id, o] of objects) if (!seen.has(id)) { dispose(o.obj); objects.delete(id); }
  drawBorder(); draw();
}
function refresh() {
  for (const id of selection) if (!plan.items[id] && !plan.lines[id]) selection.delete(id);
  sync(); panels();
}

/* ================= Pointage ================= */

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), mouse = { x: 0, y: 0, inside: false };
function aim() {
  ndc.set((mouse.x / stage.clientWidth) * 2 - 1, 1 - (mouse.y / stage.clientHeight) * 2);
  ray.setFromCamera(ndc, cam());
}
function ground(y: number): THREE.Vector3 | null {
  aim();
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3());
}
function pick(filter: (id: string) => boolean = () => true): string | null {
  aim();
  for (const h of ray.intersectObjects(world.children, true)) {
    if (!(h.object as THREE.Mesh).isMesh) continue;
    let o: THREE.Object3D | null = h.object;
    while (o && !o.userData.id) o = o.parent;
    if (o?.visible && filter(o.userData.id)) return o.userData.id;
  }
  return null;
}
function toScreen(v: THREE.Vector3) {
  const p = v.clone().project(cam());
  return { x: ((p.x + 1) / 2) * stage.clientWidth, y: ((1 - p.y) / 2) * stage.clientHeight, ok: p.z < 1 };
}
const shown = (id: string) => objects.get(id)?.obj.visible ?? false;

/** Poteau le plus proche du curseur : trop fin pour être visé au pixel près. */
function nearPole(px: number, exclude?: string): string | null {
  let best: string | null = null;
  for (const it of Object.values(plan.items)) {
    if (M.defOf(it).shape !== 'pole' || it.id === exclude || !shown(it.id)) continue;
    const a = toScreen(new THREE.Vector3(it.x, it.y, it.z)), b = toScreen(new THREE.Vector3(it.x, M.boxOf(it).y1, it.z));
    if (!a.ok || !b.ok) continue;
    const vx = b.x - a.x, vy = b.y - a.y, len = vx * vx + vy * vy;
    const t = len ? Math.max(0, Math.min(1, ((mouse.x - a.x) * vx + (mouse.y - a.y) * vy) / len)) : 0;
    const d = Math.hypot(a.x + vx * t - mouse.x, a.y + vy * t - mouse.y);
    if (d < px) { px = d; best = it.id; }
  }
  return best;
}

const baseY = (type: string) => (LINES.get(type)!.kind === 'pipe' ? PIPE_Y : PORT_Y);
/** Connecteur compatible le plus proche du curseur. */
function nearPort(kind: 'belt' | 'pipe', exclude: End | null, flow: 'in' | 'out' | null): { b: string; port: number } | null {
  let best: { b: string; port: number } | null = null, score = 22;
  const used = new Set(Object.values(plan.lines).flatMap((l) => [l.a, l.b]).filter(M.isBuildingEnd).map((e) => `${e.b}:${e.port}`));
  if (exclude && M.isBuildingEnd(exclude)) used.add(`${exclude.b}:${exclude.port}`);
  for (const it of Object.values(plan.items)) {
    if (!shown(it.id)) continue;
    M.portsOf(it).forEach((p, i) => {
      if (p.m !== kind || used.has(`${it.id}:${i}`) || (flow && p.f !== 'io' && p.f !== flow)) return;
      const w = M.portFace(it, i), s = toScreen(new THREE.Vector3(...w));
      const d = Math.hypot(s.x - mouse.x, s.y - mouse.y) + Math.min(6, Math.abs(w[1] - level - PORT_Y) / 2);
      if (s.ok && d < score) { score = d; best = { b: it.id, port: i }; }
    });
  }
  return best;
}

/* ================= Outils ================= */

type Tool =
  | { k: 'select' }
  | { k: 'place'; clip: Clip; r: number; single: boolean }
  | { k: 'line'; t: string; a: End | null; pts: V3[] }
  | { k: 'frame'; mk: Designer };
let tool: Tool = { k: 'select' };
let clipboard: Clip | null = null;

function setTool(t: Tool) {
  tool = t; clearGhosts(); draw();
  if (mouse.inside) preview();
  const id = t.k === 'line' ? t.t : t.k === 'place' && t.single ? t.clip.items[0].t : '';
  document.querySelectorAll<HTMLElement>('#palette button').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  canvas.style.cursor = t.k === 'select' ? 'default' : 'crosshair';
  hint();
}
function hint() {
  $('hint').textContent = tool.k === 'place'
    ? `Clic : poser${tool.single && M.isSlab(tool.clip.items[0]) ? ' (glisser : remplir une zone)' : ''} · R : pivoter · Échap : terminer`
    : tool.k === 'line'
      ? tool.a ? 'Clic sur un connecteur : terminer · Clic sur la grille : point de passage · Entrée : finir ici · Échap : annuler'
        : LINES.get(tool.t)!.kind === 'power' ? 'Cliquez sur un poteau ou un bâtiment' : 'Cliquez sur un connecteur ou sur la grille pour commencer'
    : tool.k === 'frame'
      ? `Blueprint ${DESIGNERS[tool.mk].name} · Clic : choisir cette zone · Rouge : dépasse, non pris · Échap : annuler`
      : `Clic ou glisser : sélectionner, déplacer · Clic droit : actions, ou glisser pour ${mode === 2 ? 'déplacer' : 'tourner'} la vue · Molette : zoom · R : pivoter · Suppr : supprimer`;
}
function chooseType(id: string, like?: Item) {
  if (LINES.has(id)) setTool({ k: 'line', t: id, a: null, pts: [] });
  else setTool({ k: 'place', single: true, r: tool.k === 'place' && tool.single ? tool.r : 0, clip: { items: [{ ...like, id: 'g', t: id, x: 0, y: 0, z: 0, r: 0 }], lines: [] } });
}

/** Poser d'autres éléments identiques à celui-ci. */
function chooseLike(id: string) { const o = plan.items[id] ?? plan.lines[id]; if (o) chooseType(o.t, structuredClone(plan.items[id])); }

const snapTo = (v: number, s: number, o = 0) => Math.round((v - o) / s) * s + o;
const cell = (v: number) => Math.floor(v / FOUNDATION) * FOUNDATION + FOUNDATION / 2;
const eightGrid = (it: Item) => ['slab', 'ramp'].includes(M.defOf(it).shape);
const stepFor = (items: Item[]) => (items.some(eightGrid) ? FOUNDATION : grid);

/** Position aimantée : dalles sur la trame de 8 m, murs centrés sur une travée, reste sur la grille. */
function snapItem(it: Item, r: number, x: number, z: number): [number, number] {
  if (eightGrid(it)) return [cell(x), cell(z)];
  if (it.t === 'wall') return r % 2 ? [snapTo(x, grid), cell(z)] : [cell(x), snapTo(z, grid)];
  return [snapTo(x, grid), snapTo(z, grid)];
}
function placed(t: Extract<Tool, { k: 'place' }>, g: THREE.Vector3): Clip {
  if (t.single) {
    const it = t.clip.items[0], [x, z] = snapItem(it, t.r, g.x, g.z);
    return { items: [{ ...it, x, y: level, z, r: t.r }], lines: [] };
  }
  const s = stepFor(t.clip.items);
  return M.transform(t.clip, t.r, 0, 0, snapTo(g.x, s), level, snapTo(g.z, s));
}

function clearGhosts() { for (const o of [...ghosts.children]) dispose(o); }
let paint: { x: number; z: number } | null = null;
let ghostClip: Clip | null = null;

function paintClip(from: { x: number; z: number }, g: THREE.Vector3, it: Item): Clip {
  const bx = cell(g.x), bz = cell(g.z), items: Item[] = [];
  const taken = new Set(Object.values(plan.items).filter((i) => M.isSlab(i) && i.y === level).map((i) => `${i.x},${i.z}`));
  for (let x = Math.min(from.x, bx); x <= Math.max(from.x, bx); x += FOUNDATION)
    for (let z = Math.min(from.z, bz); z <= Math.max(from.z, bz) && items.length < 2500; z += FOUNDATION)
      if (!taken.has(`${x},${z}`)) items.push({ ...it, id: M.uid(), x, y: level, z, r: 0 });
  return { items, lines: [] };
}

/** Convertit une ligne commencée par son arrivée en ligne orientée source → destination. */
function oriented(t: string, a: End, pts: V3[], b: End): Omit<Line, 'id'> {
  const flow = (e: End) => (M.isBuildingEnd(e) && e.port >= 0 ? M.portsOf(plan.items[e.b])[e.port].f : null);
  return flow(a) === 'in' || (flow(b) === 'out' && flow(a) !== 'out') ? { t, a: b, b: a, pts: [...pts].reverse() } : { t, a, b, pts };
}
function lineTarget(t: Extract<Tool, { k: 'line' }>): End | null {
  const kind = LINES.get(t.t)!.kind;
  if (kind === 'power') {
    const from = t.a && M.isBuildingEnd(t.a) ? t.a.b : undefined;
    const id = nearPole(22, from) ?? pick((i) => !!plan.items[i] && !M.isSlab(plan.items[i]));
    if (id) return id === from ? null : { b: id, port: -1 };
  }
  if (kind === 'belt' || kind === 'pipe') {
    const f = t.a && M.isBuildingEnd(t.a) ? M.portsOf(plan.items[t.a.b])[t.a.port].f : null;
    const p = nearPort(kind, t.a, f === 'in' ? 'out' : f === 'out' ? 'in' : null);
    if (p) return p;
  }
  const y = level + (kind === 'rail' ? 0.2 : baseY(t.t)), g = ground(y);
  return g && { p: [snapTo(g.x, grid), y, snapTo(g.z, grid)] };
}

function preview() {
  clearGhosts();
  const g = ground(level);
  $('coords').textContent = g ? `X ${nf(g.x, 0)} · Z ${nf(g.z, 0)} m` : '';
  if (tool.k === 'place' && g) {
    ghostClip = paint ? paintClip(paint, g, tool.clip.items[0]) : placed(tool, g);
    const existing = Object.values(plan.items).filter((i) => shown(i.id)).map((i) => ({ slab: M.isSlab(i), lift: isLift(i), box: M.boxOf(i) }));
    for (const it of ghostClip.items) {
      const b = M.boxOf(it), slab = M.isSlab(it), lift = isLift(it);
      const hit = existing.some((e) => !(e.slab && lift) && !(slab && e.lift) && M.overlap(e.box, b));
      ghosts.add(buildItem(it, hit ? 'ghostBad' : 'ghost'));
    }
    if (ghostClip.lines.length) {
      const tmp = { ...M.emptyPlan(), items: Object.fromEntries(ghostClip.items.map((i) => [i.id, i])) };
      const obs = ghostClip.items.filter((i) => !M.isSlab(i)).map(M.boxOf);
      for (const l of ghostClip.lines) ghosts.add(buildLine(l.t, M.route(tmp, l, obs), 'ghost'));
    }
    if (paint) $('coords').textContent = `${ghostClip.items.length} fondation(s)`;
  } else if (tool.k === 'frame' && g) drawFrame(tool.mk, g);
  else if (tool.k === 'line') {
    const e = lineTarget(tool);
    if (e) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(M.isBuildingEnd(e) ? 0.9 : 0.4), new THREE.MeshBasicMaterial({ color: M.isBuildingEnd(e) ? 0xffd75e : 0xffffff, depthTest: false, transparent: true, opacity: 0.8 }));
      dot.position.set(...M.endPos(plan, e).p); dot.renderOrder = 9; ghosts.add(dot);
      if (tool.a) {
        const l = oriented(tool.t, tool.a, tool.pts, e);
        const path = M.route(plan, l, Object.values(plan.items).filter((i) => !M.isSlab(i)).map(M.boxOf));
        ghosts.add(buildLine(tool.t, path, 'ghost'));
        $('coords').textContent = `Longueur : ${nf(M.pathLength(M.smooth(path, RADIUS[LINES.get(tool.t)!.kind])))} m`;
      }
    }
  }
  draw();
}

/** Zone sous le curseur, comme elle sera enregistrée. */
let zone: Zone | null = null;
function drawFrame(mk: Designer, g: THREE.Vector3) {
  const half = (DESIGNERS[mk].n * FOUNDATION) / 2;
  zone = zoneOf(plan, analysis.paths, frameBox(mk, snapTo(g.x - half, grid), level, snapTo(g.z - half, grid)), shown);
  const cage = (b: M.Box, color: number, fill = 0) => {
    const box = new THREE.BoxGeometry(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0), o = new THREE.Group();
    o.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })));
    if (fill) o.add(new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fill, depthWrite: false }))); else box.dispose();
    o.position.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2); o.renderOrder = 9; ghosts.add(o);
  };
  cage(zone.frame, 0xfa9549, 0.08);
  for (const id of zone.cut.slice(0, 200)) for (const b of plan.items[id] ? [M.boxOf(plan.items[id])] : LINES.get(plan.lines[id].t)!.kind === 'power' ? [] : M.lineBoxes(analysis.paths[id])) cage(b, 0xff5a4f);
  const n = zone.items.length, l = zone.lines.length, c = zone.cut.length;
  $('coords').textContent = `${n} élément${n > 1 ? 's' : ''}, ${l} ligne${l > 1 ? 's' : ''}${c ? ` · ${c} dépasse${c > 1 ? 'nt' : ''}` : ''}`;
}

function finishLine(b: End) {
  if (tool.k !== 'line' || !tool.a) return;
  if (M.distance(M.endPos(plan, tool.a).p, M.endPos(plan, b).p) < 0.1 && !tool.pts.length) return;
  const id = M.uid();
  plan.lines[id] = { id, ...oriented(tool.t, tool.a, tool.pts, b) };
  // Une ligne électrique s'enchaîne de poteau en poteau.
  const chain = LINES.get(tool.t)!.kind === 'power' && M.isBuildingEnd(b);
  commit();
  setTool({ k: 'line', t: tool.t, a: chain ? b : null, pts: [] });
}

/* ================= Souris ================= */

type Drag =
  | { k: 'move'; y: number; from: THREE.Vector3; clip: Clip; step: number; moved: boolean; clickId: string }
  | { k: 'box'; x: number; y: number; add: boolean; clickId: string | null; moved: boolean };
let drag: Drag | null = null;
let rightDown: { x: number; y: number } | null = null;

/** Élément sous le curseur ; un poteau proche passe avant le sol. */
function pointed(): string | null {
  const hit = pick();
  return !hit || (plan.items[hit] && M.isSlab(plan.items[hit])) ? nearPole(9) ?? hit : hit;
}
const track = (e: PointerEvent) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
};

canvas.addEventListener('pointerdown', (e) => {
  track(e);
  (document.activeElement as HTMLElement | null)?.blur();
  if (e.button === 2) rightDown = { x: e.clientX, y: e.clientY };
  if (e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);

  if (tool.k === 'place') {
    preview();
    const g = ground(level);
    if (tool.single && M.isSlab(tool.clip.items[0]) && g) paint = { x: cell(g.x), z: cell(g.z) };
    else if (ghostClip) { M.insert(plan, M.withNewIds(ghostClip)); commit(); preview(); }
    return;
  }
  if (tool.k === 'line') {
    const t = lineTarget(tool);
    if (!t) return;
    if (!tool.a) { tool.a = t; hint(); }
    else if (M.isBuildingEnd(t)) return finishLine(t);
    else tool.pts.push((t as { p: V3 }).p);
    return preview();
  }
  if (tool.k === 'frame') { preview(); return void openBlueprint(tool.mk); }

  const add = e.shiftKey || e.ctrlKey, id = pointed();
  const slab = id && plan.items[id] && M.isSlab(plan.items[id]);
  // Glisser depuis une fondation non sélectionnée trace un cadre de sélection.
  if (!id || add || (slab && !selection.has(id))) { drag = { k: 'box', x: mouse.x, y: mouse.y, add, clickId: id, moved: false }; return; }
  if (!selection.has(id)) { selection.clear(); selection.add(id); refresh(); }
  const y = plan.items[id]?.y ?? analysis.paths[id][0][1], from = ground(y);
  if (!from) return;
  const items = [...selection].map((i) => plan.items[i]).filter(Boolean);
  const lines = M.carriedLines(plan, selection);
  drag = { k: 'move', y, from, clip: structuredClone({ items, lines }), step: stepFor(items), moved: false, clickId: id };
});

canvas.addEventListener('pointermove', (e) => {
  track(e); mouse.inside = true;
  if (!drag) return preview();
  if (drag.k === 'move') {
    const g = ground(drag.y);
    if (!g) return;
    const dx = snapTo(g.x - drag.from.x, drag.step), dz = snapTo(g.z - drag.from.z, drag.step);
    if (!drag.moved && !dx && !dz) return;
    drag.moved = true;
    M.insert(plan, M.transform(drag.clip, 0, 0, 0, dx, 0, dz)); sync(true);
    $('coords').textContent = `Déplacement : ${nf(dx)} ; ${nf(dz)} m`;
  } else {
    const w = mouse.x - drag.x, h = mouse.y - drag.y;
    if (Math.hypot(w, h) > 4) drag.moved = true;
    if (!drag.moved) return;
    const m = $('marquee'); m.hidden = false;
    Object.assign(m.style, { left: `${Math.min(mouse.x, drag.x)}px`, top: `${Math.min(mouse.y, drag.y)}px`, width: `${Math.abs(w)}px`, height: `${Math.abs(h)}px` });
  }
});

function endDrag() {
  if (paint) {
    paint = null;
    if (ghostClip?.items.length) { M.insert(plan, M.withNewIds(ghostClip)); commit(); }
    return preview();
  }
  const d = drag; drag = null; $('marquee').hidden = true;
  if (!d) return;
  if (d.k === 'move') {
    if (d.moved) commit();
    else if (selection.size > 1) { selection.clear(); selection.add(d.clickId); refresh(); }
    return;
  }
  if (!d.add) selection.clear();
  if (!d.moved) {
    if (d.clickId) { if (d.add && selection.has(d.clickId)) selection.delete(d.clickId); else selection.add(d.clickId); }
  } else {
    const [x0, x1, y0, y1] = [Math.min(d.x, mouse.x), Math.max(d.x, mouse.x), Math.min(d.y, mouse.y), Math.max(d.y, mouse.y)];
    const inside = (v: THREE.Vector3) => { const s = toScreen(v); return s.ok && s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1; };
    const items = Object.values(plan.items).filter((i) => shown(i.id) && inside(centerOf(i)));
    const lines = Object.values(plan.lines).filter((l) => shown(l.id) && analysis.paths[l.id].every((p) => inside(new THREE.Vector3(...p))));
    // Les fondations ne sont prises que si le cadre ne contient rien d'autre.
    const solid = items.filter((i) => !M.isSlab(i));
    for (const o of solid.length || lines.length ? [...solid, ...lines] : items) selection.add(o.id);
  }
  refresh();
}
canvas.addEventListener('pointerup', (e) => {
  track(e);
  if (e.button === 0) endDrag();
  if (e.button === 2 && rightDown && Math.hypot(e.clientX - rightDown.x, e.clientY - rightDown.y) < 4) {
    // Un outil ou un geste en cours : le clic droit l'annule. Le délai évite que ce même clic referme le menu.
    if (tool.k !== 'select' || drag || paint) escape(); else setTimeout(openContext, 0, e.clientX, e.clientY);
  }
});
canvas.addEventListener('pointercancel', () => {
  if (drag?.k === 'move') { plan = JSON.parse(saved); refresh(); }
  drag = null; paint = null; $('marquee').hidden = true;
});
canvas.addEventListener('pointerleave', () => { if (!drag && !paint) { mouse.inside = false; clearGhosts(); draw(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

/* ================= Actions ================= */

function escape() {
  if (drag?.k === 'move') { plan = JSON.parse(saved); drag = null; refresh(); }
  else if (paint) { paint = null; preview(); }
  else if (tool.k === 'line' && tool.a) setTool({ ...tool, a: null, pts: [] });
  else if (tool.k !== 'select') setTool({ k: 'select' });
  else { selection.clear(); refresh(); }
}
/** Copie de la sélection, recentrée sur une origine compatible avec la trame. */
function copySelection(): Clip | null {
  const clip = M.extract(plan, selection);
  if (!clip.items.length && !clip.lines.length) return null;
  const b = M.union(boxesOf(selection))!, s = stepFor(clip.items);
  const y = Math.min(...clip.items.map((i) => i.y), ...clip.lines.flatMap((l) => analysis.paths[l.id].map((p) => p[1] - baseY(l.t))));
  return M.transform(clip, 0, 0, 0, -snapTo((b.x0 + b.x1) / 2, s), -y, -snapTo((b.z0 + b.z1) / 2, s));
}
const paste = (c: Clip | null) => { if (c) setTool({ k: 'place', clip: structuredClone(c), r: 0, single: false }); };
function rotateSelection() {
  const items = [...selection].map((i) => plan.items[i]).filter(Boolean);
  if (!items.length) return;
  const b = M.union(items.map(M.boxOf))!, s = Math.max(1, stepFor(items));
  const [cx, cz] = items.length === 1 ? [items[0].x, items[0].z] : [snapTo((b.x0 + b.x1) / 2, s), snapTo((b.z0 + b.z1) / 2, s)];
  M.insert(plan, M.transform(structuredClone({ items, lines: M.carriedLines(plan, selection) }), 1, cx, cz, 0, 0, 0));
  commit();
}
function nudge(dx: number, dy: number, dz: number) {
  const items = [...selection].map((i) => plan.items[i]).filter(Boolean);
  const s = stepFor(items);
  M.insert(plan, M.transform({ items, lines: M.carriedLines(plan, selection) }, 0, 0, 0, dx * s, dy, dz * s));
  commit();
}
const copy = () => { clipboard = copySelection(); toast('Sélection copiée'); };
const cut = () => { clipboard = copySelection(); removeSelection(); };
function selectAll() { for (const id of [...Object.keys(plan.items), ...Object.keys(plan.lines)]) if (shown(id)) selection.add(id); refresh(); }
function removeSelection() { M.remove(plan, selection); selection.clear(); commit(); }
function repeat(n: number, axis: string, gap: number) {
  const clip = M.extract(plan, selection);
  const box = M.union(clip.items.map(M.boxOf));
  if (!box || !(n >= 1)) return;
  const size = axis === 'x' ? box.x1 - box.x0 : axis === 'z' ? box.z1 - box.z0 : box.y1 - box.y0, d = size + gap;
  for (let i = 1; i <= Math.min(n, 100); i++) M.insert(plan, M.withNewIds(M.transform(clip, 0, 0, 0, axis === 'x' ? d * i : 0, axis === 'y' ? d * i : 0, axis === 'z' ? d * i : 0)));
  commit();
}
function setLevel(v: number) {
  level = Number.isFinite(v) ? Math.max(-200, Math.min(1000, v)) : 0;
  $<HTMLInputElement>('level').value = String(level); moveGrid(); sync(); if (mouse.inside) preview();
}

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open], .menu:popover-open')) return;
  if ((e.target as HTMLElement).matches('input:not([type=checkbox]), select')) { if (e.key === 'Escape' || e.key === 'Enter') (e.target as HTMLElement).blur(); return; }
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  const run = (f: () => void) => { e.preventDefault(); f(); };
  if (ctrl) {
    if (drag || paint) return;
    if (k === 'z' && !e.shiftKey) run(() => travel(undoStack, redoStack));
    else if (k === 'y' || k === 'z') run(() => travel(redoStack, undoStack));
    else if (k === 'c' && selection.size) run(copy);
    else if (k === 'x' && selection.size) run(cut);
    else if (k === 'v') run(() => paste(clipboard));
    else if (k === 'd') run(() => paste(copySelection()));
    else if (k === 'a') run(selectAll);
    return;
  }
  if (e.key === 'Escape') return run(escape);
  if (drag || paint) return;
  if (k === 'r') run(() => { if (tool.k === 'place') { tool.r = (tool.r + (e.shiftKey ? 3 : 1)) % 4; preview(); } else rotateSelection(); });
  else if ((e.key === 'Delete' || e.key === 'Backspace') && selection.size) run(removeSelection);
  else if (e.key === 'Enter' && tool.k === 'line' && tool.pts.length) run(() => { if (tool.k === 'line') { const p = tool.pts.pop()!; finishLine({ p }); } });
  else if (e.key === 'PageUp') run(() => setLevel(level + (e.shiftKey ? 1 : 4)));
  else if (e.key === 'PageDown') run(() => setLevel(level - (e.shiftKey ? 1 : 4)));
  else if (k === 'f') run(() => fit(selection));
  else if (e.code === 'Digit1' || e.code === 'Numpad1') run(() => { setMode(2); hint(); });
  else if (e.code === 'Digit2' || e.code === 'Numpad2') run(() => { setMode(3); hint(); });
  else if (k === 'q') run(() => { const id = pick(); if (id) chooseLike(id); });
  else if (selection.size && e.key.startsWith('Arrow')) run(() => nudge(e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, 0, e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0));
});

/* ================= Menu contextuel ================= */

const context = $('context');
type Entry = { text: string; key?: string; title?: string; run: () => void; off?: boolean; danger?: boolean };
let entries: Entry[] = [];
/** Actions sur la sélection, par groupes. */
function selectionEntries(): Entry[][] {
  const ids = [...selection], items = ids.map((i) => plan.items[i]).filter(Boolean), lines = ids.map((i) => plan.lines[i]).filter(Boolean);
  const all = [...items, ...lines], one = all.length === 1 ? all[0] : null, same = all.every((o) => o.t === all[0].t);
  const tight = lines.filter((l) => flow.saturated.has(l.id)).map((l) => l.id);
  const owners = new Set(ids.map(lineOfItem)), owner = owners.size === 1 ? [...owners][0] : undefined;
  const pile = plan.factory?.stocks.some((s) => ids.every((id) => s.ids.includes(id)));
  return [
    [
      ...(items.length ? [{ text: 'Pivoter', key: 'R', run: rotateSelection }] : []),
      { text: 'Dupliquer', key: 'Ctrl+D', run: () => paste(copySelection()) },
      { text: 'Copier', key: 'Ctrl+C', run: copy },
      { text: 'Couper', key: 'Ctrl+X', run: cut },
    ],
    [
      ...(one ? [{ text: 'Poser le même', key: 'Q', run: () => chooseLike(one.id) }] : []),
      ...(same ? [{ text: 'Sélectionner tous les identiques', run: () => { for (const o of [...Object.values(plan.items), ...Object.values(plan.lines)]) if (o.t === all[0].t && shown(o.id)) selection.add(o.id); refresh(); } }] : []),
      ...(tight.length ? [{ text: 'Adapter au débit', run: () => adaptLines(tight) }] : []),
      { text: 'Recentrer dessus', key: 'F', run: () => fit(selection) },
      textureEntry(),
    ],
    owner ? [
      { text: 'Modifier la ligne de production', run: () => openLine(owner) },
      { text: 'Sélectionner toute la ligne', run: () => selectLine(owner) },
    ] : pile ? [{ text: 'Modifier les stocks', run: openStocks }] : [],
    [{ text: 'Supprimer', key: 'Suppr', danger: true, run: removeSelection }],
  ];
}
/** Actions dans le vide ou sur le sol, au point `at` du niveau de pose. */
function groundEntries(at: THREE.Vector3 | null, slab: string | null): Entry[][] {
  return [
    [
      { text: 'Coller ici', key: 'Ctrl+V', off: !clipboard || !at, run: () => {
        const c = M.withNewIds(placed({ k: 'place', clip: structuredClone(clipboard!), r: 0, single: false }, at!));
        M.insert(plan, c); for (const o of [...c.items, ...c.lines]) selection.add(o.id);
        commit();
      } },
      { text: 'Ajouter une ligne de production', run: () => openLine() },
    ],
    [
      ...(slab ? [{ text: 'Sélectionner cette fondation', run: () => { selection.add(slab); refresh(); } }] : []),
      { text: 'Tout sélectionner', key: 'Ctrl+A', off: !objects.size, run: selectAll },
    ],
    [
      { text: "Recentrer sur toute l'usine", key: 'F', run: () => fit() },
      mode === 2 ? { text: 'Passer en 3D', key: '2', run: () => { setMode(3); hint(); } } : { text: 'Passer en 2D', key: '1', run: () => { setMode(2); hint(); } },
      textureEntry(),
    ],
  ];
}
/** Clic droit : agit sur l'élément visé, ou sur toute la sélection s'il en fait partie. */
function openContext(x: number, y: number) {
  if (document.querySelector('dialog[open]')) return;
  const id = pointed(), slab = id && plan.items[id] && M.isSlab(plan.items[id]) ? id : null;
  const on = !!id && (selection.has(id) || !slab);
  if (!id || !selection.has(id)) { selection.clear(); if (on) selection.add(id!); refresh(); }
  const groups = on ? selectionEntries() : groundEntries(ground(level), slab);
  const first = plan.items[id ?? ''] ? M.defOf(plan.items[id!]).name : LINES.get(plan.lines[id ?? '']?.t)?.name;
  showMenu(on ? selection.size > 1 ? `${selection.size} éléments sélectionnés` : first ?? '' : '', groups, x, y);
}
/** Affiche des actions à un endroit de la fenêtre. */
function showMenu(title: string, all: Entry[][], x: number, y: number) {
  const groups = all.filter((g) => g.length);
  entries = groups.flat();
  let n = 0;
  context.innerHTML = (title ? `<h3>${esc(title)}</h3>` : '')
    + groups.map((g) => g.map((a) => `<button role="menuitem" data-n="${n++}"${a.title ? ` title="${esc(a.title)}"` : ''}${a.off ? ' disabled' : ''}${a.danger ? ' class="danger"' : ''}>${esc(a.text)}${a.key ? `<kbd>${a.key}</kbd>` : ''}</button>`).join('')).join('<hr>');
  if (!context.matches(':popover-open')) context.showPopover();
  context.style.left = `${Math.max(8, Math.min(x, innerWidth - context.offsetWidth - 8))}px`;
  context.style.top = `${Math.max(8, Math.min(y, innerHeight - context.offsetHeight - 8))}px`;
  context.focus();
}
const closeContext = () => { if (context.matches(':popover-open')) context.hidePopover(); };
context.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b) { closeContext(); entries[Number(b.dataset.n)].run(); }
});
context.addEventListener('contextmenu', (e) => e.preventDefault());
context.addEventListener('keydown', (e) => {
  const list = [...context.querySelectorAll<HTMLElement>('button:enabled')], i = list.indexOf(document.activeElement as HTMLElement);
  const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? (i < 0 ? -1 : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null;
  if (to !== null) { e.preventDefault(); list.at(to % list.length)?.focus(); }
});
canvas.addEventListener('wheel', closeContext, { passive: true });
addEventListener('resize', closeContext);

/* ================= Panneaux ================= */

let toastTimer = 0;
function toast(t: string) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (el.hidden = true), 3500); }

const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
function buildPalette() {
  const all = [
    ...[...BUILDINGS.values()].map((d) => ({ ...d, info: `${nf(d.w)}×${nf(d.l)}×${nf(d.h, 2)}` })),
    ...[...LINES.values()].map((d) => ({ ...d, info: d.rate ? `${d.rate}/min` : '' })),
  ];
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = norm($<HTMLInputElement>('search').value.trim());
  $('palette').innerHTML = CATEGORIES.map((cat) => {
    const list = all.filter((d) => d.cat === cat && (!q || norm(`${d.name} ${d.id} ${d.cat}`).includes(q)));
    return list.length ? `<details ${q || ['Production', 'Logistique', 'Lignes', 'Stockage', 'Structure'].includes(cat) ? 'open' : ''}><summary>${cat}</summary>${list.map((d) =>
      `<button data-id="${d.id}"><i style="background:${css(d.color)}"></i><span>${esc(d.name)}</span><small>${d.info}</small></button>`).join('')}</details>` : '';
  }).join('') || '<p class="note">Aucun élément trouvé.</p>';
}
$('palette').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b) { b.blur(); chooseType(b.dataset.id!); }
});

const rows = (r: [string, string][]) => `<div class="rows">${r.map(([a, b]) => `<span>${a}</span><span>${b}</span>`).join('')}</div>`;
const size = (b: M.Box) => `${nf(b.x1 - b.x0)} × ${nf(b.z1 - b.z0)} × ${nf(b.y1 - b.y0)} m`;
const lineLength = (l: Line) => M.pathLength(M.smooth(analysis.paths[l.id], RADIUS[LINES.get(l.t)!.kind]));

/* Onglets du panneau de droite. Une sélection faite dans la vue ouvre le sien ; sans sélection, retour au précédent. */
type Pane = 'sel' | 'plant' | 'stats' | 'checks';
let pane: Pane = 'plant', back: Pane = 'plant', lastSelection = '';
/** Sélection faite depuis le panneau : garder l'onglet ouvert. */
let stay = false;
function showPane(p: Pane) {
  if (p !== 'sel') back = p;
  if (p !== pane) $('panes').scrollTop = 0;
  pane = p;
  for (const b of document.querySelectorAll<HTMLElement>('#tabs button')) b.setAttribute('aria-pressed', String(b.dataset.pane === p));
  for (const d of document.querySelectorAll<HTMLElement>('#panes > div')) d.hidden = d.dataset.pane !== p;
}
function followSelection() {
  const now = [...selection].sort().join();
  if (now !== lastSelection) {
    if (!selection.size) { if (pane === 'sel') showPane(back); } else if (!stay) showPane('sel');
    lastSelection = now;
  }
  stay = false;
}
$('tabs').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest('button'); if (b) { b.blur(); showPane(b.dataset.pane as Pane); } });
showPane(pane);

/** Parties repliables : restent ouvertes ou fermées quand le panneau est redessiné. */
const unfolded = new Set<string>();
const fold = (k: string, title: string, body: string) => `<details class="fold" data-fold="${k}"${unfolded.has(k) ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
$('panes').addEventListener('toggle', (e) => {
  const d = e.target as HTMLDetailsElement;
  if (d.isConnected && d.dataset.fold) unfolded[d.open ? 'add' : 'delete'](d.dataset.fold);
}, true);

function panels() {
  followSelection();
  $<HTMLButtonElement>('undo').disabled = !undoStack.length; $<HTMLButtonElement>('redo').disabled = !redoStack.length;
  $<HTMLInputElement>('name').value = plan.name;
  index[projectId] = plan.name;
  $('projects').innerHTML = Object.entries(index).map(([id, n]) => `<button data-id="${id}"${id === projectId ? ' aria-current="true"' : ''}>${esc(n)}</button>`).join('');
  const items = Object.values(plan.items), lines = Object.values(plan.lines);
  $('empty').hidden = items.length + lines.length > 0 || !!plan.factory;
  inspector(); factoryPanel();

  const pr = allProblems(), badge = $('checks-n');
  badge.hidden = !pr.length; badge.textContent = String(pr.length); badge.className = pr.some((p) => p.level === 'error') ? 'error' : 'warn';
  $('problems').innerHTML = `${flow.saturated.size ? '<button id="adapt" title="Remplace chaque ligne saturée par le plus petit modèle qui suffit">Adapter les lignes saturées</button>' : ''}${pr.length ? pr.slice(0, 60).map((p, i) => `<button class="problem ${p.level}" data-i="${i}">${esc(p.text)}</button>`).join('') + (pr.length > 60 ? `<p class="note">et ${pr.length - 60} autres</p>` : '') : '<p class="note">Aucun problème détecté.</p>'}`;
  if (flow.saturated.size) $('adapt').onclick = () => adaptLines();

  const all = M.union(boxesOf());
  if (!all) { $('summary').innerHTML = '<p class="note">Rien n\'est encore posé.</p>'; $('balance').innerHTML = $('parts').innerHTML = ''; return; }
  const built = items.filter((i) => !M.isSlab(i));
  const fw = Math.ceil((all.x1 - all.x0 - 0.01) / 8), fl = Math.ceil((all.z1 - all.z0 - 0.01) / 8);
  let use = 0, gen = 0;
  const shards = items.reduce((n, i) => n + shardsFor(i.clock), 0);
  const count = new Map<string, number>(), len = new Map<string, number>();
  for (const i of items) { const p = powerOf(i); if (p > 0) use += p; else gen -= p; for (const t of i.pump ? [i.t, i.pump.t] : [i.t]) { const n = BUILDINGS.get(t)!.name; count.set(n, (count.get(n) ?? 0) + 1); } }
  for (const l of lines) { const n = LINES.get(l.t)!.name; len.set(n, (len.get(n) ?? 0) + lineLength(l)); }
  $('summary').innerHTML = `${rows([['Consommation', `${nf(use)} MW`], ...(gen ? [['Production', `${nf(gen)} MW`] as [string, string]] : []), ...(shards ? [['Éclats de charge', String(shards)] as [string, string]] : []),
    ['Encombrement', size(all)], ['En fondations', `${fw} × ${fl}`]])}`;
  $('parts').innerHTML = fold('parts', `Éléments posés (${built.length})`, rows([...[...count].sort((a, b) => b[1] - a[1]).map(([n, c]): [string, string] => [esc(n), String(c)]), ...[...len].map(([n, m]): [string, string] => [n, `${nf(m, 0)} m`])]));
  balancePanel();
}
const allProblems = () => [...analysis.problems, ...flow.problems];

function adaptLines(ids: Iterable<string> = flow.saturated) {
  let done = 0, over = 0;
  for (const id of ids) {
    const l = plan.lines[id], f = flow.lines[id], t = fittingLine(LINES.get(l.t)!.kind as 'belt' | 'pipe', f.ideal);
    if (t !== l.t) { l.t = t; done++; }
    if (LINES.get(t)!.rate! < f.ideal - 0.01) over++;
  }
  commit();
  toast(`${done} ligne(s) adaptée(s)${over ? `, ${over} dépassent la capacité maximale : il faut les dédoubler` : ''}`);
}

function balancePanel() {
  const list = [...flow.balance].filter(([, b]) => b.made + b.used + b.ext > 0.001)
    .map(([g, b]) => ({ g, ...b, net: b.made + b.ext - b.used })).sort((a, b) => b.net - a.net || goodName(a.g).localeCompare(goodName(b.g), 'fr'));
  const n = (v: number) => (v > 0.001 ? nf(v) : '–');
  $('balance').innerHTML = list.length ? `<h3>Bilan par minute</h3><table><thead><tr><th>Objet</th><th title="Produit ou extrait, plus les apports extérieurs">Entre</th><th>Utilisé</th><th>Reste</th></tr></thead><tbody>${list.map((b) =>
    `<tr><td>${esc(goodName(b.g))}</td><td>${n(b.made + b.ext)}</td><td>${n(b.used)}</td><td class="${b.net > 0.05 ? 'plus' : ''}">${n(b.net)}</td></tr>`).join('')}</tbody></table>` : '';
}
$('problems').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
  if (!b) return;
  selection.clear(); for (const id of allProblems()[Number(b.dataset.i)].ids) selection.add(id);
  setTool({ k: 'select' }); stay = true; refresh(); fit(selection);
});

/** Position des connecteurs, pour s'aligner dans le jeu. */
function connectors(it: Item): string {
  const d = M.defOf(it), { w, l } = M.dims(it);
  if (!d.ports.length) return '';
  const side = (v: number) => (Math.abs(v) < 0.01 ? 'au centre' : `${nf(Math.abs(v), 2)} m à ${v < 0 ? 'gauche' : 'droite'}`);
  return fold('ports', `Connecteurs${d.measured ? '' : ' (position approximative)'}`, `${rows(d.ports.map((p): [string, string] => [
    `${{ in: 'Entrée', out: 'Sortie', io: 'Raccord' }[p.f]} ${p.m === 'pipe' ? 'tuyau' : 'convoyeur'}`,
    // Vu depuis l'extérieur, face au connecteur.
    `${side(p.dz ? -p.x * -p.dz : -p.z * p.dx)}, ${nf(insetOf(p, w, l), 2)} m du bord, haut. ${nf(p.y, 2)} m`]))}<p class="note">Gauche et droite : vus de l'extérieur, face au connecteur.</p>`);
}
const amounts = (l: [string, number][], k = 1) => l.map(([g, q]) => `${nf(q * k)} ${goodName(g)}`).join(' + ');
const option = (v: string, text: string, on: boolean) => `<option value="${esc(v)}" ${on ? 'selected' : ''}>${esc(text)}</option>`;

/** Réglages de production d'une ou plusieurs machines du même type. */
function production(items: Item[]): string {
  const it = items[0], same = <T,>(f: (i: Item) => T) => items.every((i) => f(i) === f(it));
  const list = recipesFor(it.t);
  if (list.length) {
    const r = same((i) => i.rec) ? recipeOf(it) : null, k = r ? (it.clock ?? 1) * (hasPurity(it.t) ? it.purity ?? 1 : 1) : 1;
    const opts = (alt: boolean) => list.filter((x) => x.alt === alt).map((x) =>
      option(x.id, `${recipeTitle(x)}${x.alt ? ` (${x.fr})` : ''}${x.in.length && !x.id.startsWith('burn_') ? ` ← ${x.in.map(([g]) => goodName(g)).join(', ')}` : ''}`, x === r)).join('');
    const eff = items.length === 1 && r ? flow.machines[it.id] : null;
    const word = it.t.startsWith('miner') || hasPurity(it.t) || it.t === 'water' ? 'Ressource' : M.defOf(it).power < 0 ? 'Combustible' : 'Recette';
    return `<h4>Production</h4><div class="form"><label class="full">${word}<select data-f="rec">${option('', same((i) => i.rec) ? 'Aucune' : 'Réglages différents', !r)}${list.some((x) => x.alt) ? `<optgroup label="Standard">${opts(false)}</optgroup><optgroup label="Alternatives">${opts(true)}</optgroup>` : opts(false)}</select></label>
      <label>Cadence (%)<input type="number" data-f="clock" min="1" max="${MAX_CLOCK * 100}" step="any" value="${same((i) => i.clock) ? Math.round((it.clock ?? 1) * 1e4) / 100 : ''}"></label>
      ${hasPurity(it.t) ? `<label>Nœud<select data-f="purity">${PURITIES.map(([v, n]) => option(String(v), n, (it.purity ?? 1) === v)).join('')}</select></label>` : ''}</div>
      ${r ? `${items.length > 1 ? '<p class="note">Par machine :</p>' : ''}<p class="note">${r.in.length ? `Entrée : ${esc(amounts(r.in, k))} /min<br>` : ''}${r.out.length ? `Sortie : ${esc(amounts(r.out, k))} /min` : ''}</p>` : ''}
      ${eff ? rows([['Rendement réel', `${Math.floor(eff.eff * 100 + 0.01)} %`]]) : ''}`;
  }
  if (!canSupply(it.t)) return '';
  const s = same((i) => i.src?.g) ? it.src : undefined, fluid = suppliesFluid(it.t);
  const goods = [...GOODS.values()].filter((g) => g.fluid === fluid).sort((a, b) => a.fr.localeCompare(b.fr, 'fr'));
  return `<h4>Apport extérieur</h4><p class="note">${STATIONS.has(it.t) ? 'Ce que la station livre à cette usine.' : "Ce qui arrive ici depuis l'extérieur de ce plan."}</p><div class="form"><label class="full">Objet<select data-f="src-g">${option('', 'Aucun', !s)}${goods.map((g) => option(g.id, g.fr, s?.g === g.id)).join('')}</select></label>
    ${s ? `<label class="full">Quantité par minute<input type="number" data-f="src-q" min="0.1" step="any" value="${s.q}"></label>` : ''}</div>`;
}

function inspector() {
  const el = $('inspector');
  const items = [...selection].map((i) => plan.items[i]).filter(Boolean), lines = [...selection].map((i) => plan.lines[i]).filter(Boolean);
  if (!items.length && !lines.length) { el.innerHTML = '<p class="note">Cliquez sur un élément dans la vue pour voir ses réglages.</p>'; return; }
  const num = (f: string, label: string, v: number, step = 1, min = '') => `<label>${label}<input type="number" data-f="${f}" value="${v}" step="${step}" ${min && `min="${min}"`}></label>`;
  let html = '';
  if (items.length === 1 && !lines.length) {
    const it = items[0], d = M.defOf(it), s = M.dims(it);
    html = `<h3>${esc(d.name)}</h3>${rows([['Dimensions (l × L × h)', `${nf(s.w)} × ${nf(s.l)} × ${nf(s.h, 2)} m`], ...(d.power || it.pump ? [[powerOf(it) > 0 ? 'Consommation' : 'Production', `${nf(Math.abs(powerOf(it)))} MW`] as [string, string]] : [])])}
      ${d.note ? `<p class="note">${esc(d.note)}</p>` : ''}
      <div class="form"><label class="full">Étiquette<input data-f="label" value="${esc(it.label ?? '')}" placeholder="ex. Plaques de fer" maxlength="40"></label>
      ${(d.editable ?? []).map((f) => num(f, { w: 'Largeur', l: 'Longueur', h: 'Hauteur' }[f], s[f], 1, '1')).join('')}
      ${isLift(it) ? `<label class="full">Sens<select data-f="down"><option value="">Montant</option><option value="1" ${it.down ? 'selected' : ''}>Descendant</option></select></label>` : ''}${it.t === 'splitter-smart' ? `<label class="full">Trop-plein (ne reçoit que ce que les autres sorties refusent)<select data-f="over">${option('', 'Aucun', !it.over)}${[[1, 'Devant'], [2, 'À gauche'], [3, 'À droite']].map(([k, t]) => option(String(k), String(t), it.over === k)).join('')}</select></label>` : ''}${it.t === 'riser' && !it.down ? `<label class="full">Pompe<select data-f="pump">${option('', 'Aucune', !it.pump)}${[...PUMPS].map(([t, p]) => option(t, `Mk.${t.slice(-1)} (${p.lift} m, ${nf(BUILDINGS.get(t)!.power)} MW)`, it.pump?.t === t)).join('')}</select></label>` : ''}</div>`;
  } else if (items.length) {
    html = `<h3>${items.length + lines.length} éléments sélectionnés</h3>${rows([['Encombrement', size(M.union(boxesOf(selection))!)]])}`;
  }
  if (lines.length) {
    const kind = LINES.get(lines[0].t)!.kind, same = lines.every((l) => LINES.get(l.t)!.kind === kind);
    if (!items.length) html += `<h3>${lines.length > 1 ? `${lines.length} lignes` : LINES.get(lines[0].t)!.name}</h3>`;
    html += rows([['Longueur', `${nf(lines.reduce((s, l) => s + lineLength(l), 0))} m`], ...(lines.length === 1 && LINES.get(lines[0].t)!.rate ? [['Débit max.', `${LINES.get(lines[0].t)!.rate} ${kind === 'pipe' ? 'm³' : 'objets'}/min`] as [string, string]] : [])]);
    if (same && (kind === 'belt' || kind === 'pipe')) html += `<div class="form"><label class="full">Type<select data-f="linetype">${lines.some((l) => l.t !== lines[0].t) ? '<option value="">Types mélangés</option>' : ''}${[...LINES.values()].filter((d) => d.kind === kind).map((d) => `<option value="${d.id}" ${lines.every((l) => l.t === d.id) ? 'selected' : ''}>${d.name}, ${d.rate}/min</option>`).join('')}</select></label></div>`;
  }
  if (items.length && !lines.length && items.every((i) => i.t === items[0].t)) html += production(items);
    if (lines.length === 1 && flow.lines[lines[0].id]) {
    const f = flow.lines[lines[0].id];
    html += `<h4>Débit : ${nf(f.total)} / ${nf(f.cap)} par min</h4>${f.goods.size ? rows([...f.goods].map(([g, q]): [string, string] => [esc(goodName(g)), `${nf(q)}/min`])) : '<p class="note">Rien ne circule.</p>'}`;
  }
  html += ownerBlock();
  html += `<div class="acts">${items.length ? '<button data-a="rotate">Pivoter</button>' : ''}<button data-a="dup">Dupliquer</button><button data-a="del" class="danger">Supprimer</button></div>`;
  if (items.length === 1 && !lines.length) {
    const it = items[0];
    html += fold('place', 'Position', `<div class="form">${num('x', 'X (m)', it.x, 0.5)}${num('z', 'Z (m)', it.z, 0.5)}${num('y', 'Niveau (m)', it.y)}</div>`) + connectors(it);
  }
  if (items.length) html += fold('repeat', 'Répéter la sélection', '<div class="form"><label>Copies<input id="rep-n" type="number" min="1" max="100" value="3"></label><label>Direction<select id="rep-a"><option value="x">X →</option><option value="z">Z ↓</option><option value="y">Haut</option></select></label><label>Écart (m)<input id="rep-g" type="number" value="0"></label></div><button data-a="repeat">Répéter</button>');
  el.innerHTML = html;
}
$('inspector').addEventListener('change', (e) => {
  const f = e.target as HTMLInputElement, name = f.dataset.f;
  if (!name) return;
  if (name === 'linetype') { for (const id of selection) if (plan.lines[id] && f.value) plan.lines[id].t = f.value; return commit(); }
  const group = [...selection].map((i) => plan.items[i]).filter(Boolean);
  if (['rec', 'clock', 'purity', 'src-g', 'src-q'].includes(name)) {
    const v = f.valueAsNumber;
    if ((name === 'clock' || name === 'src-q') && !(v > 0)) return inspector();
    for (const i of group) {
      if (name === 'rec') i.rec = f.value || undefined;
      else if (name === 'clock') { const c = Math.min(MAX_CLOCK, Math.max(0.01, v / 100)); i.clock = c === 1 ? undefined : c; }
      else if (name === 'purity') i.purity = f.value === '1' ? undefined : Number(f.value);
      else if (name === 'src-g') i.src = f.value ? { g: f.value, q: i.src?.q ?? 60 } : undefined;
      else if (i.src) i.src.q = v;
    }
    return commit();
  }
  const it = plan.items[[...selection][0]] as Item & Record<string, unknown>;
  if (name === 'label') it.label = f.value.trim() || undefined;
  else if (name === 'down') { it.down = !!f.value || undefined; if (it.down) delete it.pump; }
  else if (name === 'over') it.over = f.value ? Number(f.value) : undefined;
  else if (name === 'pump') it.pump = f.value ? { t: f.value, at: it.pump?.at ?? 2.5 } : undefined;
  else {
    let v = f.valueAsNumber;
    if (!Number.isFinite(v)) return inspector();
    if (['w', 'l', 'h'].includes(name)) v = isLift(it) ? Math.min(51, Math.max(7, v)) : Math.min(1000, Math.max(0.5, v));
    it[name] = v as never;
  }
  commit();
});
$('inspector').addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).dataset.a;
  const v = (id: string) => $<HTMLInputElement>(id).value;
  if (a === 'rotate') rotateSelection();
  else if (a === 'dup') paste(copySelection());
  else if (a === 'del') removeSelection();
  else if (a === 'repeat') repeat(Number(v('rep-n')), v('rep-a'), Number(v('rep-g')) || 0);
});

/* ================= Barre d'outils ================= */

const on = (id: string, f: () => void) => $(id).addEventListener('click', () => { $(id).blur(); f(); });
/* Menus : placés sous leur bouton, fermés dès qu'une action est choisie. Les cases à cocher les laissent ouverts. */
for (const menu of document.querySelectorAll<HTMLElement>('header .menu')) {
  const opener = document.querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)!;
  const place = () => {
    const r = opener.getBoundingClientRect();
    menu.style.top = `${r.bottom + 4}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, document.documentElement.clientWidth - menu.offsetWidth - 8))}px`;
  };
  menu.addEventListener('toggle', (e) => { if ((e as ToggleEvent).newState === 'open') place(); });
  addEventListener('resize', () => { if (menu.matches(':popover-open')) place(); });
  menu.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('button, a')) { menu.hidePopover(); opener.blur(); } });
}
on('autofloor', () => {
  const add = M.missingFoundations(plan, analysis, level, 'foundation1');
  for (const f of add) plan.items[f.id] = f;
  commit(); toast(add.length ? `${add.length} fondation(s) ajoutée(s)` : `Rien à couvrir au niveau ${nf(level)} m`);
});
on('undo', () => travel(undoStack, redoStack)); on('redo', () => travel(redoStack, undoStack));
on('v2', () => { setMode(2); hint(); }); on('v3', () => { setMode(3); hint(); });
on('fit', () => fit(selection));
on('lvl-up', () => { setLevel(level + 4); panels(); }); on('lvl-down', () => { setLevel(level - 4); panels(); });
$('level').addEventListener('change', () => { setLevel($<HTMLInputElement>('level').valueAsNumber); panels(); });
$('hide-above').addEventListener('change', () => { hideAbove = $<HTMLInputElement>('hide-above').checked; $('hide-above').blur(); $('display').classList.toggle('active', hideAbove); sync(); });
$('show-flow').addEventListener('change', () => { showFlow = $<HTMLInputElement>('show-flow').checked; $('show-flow').blur(); sync(); });
/** Modèles et textures du jeu, ou volumes schématiques. Le choix est retenu d'une ouverture à l'autre. */
const SCHEMA = 'sfp:schema';
let wanted = false; // choix demandé ; `textured` ne suit qu'une fois les textures chargées
async function showTextures(yes: boolean) {
  const mark = () => { $('textures').classList.toggle('on', wanted); $('textures').setAttribute('aria-pressed', String(wanted)); };
  wanted = yes; mark();
  try {
    const assets = yes ? await loadAssets() : null;
    if (wanted !== yes) return; // choix changé pendant le chargement
    setAssets(assets); textured = !!assets; sync();
  } catch (e) { console.error(e); wanted = false; mark(); toast('Les textures du jeu sont illisibles : affichage en mode schéma.'); }
}
/** Passe des textures au schéma et inversement. La version publique n'a pas les textures : elle le dit. */
function switchTextures() {
  if (!hasAssets) { toast("Les textures du jeu ne sont pas dans cette version : elles ne peuvent pas être diffusées en ligne. Ouvrez le planificateur installé sur votre ordinateur."); return; }
  try { localStorage.setItem(SCHEMA, wanted ? '1' : ''); } catch { /* sans gravité */ }
  void showTextures(!wanted);
}
const textureEntry = (): Entry => ({ text: wanted ? 'Afficher en schéma' : 'Afficher les textures du jeu', run: switchTextures });
on('textures', switchTextures);
$('grid').addEventListener('change', () => { grid = Number($<HTMLSelectElement>('grid').value); $('grid').blur(); });
$('search').addEventListener('input', buildPalette);
$('name').addEventListener('change', () => { plan.name = $<HTMLInputElement>('name').value.trim() || 'Mon usine'; commit(); });
$('projects').addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest('button')?.dataset.id;
  if (!id || id === projectId) return;
  const p = loadStored(id);
  if (p) open(id, p); else { toast('Cette usine est illisible.'); panels(); }
});
on('new', () => open(M.uid(), M.emptyPlan(`Usine ${Object.keys(index).length + 1}`)));
on('delete-project', () => {
  if (!confirm(`Supprimer définitivement « ${plan.name} » ?`)) return;
  localStorage.removeItem(key(projectId)); delete index[projectId];
  for (const id of Object.keys(index)) { const p = loadStored(id); if (p) return open(id, p); }
  open(M.uid(), M.emptyPlan());
});
on('example', () => { const p = M.examplePlan(); plan.items = p.items; plan.lines = p.lines; if (plan.name === 'Mon usine') plan.name = p.name; commit(); fit(); });
function download(url: string, ext: string) {
  const a = document.createElement('a');
  a.href = url; a.download = `${plan.name.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`; a.click();
}
on('export', () => { const u = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 1)], { type: 'application/json' })); download(u, 'json'); setTimeout(() => URL.revokeObjectURL(u), 1000); });
on('png', () => { clearGhosts(); renderer.render(scene, cam()); download(canvas.toDataURL('image/png'), 'png'); });
on('import', () => $('file').click());
$('version').textContent = `v${__APP_VERSION__}`;
/** Ouvert depuis un site : la page, en un seul fichier, se télécharge elle-même pour un usage hors ligne. */
const online = location.protocol.startsWith('http');
const offline = $<HTMLAnchorElement>('offline');
offline.hidden = !online; offline.href = location.pathname; offline.download = `Planificateur-Satisfactory-${__APP_VERSION__}.html`;
$('file').addEventListener('change', async () => {
  const input = $<HTMLInputElement>('file'), file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try { open(M.uid(), M.parsePlan(await file.text())); } catch (e) { toast(e instanceof SyntaxError ? "Ce fichier n'est pas un JSON valide." : (e as Error).message); }
});

/* ================= Générateur ================= */

const dialog = $<HTMLDialogElement>('gen'), GEN = 'sfp:gen';
const gen: Options = { good: 'IronPlateReinforced', rate: 10, choices: {}, belt: 'belt3', pipe: 'pipe1', compact: false, boost: 0 };
/** Recette à reprendre quand un objet importé est de nouveau fabriqué. */
const madeBy: Record<string, string> = {};
let sizeTimer = 0;
try {
  // Seuls les réglages encore valides sont repris.
  const old = JSON.parse(localStorage.getItem(GEN) ?? '{}');
  if (targets().some((g) => g.id === old.good)) gen.good = old.good;
  if (old.rate > 0) gen.rate = Number(old.rate);
  if (LINES.get(old.belt)?.kind === 'belt') gen.belt = old.belt;
  if (LINES.get(old.pipe)?.kind === 'pipe') gen.pipe = old.pipe;
  gen.compact = old.compact === true;
  if ([1, 2, 3].includes(old.boost)) gen.boost = old.boost;
} catch { /* réglages illisibles : valeurs par défaut */ }

function openGenerator() {
  setTool({ k: 'select' });
  $('gen-good').innerHTML = targets().map((g) => option(g.id, g.fr, g.id === gen.good)).join('');
  for (const kind of ['belt', 'pipe'] as const)
    $(`gen-${kind}`).innerHTML = [...LINES.values()].filter((d) => d.kind === kind).map((d) => option(d.id, `Mk.${d.id.slice(-1)} (${d.rate}/min)`, d.id === gen[kind])).join('');
  $<HTMLInputElement>('gen-rate').value = String(gen.rate);
  $<HTMLInputElement>('gen-compact').checked = !!gen.compact;
  $<HTMLSelectElement>('gen-boost').value = String(gen.boost);
  genPreview(); dialog.showModal();
}
/** Remplace la fabrication d'un objet par une simple entrée, ou la rétablit. */
function setImported(good: string, on: boolean, choices = gen.choices, memory = madeBy) {
  if (on) {
    const cur = choices[good];
    if (cur && cur !== EXTERNAL) memory[good] = cur;
    choices[good] = EXTERNAL;
  } else if (memory[good]) choices[good] = memory[good];
  else delete choices[good];
}
/** Emprise au sol : calculée à part, car elle demande d'implanter la ligne. */
function genSize() {
  const size = (compact: boolean) => { const b = footprint(generate({ ...gen, compact })); return { text: `${nf(b.x1 - b.x0, 0)} × ${nf(b.z1 - b.z0, 0)} m`, area: areaOf(b) }; };
  const el = document.getElementById('gen-size');
  if (!el) return;
  try {
    const now = size(!!gen.compact);
    if (!gen.compact) { el.textContent = `Emprise au sol : ${now.text}`; return; }
    const before = size(false), gain = Math.round((1 - now.area / before.area) * 100);
    el.textContent = `Emprise au sol : ${now.text}, au lieu de ${before.text}${gain > 0 ? ` (${gain} % de surface en moins)` : ''}`;
  } catch { el.textContent = ''; }
}
function genPreview() {
  clearTimeout(sizeTimer);
  const go = $<HTMLButtonElement>('gen-go'), el = $('gen-steps');
  try {
    const { step, copies } = planChain(gen), t = tally(step, copies);
    const line = (s: (typeof t.steps)[number]) => {
      const makers = makersOf(s.good), cur = s.recipe?.id ?? EXTERNAL;
      const opts = [...(s.good === gen.good && s.recipe ? [] : [option(EXTERNAL, "Vient de l'extérieur", cur === EXTERNAL)]),
        ...makers.map((r) => option(r.id, `${shortName(BUILDINGS.get(r.m)!.name)}${r.id === defaultChoice(s.good) ? '' : ` (${r.fr})`} ← ${r.in.map(([g]) => goodName(g)).join(', ')}`, r.id === cur))];
      const pick = s.good === gen.good || !makers.length || defaultChoice(s.good) === EXTERNAL ? ''
        : `<input type="checkbox" data-import="${s.good}" aria-label="Importer ${esc(goodName(s.good))}"${s.recipe ? '' : ' checked'}>`;
      return `<tr><td>${esc(goodName(s.good))}</td><td>${nf(s.rate, 2)}</td><td>${s.recipe ? `${s.machines} × ${esc(shortName(BUILDINGS.get(s.recipe.m)!.name))}` : '–'}</td>
        <td>${makers.length ? `<select data-good="${s.good}" aria-label="Recette pour ${esc(goodName(s.good))}">${opts.join('')}</select>` : 'Matière première'}</td><td class="pick">${pick}</td></tr>`;
    };
    const ingots = t.steps.filter((s) => s.good !== gen.good && isIngot(s.good));
    const total = t.steps.reduce((n, s) => n + s.machines, 0);
    el.innerHTML = `<p class="gen-sum"><b>${total}</b> machine${total > 1 ? 's' : ''}, <b>${nf(t.power)}</b> MW${t.shards ? `, <b>${t.shards}</b> éclat${t.shards > 1 ? 's' : ''} de charge` : ''}${copies > 1 ? `, réparties en <b>${copies}</b> lignes identiques pour respecter la capacité des convoyeurs` : ''}</p>
      <p class="note" id="gen-size">Emprise au sol : calcul…</p>
      ${ingots.length ? `<label class="gen-opt"><input type="checkbox" id="gen-ingots"${ingots.every((s) => !s.recipe) ? ' checked' : ''}> Ne pas fabriquer les lingots : les faire arriver par une entrée</label>` : ''}
      <div class="gen-table"><table><thead><tr><th>Objet</th><th>Par minute</th><th>Machines</th><th>Origine</th><th title="Remplacer la fabrication par une simple entrée">Importer</th></tr></thead><tbody>${t.steps.map(line).join('')}</tbody></table></div>
      ${t.by.length ? `<p class="warn">Sous-produits à évacuer, sinon la ligne se bloquera une fois leur stockage plein : ${esc(t.by.map(([g, q]) => `${goodName(g)} ${nf(q)}/min`).join(', '))}.</p>` : ''}`;
    go.disabled = false;
    sizeTimer = window.setTimeout(genSize, 200);
  } catch (e) {
    el.innerHTML = `<p class="warn">${esc((e as Error).message)}</p>${Object.keys(gen.choices).length ? '<button type="button" id="gen-reset">Revenir aux recettes par défaut</button>' : ''}`;
    go.disabled = true;
  }
}
dialog.addEventListener('change', (e) => {
  const f = e.target as HTMLInputElement;
  if (f.dataset.import) {
    const good = f.dataset.import;
    setImported(good, f.checked); genPreview();
    $('gen-steps').querySelector<HTMLElement>(`[data-import="${good}"]`)?.focus();
    return;
  }
  if (f.id === 'gen-ingots') {
    // Importer un lingot peut en faire disparaître d'autres de la chaîne ; en rétablir un peut en faire apparaître.
    for (const g of targets()) if (g.id !== gen.good && isIngot(g.id)) setImported(g.id, f.checked);
    genPreview(); document.getElementById('gen-ingots')?.focus();
    return;
  }
  if (f.dataset.good) {
    if (f.value !== EXTERNAL) madeBy[f.dataset.good] = f.value;
    gen.choices[f.dataset.good] = f.value;
    const good = f.dataset.good; genPreview();
    $('gen-steps').querySelector<HTMLElement>(`[data-good="${good}"]`)?.focus();
    return;
  }
  if (f.id === 'gen-good') { gen.good = f.value; gen.choices = {}; }
  else if (f.id === 'gen-compact') gen.compact = f.checked;
  else if (f.id === 'gen-boost') gen.boost = Number(f.value);
  else if (f.id === 'gen-belt') gen.belt = f.value;
  else if (f.id === 'gen-pipe') gen.pipe = f.value;
  else return;
  genPreview();
});
$('gen-rate').addEventListener('input', () => { gen.rate = $<HTMLInputElement>('gen-rate').valueAsNumber || 0; genPreview(); });
$('gen-steps').addEventListener('click', (e) => { if ((e.target as HTMLElement).id === 'gen-reset') { gen.choices = {}; genPreview(); } });
$('gen-cancel').addEventListener('click', () => dialog.close());
on('gen-open', openGenerator); on('gen-empty', openGenerator);

/** Pose la ligne à droite de l'existant, au niveau courant, et la sélectionne. */
dialog.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  let clip: Clip;
  try { clip = generate(gen); } catch (err) { toast((err as Error).message); return; }
  const box = M.union(clip.items.map(M.boxOf))!, there = M.union(boxesOf());
  const up = (v: number) => Math.ceil(v / FOUNDATION) * FOUNDATION;
  const placedClip = M.transform(clip, 0, 0, 0, up(there ? there.x1 + 8 : 0) - Math.floor(box.x0), level, up(there ? there.z0 : 0) - Math.floor(box.z0));
  if ($<HTMLInputElement>('gen-floor').checked) {
    const alone: Plan = M.emptyPlan();
    M.insert(alone, placedClip);
    placedClip.items.push(...M.missingFoundations(alone, M.analyse(alone), level, 'foundation1'));
  }
  M.insert(plan, placedClip);
  selection.clear();
  for (const o of [...placedClip.items, ...placedClip.lines]) selection.add(o.id);
  try { localStorage.setItem(GEN, JSON.stringify({ ...gen, choices: undefined })); } catch { /* sans gravité */ }
  dialog.close(); commit(); fit(selection);
  toast('Ligne générée : elle est sélectionnée, vous pouvez la déplacer');
});

/* ================= Usine : terrain, étages, lignes ================= */

let worker: Worker | null = null;
/** Refait l'usine en tâche de fond ; une nouvelle demande annule la précédente. */
const work = (change: Change, done: (r: Reply) => void) => compute({ plan, change }, done);
function compute(job: Job, done: (r: Reply) => void) {
  stopWork();
  const ask = structuredClone(job), local = () => { worker = null; done(answerJob(ask)); };
  try {
    const w = worker = new FactoryWorker();
    w.onmessage = (e: MessageEvent<Reply>) => { if (worker === w) { w.terminate(); worker = null; done(e.data); } };
    // Sans tâche de fond (navigateur qui les refuse), le calcul se fait dans la fenêtre.
    w.onerror = () => { if (worker === w) { w.terminate(); local(); } };
    w.postMessage(ask);
  } catch { local(); }
}
function stopWork() { worker?.terminate(); worker = null; }
/** Applique un résultat ; les éléments ont changé, la sélection n'a plus de sens. */
function adopt(o: Outcome, text: string) {
  const name = plan.name;
  plan = o.plan; plan.name = name; selection.clear(); commit();
  toast([text, ...o.notes].join(' '));
}
const lineOptions = (kind: 'belt' | 'pipe', cur: string) => [...LINES.values()].filter((d) => d.kind === kind).map((d) => option(d.id, `Mk.${d.id.slice(-1)} (${d.rate}/min)`, d.id === cur)).join('');

/* ----- Usine standard ----- */

const stdDialog = $<HTMLDialogElement>('std');
const std: Standard = { good: 'IronPlateReinforced', origin: 'raw', n: 1, copies: 1, belt: 'belt3', pipe: 'pipe1' };
let stdSizes: Size[] = [], stdMade: Outcome | null = null, stdTimer = 0;
function openStandard() {
  setTool({ k: 'select' });
  $('std-good').innerHTML = targets().map((g) => option(g.id, g.fr, g.id === std.good)).join('');
  $('std-belt').innerHTML = lineOptions('belt', std.belt); $('std-pipe').innerHTML = lineOptions('pipe', std.pipe);
  $<HTMLSelectElement>('std-origin').value = std.origin; field('std-copies').value = String(std.copies);
  // Même taille qu'à la dernière ouverture ; la première fois, la petite.
  stdRefresh(stdSizes.findIndex((s) => s.n === std.n)); stdDialog.showModal();
}
/** Propose les tailles du produit, en gardant le rang choisi quand il existe. */
function stdRefresh(at = stdSizes.findIndex((s) => s.n === std.n)) {
  try { stdSizes = sizesOf(std); } catch (e) { stdSizes = []; $('std-sizes').innerHTML = ''; return stdFail((e as Error).message); }
  const i = Math.max(0, Math.min(at, stdSizes.length - 1));
  std.n = stdSizes[i].n;
  $('std-sizes').innerHTML = stdSizes.map((s, k) => `<label><input type="radio" name="std-size" value="${s.n}"${k === i ? ' checked' : ''}><span>${stdSizes.length > 1 ? ['Petite', 'Moyenne', 'Grande'][k] : 'Taille unique'}</span><b>${nf(s.rate, 2)}/min</b><span>${s.machines} machine${s.machines > 1 ? 's' : ''}, utilisées à ${nf(Math.floor(s.fill * 100), 0)} %</span></label>`).join('');
  stdSearch();
}
function stdFail(text: string) {
  clearTimeout(stdTimer); stopWork(); stdMade = null;
  $<HTMLButtonElement>('std-go').disabled = true;
  $('std-result').innerHTML = `<p class="warn">${esc(text)}</p>${std.origin === 'parts' ? '' : '<button type="button" id="std-parts">Faire venir les ingrédients</button>'}`;
}
function stdSearch() {
  clearTimeout(stdTimer); stopWork(); stdMade = null;
  $<HTMLButtonElement>('std-go').disabled = true;
  if (!(std.copies >= 1 && std.copies <= M.MAX_FLOORS)) { $('std-result').innerHTML = `<p class="warn">Choisissez de 1 à ${M.MAX_FLOORS} étages.</p>`; return; }
  $('std-result').innerHTML = '<p class="note">Recherche du plus petit terrain… Une vingtaine de secondes pour les pièces les plus complexes.</p>';
  stdTimer = window.setTimeout(() => compute({ standard: std }, stdShow), 250);
}
function stdShow(r: Reply) {
  if (isError(r)) return stdFail(r.error);
  stdMade = r;
  const f = r.plan.factory!, p = Object.values(r.placed)[0], n = f.floors, kinds = new Map<string, number>();
  for (const s of p.steps) { const k = shortName(BUILDINGS.get(RECIPES.get(s.recipe)!.m)!.name); kinds.set(k, (kinds.get(k) ?? 0) + s.machines * n); }
  const lines = (list: [string, string][]) => `<table><tbody>${list.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${b}</td></tr>`).join('')}</tbody></table>`;
  $('std-result').innerHTML = `<div class="site-sum"><div><h4>À apporter par minute</h4>${lines(p.sources.map((s) => [goodName(s.good), nf(s.need * n)]))}</div>
    <div><h4>Usine${n > 1 ? ` (${n} étages)` : ''}</h4>${lines([['Production', `${nf(p.goods[0].rate * n, 2)}/min`], ['Terrain', `${f.w} × ${f.l} fondations`], ...(n > 1 ? [["Hauteur d'un étage", `${nf(f.height)} m`] as [string, string]] : []), ['Électricité', `${nf(p.power * n)} MW`], ...kinds].map(([a, b]) => [a, String(b)]))}</div></div>
    ${p.by.length ? `<p class="warn">Sous-produits à évacuer, sinon l'usine se bloquera une fois leur stockage plein : ${esc(p.by.map(([g, q]) => `${goodName(g)} ${nf(q * n)}/min`).join(', '))}.</p>` : ''}${r.notes.map((t) => `<p class="warn">${esc(t)}</p>`).join('')}`;
  $<HTMLButtonElement>('std-go').disabled = false;
}
stdDialog.addEventListener('input', (e) => {
  const f = e.target as HTMLInputElement;
  if (f.name === 'std-size') { std.n = Number(f.value); return stdSearch(); }
  if (f.id === 'std-copies') { std.copies = Math.floor(f.valueAsNumber) || 0; return stdSizes.length ? stdSearch() : undefined; }
  if (f.id === 'std-good') std.good = f.value;
  else if (f.id === 'std-origin') std.origin = f.value as Origin;
  else if (f.id === 'std-belt') std.belt = f.value;
  else if (f.id === 'std-pipe') std.pipe = f.value;
  else return;
  stdRefresh();
});
$('std-result').addEventListener('click', (e) => { if ((e.target as HTMLElement).id === 'std-parts') { std.origin = 'parts'; $<HTMLSelectElement>('std-origin').value = 'parts'; stdRefresh(); } });
$('std-cancel').addEventListener('click', () => stdDialog.close());
stdDialog.addEventListener('close', () => { if (stdDialog.open) return; clearTimeout(stdTimer); stopWork(); });
stdDialog.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!stdMade) return;
  const made = stdMade, names = new Set(Object.values(index)), name = made.plan.name;
  for (let i = 2; names.has(made.plan.name); i++) made.plan.name = `${name} (${i})`;
  stdDialog.close();
  open(M.uid(), made.plan);
  toast(['Usine standard créée. « Modifier », à droite, permet de l\'adapter.', ...made.notes].join(' '));
});
on('std-open', openStandard); on('std-empty', openStandard);

/* ----- Réglages de l'usine ----- */

const plantDialog = $<HTMLDialogElement>('plant');
let thenLine = false;
const field = (id: string) => $<HTMLInputElement>(id);
/** `next` : enchaîner sur la première ligne de production. */
function openPlant(next = false) {
  setTool({ k: 'select' });
  const f = plan.factory ?? newFactory();
  thenLine = next || !plan.factory;
  field('plant-w').value = String(f.w); field('plant-l').value = String(f.l); field('plant-floors').value = String(f.floors); field('plant-height').value = String(f.height);
  $<HTMLSelectElement>('plant-slab').value = f.slab;
  field('plant-ground').value = String(f.ground ?? ''); field('plant-outside').checked = f.outside;
  $('plant-go').textContent = plan.factory ? 'Appliquer' : "Créer l'usine";
  $('plant-error').textContent = ''; $<HTMLButtonElement>('plant-go').disabled = false;
  plantSizes(); plantDialog.showModal();
}
const plantValues = () => ({ ground: field('plant-ground').value ? field('plant-ground').valueAsNumber : undefined, outside: field('plant-outside').checked, w: Math.floor(field('plant-w').valueAsNumber), l: Math.floor(field('plant-l').valueAsNumber), floors: Math.floor(field('plant-floors').valueAsNumber), height: field('plant-height').valueAsNumber });
function plantSizes() {
  const v = plantValues();
  $('plant-w-m').textContent = v.w > 0 ? `(${nf(v.w * FOUNDATION, 0)} m)` : ''; $('plant-l-m').textContent = v.l > 0 ? `(${nf(v.l * FOUNDATION, 0)} m)` : '';
}
plantDialog.addEventListener('input', plantSizes);
$('plant-cancel').addEventListener('click', () => plantDialog.close());
plantDialog.addEventListener('close', stopWork);
plantDialog.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const v = plantValues(), fail = (t: string) => { $('plant-error').textContent = t; $<HTMLButtonElement>('plant-go').disabled = false; };
  if (!(v.w >= 1 && v.l >= 1 && v.w <= 200 && v.l <= 200)) return fail('Le terrain doit faire de 1 à 200 fondations de côté.');
  if (!(v.floors >= 1 && v.floors <= M.MAX_FLOORS)) return fail(`Choisissez de 1 à ${M.MAX_FLOORS} étages.`);
  if (!(v.height >= M.MIN_HEIGHT && v.height <= 100)) return fail(`La hauteur d'un étage va de ${M.MIN_HEIGHT} à 100 m.`);
  if (v.ground !== undefined && !(v.ground >= M.MIN_HEIGHT && v.ground <= 100)) return fail(`La hauteur du rez-de-chaussée va de ${M.MIN_HEIGHT} à 100 m.`);
  let { x, y, z } = plan.factory ?? newFactory();
  if (!plan.factory) {
    // Nouveau terrain : à côté de ce qui est déjà posé.
    const there = M.union(Object.values(plan.items).map(M.boxOf));
    y = level;
    if (there) { x = Math.ceil((there.x1 + 8) / FOUNDATION) * FOUNDATION; z = Math.floor(there.z0 / FOUNDATION) * FOUNDATION; }
  }
  $<HTMLButtonElement>('plant-go').disabled = true; $('plant-error').textContent = 'Mise à jour de l\'usine…';
  work({ factory: { ...v, x, y, z, slab: $<HTMLSelectElement>('plant-slab').value as Factory['slab'] } }, (r) => {
    if (isError(r)) return fail(r.error);
    plantDialog.close();
    const first = thenLine && !r.plan.factory!.lines.length;
    adopt(r, r.also.length ? `Usine mise à jour. Lignes refaites pour tenir : ${r.also.join(', ')}.` : first ? 'Usine créée.' : 'Usine mise à jour.');
    fit();
    if (first) openLine();
  });
});
on('site-open', () => openPlant()); on('site-empty', () => openPlant(true));

/* ----- Panneau de l'usine ----- */

function showStorey(i: number | null) {
  storey = i;
  if (i !== null && plan.factory) setLevel(floorY(plan.factory, i)); else sync();
  factoryPanel(); panels();
}
const floorThe = (i: number) => (plan.factory!.floors === 1 ? "l'usine" : i ? `l'étage ${i}` : 'le rez-de-chaussée');
/** Rien à retirer à cet étage. */
const bare = (i: number) => { const f = plan.factory!; return !f.lines.some((l) => l.floor === i) && (i > 0 || !f.stocks.length) && !handmade(plan, i).size; };
/** Vide un étage après confirmation, qui dit ce qui disparaît et ce que cela change ailleurs. */
function emptyFloor(i: number) {
  const f = plan.factory!, gone = f.lines.filter((l) => l.floor === i), rest = f.lines.filter((l) => l.floor !== i), own = handmade(plan, i).size;
  const what = [gone.length && `${gone.length} ligne(s) de production`, !i && f.stocks.length && `${f.stocks.length} stock(s)`, own && `${own} élément(s) posé(s) à la main`].filter(Boolean).join(', ');
  const cut = new Set([...gone.map((l) => l.id), ...(i ? [] : f.stocks.map((s) => s.id))]);
  const users = rest.filter((l) => Object.values(l.avail).some((a) => a.from && cut.has(a.from))).map((l) => l.name);
  const notes = [users.length && `À alimenter ensuite depuis l'extérieur : ${users.join(', ')}.`, !i && f.collect && rest.length && 'Les produits des autres étages garderont un conteneur au rez-de-chaussée.'].filter(Boolean);
  if (!confirm([`Vider ${floorThe(i)} ?`, `Seront supprimés : ${what}.`, ...notes, '(Ctrl+Z annule)'].join('\n'))) return;
  setTool({ k: 'select' });
  const text = floorThe(i);
  run({ empty: i }, `${text[0].toUpperCase()}${text.slice(1)} : tout a été retiré.`);
}
const lineOfItem = (id: string) => plan.factory?.lines.find((l) => l.ids.includes(id));
function factoryPanel() {
  const f = plan.factory, el = $('factory');
  if (!f) { el.innerHTML = '<p class="note">Définissez un terrain et des étages pour y ajouter des lignes de production modifiables.</p><button data-u="plant">Créer une usine</button>'; return; }
  const tab = (v: string, text: string, on: boolean) => `<button data-storey="${v}"${on ? ' class="on"' : ''} aria-pressed="${on}">${text}</button>`;
  const from = (l: Production) => [...new Set(Object.values(l.avail).flatMap((a) => f.lines.filter((k) => k.id === a.from).map((k) => k.name))), ...(Object.values(l.avail).some((a) => f.stocks.some((s) => s.id === a.from)) ? ['les stocks'] : [])];
  const more = (what: string, name: string, data = '') => `<button class="more" data-u="${what}"${data} aria-haspopup="menu" aria-label="Autres actions : ${esc(name)}" title="Autres actions">⋯</button>`;
  const card = (l: Production) => `<div class="line"><div class="bar"><button class="card-name" data-u="select" data-id="${l.id}" title="Sélectionner et cadrer cette ligne">${esc(l.name)}</button><button data-u="edit" data-id="${l.id}">Modifier</button>${more('line-menu', l.name, ` data-id="${l.id}"`)}</div>
    ${describe(plan, l).map((g) => `<div class="${g.rate !== undefined && g.rate < g.asked - 0.01 ? 'warn' : 'note'}">${esc(g.name)} : ${g.rate === undefined ? `${nf(g.asked, 2)}/min` : g.rate < g.asked - 0.01 ? `${nf(g.rate, 2)} sur ${nf(g.asked, 2)}/min` : `${nf(g.rate, 2)}/min`}</div>`).join('')}
    ${from(l).length ? `<div class="note">Alimentée par ${esc(from(l).join(', '))}</div>` : ''}</div>`;
  const short = (s: M.Stock) => s.way === 'in' && useOf(plan, s) > supplyOf(s) + 0.1;
  const pile = (s: M.Stock) => { const used = useOf(plan, s), n = s.ids.length / 3; return `<div class="${short(s) ? 'warn' : 'note'}">${esc(goodName(s.good))} : ${s.way === 'in' ? `${nf(used)} sur ${nf(supplyOf(s))}/min` : `${nf(used)}/min`}${n > 1 ? `, ${n} conteneurs` : ''}</div>`; };
  const ins = f.stocks.filter((s) => s.way === 'in'), outs = f.stocks.filter((s) => s.way === 'out'), lack = ins.filter(short);
  const heap = (list: M.Stock[], title: string) => (list.length ? `<h5>${title}</h5>${list.map(pile).join('')}` : '');
  const count = (n: number, word: string) => (n ? [`${n} ${word}${n > 1 ? 's' : ''}`] : []);
  // Un arrivage insuffisant reste visible même quand la liste est repliée.
  const stocks = `<div class="line"><div class="bar"><b>Stocks</b><button data-u="stock">${f.stocks.length ? 'Modifier' : 'Préparer'}</button></div>${f.stocks.length
    ? `${unfolded.has('stocks') ? '' : `<div class="lack">${lack.map(pile).join('')}</div>`}${fold('stocks', [...count(ins.length, 'arrivage'), ...count(outs.length, 'produit')].join(', '), heap(ins, 'Arrivages, utilisés') + heap(outs, 'Produits rangés'))}`
    : '<div class="note">Ce qui arrive dans l\'usine et ce qu\'elle produit.</div>'}</div>`;
  const floors = Array.from({ length: f.floors }, (_, i) => f.floors - 1 - i).filter((i) => storey === null || storey === i);
  el.innerHTML = `<div class="bar"><span class="note">${f.w} × ${f.l} fondations${f.floors > 1 ? `, ${f.floors} étages` : ''}</span><button class="drop" data-u="plant-menu" aria-haspopup="menu">Actions</button></div>
    ${f.floors > 1 ? `<div class="floors" role="group" aria-label="Étage affiché">${tab('', 'Tout', storey === null)}${Array.from({ length: f.floors }, (_, i) => tab(String(i), i ? String(i) : 'RDC', storey === i)).join('')}</div>` : ''}
    ${floors.map((i) => `<section><div class="bar"><h4>${f.floors > 1 ? floorName(i) : 'Lignes de production'}</h4><button data-u="add" data-floor="${i}" title="Ajouter une ligne de production">+ Ligne</button>${bare(i) ? '' : more('floor-menu', floorThe(i), ` data-floor="${i}"`)}</div>${i ? '' : stocks}${f.lines.filter((l) => l.floor === i).map(card).join('')}</section>`).join('')}`;
}
/** Actions moins courantes, rangées derrière « Actions » et « ⋯ ». */
function plantEntries(f: Factory): Entry[][] {
  return [
    [{ text: "Réglages de l'usine", run: () => openPlant() }],
    [
      ...(f.lines.length > 1 ? [{ text: 'Tout ranger', title: 'Refait toutes les lignes, pour mieux remplir le terrain', run: () => run({ all: true }, 'Usine rangée.') }] : []),
      ...(f.links.length ? [{ text: 'Refaire les liaisons', title: 'Recalcule les convoyeurs entre les lignes, par exemple après en avoir déplacé une', run: () => run({}, 'Liaisons refaites.') }] : []),
    ],
    [
      { text: "Pivoter d'un quart de tour", title: "Fait pivoter toute l'usine, dans le sens horaire", run: () => turnPlant(1, "Usine pivotée d'un quart de tour.") },
      { text: 'Faire un demi-tour', title: 'Ce qui sortait en bas sort en haut', run: () => turnPlant(2, 'Usine retournée.') },
    ],
  ];
}
function dropLine(l: Production) {
  const users = plan.factory!.lines.filter((k) => Object.values(k.avail).some((a) => a.from === l.id)).map((k) => k.name);
  if (!confirm(`Supprimer « ${l.name} » ?${users.length ? ` ${users.join(', ')} devra être alimentée depuis l'extérieur.` : ''} (Ctrl+Z annule)`)) return;
  run({ drop: [l.id] }, 'Ligne supprimée.');
}
const lineEntries = (l: Production): Entry[][] => [
  [
    { text: 'Sélectionner et cadrer', run: () => selectLine(l) },
    { text: 'Dupliquer', run: () => openLine({ ...structuredClone(l), id: M.uid(), name: `${l.name} (copie)`.slice(0, 40), zone: undefined, ids: [] }) },
  ],
  [{ text: 'Supprimer', danger: true, run: () => dropLine(l) }],
];
/** Bloc affiché quand un élément d'une ligne est sélectionné. */
function ownerBlock(): string {
  const owners = new Set([...selection].map(lineOfItem));
  if (owners.size === 1 && [...owners][0]) {
    const l = [...owners][0]!;
    return `<div class="card"><b>${esc(l.name)}</b><p class="note">Ces éléments font partie de cette ligne de production. Les retouches faites à la main sont perdues quand la ligne est modifiée.</p><div class="acts"><button data-u="edit" data-id="${l.id}">Modifier la ligne</button><button data-u="select" data-id="${l.id}">Tout sélectionner</button></div></div>`;
  }
  const pile = plan.factory?.stocks.find((s) => [...selection].every((id) => s.ids.includes(id)));
  if (selection.size && pile) return `<div class="card"><b>${esc(stockName(pile))}</b><p class="note">${pile.way === 'in' ? 'Arrivage' : 'Produit de l\'usine'}. Vous pouvez déplacer ce conteneur avec son passage, puis « Refaire les liaisons » (onglet Usine, « Actions »).</p><div class="acts"><button data-u="stock">Modifier les stocks</button></div></div>`;
  return selection.size && [...selection].every((id) => plan.factory?.links.includes(id)) ? '<div class="card"><b>Liaison entre lignes</b><p class="note">Refaite automatiquement quand une ligne change.</p></div>' : '';
}
function selectLine(l: Production) {
  if (storey !== null && storey !== l.floor) showStorey(l.floor);
  selection.clear(); for (const id of l.ids) if (plan.items[id] || plan.lines[id]) selection.add(id);
  stay = true; refresh(); fit(selection);
}
function factoryClick(e: MouseEvent) {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-u], [data-storey]'), f = plan.factory;
  if (!b) return;
  if (b.dataset.storey !== undefined) return showStorey(b.dataset.storey === '' ? null : Number(b.dataset.storey));
  const u = b.dataset.u;
  if (u === 'plant') return openPlant();
  if (!f) return;
  const l = f.lines.find((k) => k.id === b.dataset.id);
  if (u === 'stock') openStocks();
  else if (u === 'add') openLine(undefined, Number(b.dataset.floor));
  else if (u === 'edit' && l) openLine(l);
  else if (u === 'select' && l) selectLine(l);
  else {
    const r = b.getBoundingClientRect(), at = (title: string, groups: Entry[][]) => showMenu(title, groups, r.left, r.bottom + 4), i = Number(b.dataset.floor);
    if (u === 'plant-menu') at('', plantEntries(f));
    else if (u === 'line-menu' && l) at(l.name, lineEntries(l));
    else if (u === 'floor-menu') at('', [[{ text: `Vider ${floorThe(i)}`, title: 'Retire tout ce qui se trouve à cet étage, pour recommencer', danger: true, run: () => emptyFloor(i) }]]);
  }
}
/** Pivote l'usine entière, telle quelle ; signale ce qu'elle heurte désormais autour d'elle. */
function turnPlant(r: number, text: string) {
  setTool({ k: 'select' });
  const before = analysis.problems.length;
  plan = turnFactory(plan, r); selection.clear(); commit(); fit();
  toast(analysis.problems.length > before ? `${text} Elle gêne maintenant ce qui l'entoure : voir l'onglet « Contrôles », ou Ctrl+Z.` : text);
}
$('factory').addEventListener('click', factoryClick); $('inspector').addEventListener('click', factoryClick);
/** Modification directe, sans fenêtre : l'usine n'est pas modifiable pendant le calcul. */
function run(change: Change, text: string) {
  const wait = $<HTMLDialogElement>('busy');
  wait.showModal();
  work(change, (r) => { wait.close(); if (isError(r)) toast(r.error); else adopt(r, r.also.length ? `${text} Lignes refaites : ${r.also.join(', ')}.` : text); });
}
$('busy').addEventListener('cancel', stopWork);

/* ----- Stocks du rez-de-chaussée ----- */

const stockDialog = $<HTMLDialogElement>('stock');
let piles: M.Stock[] = [];
const allGoods = [...GOODS.values()].sort((a, b) => a.fr.localeCompare(b.fr, 'fr'));
function openStocks() {
  const f = plan.factory!;
  setTool({ k: 'select' });
  piles = structuredClone(f.stocks);
  field('stock-collect').checked = f.collect || !f.stocks.length;
  $('stock-error').textContent = ''; $<HTMLButtonElement>('stock-go').disabled = false;
  stockRows(); stockDialog.showModal();
}
/** Ressources que les lignes font venir de l'extérieur sans passer par un stock. */
function missing(): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of plan.factory!.lines) {
    let parts: ReturnType<typeof outline> = [];
    try { parts = outline(l); } catch { continue; }
    for (const s of parts) if (!s.recipe && !l.avail[s.good]?.from && !l.avail[s.good]?.apart && !piles.some((k) => k.way === 'in' && k.good === s.good)) out.set(s.good, (out.get(s.good) ?? 0) + s.rate);
  }
  return out;
}
function stockRows() {
  const focus = (document.activeElement as HTMLElement | null)?.dataset.key;
  for (const way of ['in', 'out'] as const) {
    const list = piles.filter((s) => s.way === way), into = way === 'in';
    const row = (s: M.Stock) => {
      const wet = GOODS.get(s.good)!.fluid, name = esc(goodName(s.good)), key = (k: string) => `data-id="${s.id}" data-p="${k}" data-key="${k}${s.id}"`, was = plan.factory!.stocks.find((k) => k.id === s.id && k.good === s.good);
      const goods = allGoods.filter((g) => g.id === s.good || !list.some((k) => k.good === g.id));
      const n = into ? loadsOf(s).length : 0;
      return `<tr><td><select ${key('good')} aria-label="Objet"${s.auto ? ' disabled' : ''}>${goods.map((g) => option(g.id, g.fr, g.id === s.good)).join('')}</select></td>
        ${into ? `<td><input ${key('q')} type="number" min="0" step="any" value="${s.q ?? ''}" placeholder="${nf(supplyOf({ ...s, q: undefined }))}" aria-label="Quantité par minute : ${name}"></td>` : ''}
        <td><input ${key('n')} type="number" min="1" max="${M.MAX_STOCK}" step="1" value="${s.n ?? ''}" placeholder="${into ? n : 'auto'}" aria-label="Nombre de conteneurs : ${name}"></td>
        <td><select ${key('line')} aria-label="${wet ? 'Tuyau' : 'Convoyeur'} de chaque conteneur : ${name}">${lineOptions(wet ? 'pipe' : 'belt', s.line)}</select></td>
        <td><select ${key('t')} aria-label="Bâtiment : ${name}">${M.STOCK_TYPES[wet ? 'pipe' : 'belt'].map((t) => option(t, BUILDINGS.get(t)!.name, t === s.t)).join('')}</select></td>
        <td><select ${key('side')} aria-label="Côté de l'usine : ${name}">${Object.entries(SIDE_NAMES).map(([k, t]) => option(k, t, k === s.side)).join('')}</select></td>
        <td>${was ? `${nf(useOf(plan, was))}/min` : '–'}</td><td>${s.auto ? '' : `<button type="button" data-cut="${s.id}" aria-label="Retirer ${name}">Retirer</button>`}</td></tr>`;
    };
    $(`stock-${way}`).innerHTML = list.length ? `<div class="stock-table"><table><thead><tr><th>Objet</th>${into ? '<th>Arrivage/min</th>' : ''}<th>Conteneurs</th><th>Convoyeur de chacun</th><th>Bâtiment</th><th title="Vu de dessus, en 2D">Côté de l'usine</th><th>${into ? 'Utilisé' : 'Reçu'}</th><th></th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>` : '';
  }
  $('stock-out-note').textContent = field('stock-collect').checked ? 'Un conteneur est ajouté pour chaque produit. Si une autre ligne se sert du produit, seul le surplus descend.' : 'Seuls les produits de cette liste descendent au rez-de-chaussée.';
  $('stock-needs').hidden = !missing().size;
  if (focus) stockDialog.querySelector<HTMLElement>(`[data-key="${focus}"]`)?.focus();
}
function addStock(way: M.Stock['way'], good?: string, q?: number) {
  const taken = new Set(piles.filter((s) => s.way === way).map((s) => s.good)), usual = way === 'in' ? ['OreIron', 'OreCopper', 'Stone', 'Coal'] : plan.factory!.lines.flatMap((l) => l.goods.map((g) => g.good));
  const s = newStock(way, good ?? usual.find((g) => !taken.has(g)) ?? allGoods.find((g) => !taken.has(g.id))!.id), like = plan.factory!.lines[0];
  if (like) s.line = GOODS.get(s.good)!.fluid ? like.pipe : like.belt;
  if (q) s.q = q;
  piles.push(s);
  return s;
}
for (const way of ['in', 'out'] as const) $(`stock-add-${way}`).addEventListener('click', () => { const s = addStock(way); stockRows(); stockDialog.querySelector<HTMLElement>(`[data-key="good${s.id}"]`)?.focus(); });
$('stock-needs').addEventListener('click', () => { for (const [g, q] of missing()) addStock('in', g, Math.ceil(q)); stockRows(); });
stockDialog.addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).dataset.cut;
  if (id) { piles = piles.filter((s) => s.id !== id); stockRows(); }
});
stockDialog.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement, s = piles.find((k) => k.id === el.dataset.id), v = el.valueAsNumber;
  if (el.id === 'stock-collect') return stockRows();
  if (!s) return;
  delete s.auto;
  switch (el.dataset.p) {
    case 'good': { const wet = GOODS.get(s.good)!.fluid; s.good = el.value; if (GOODS.get(el.value)!.fluid !== wet) { const { line, t } = newStock(s.way, el.value); s.line = line; s.t = t; } break; }
    case 'q': if (v > 0) s.q = v; else delete s.q; break;
    case 'n': if (v >= 1) s.n = Math.min(M.MAX_STOCK, Math.ceil(v)); else delete s.n; break;
    case 'line': s.line = el.value; break;
    case 't': s.t = el.value; break;
    case 'side': s.side = el.value as M.Side; break;
  }
  stockRows();
});
$('stock-cancel').addEventListener('click', () => stockDialog.close());
stockDialog.addEventListener('close', stopWork);
stockDialog.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const over = piles.find((s) => s.way === 'in' && loadsOf(s).length > M.MAX_STOCK), fail = (t: string) => { $('stock-error').textContent = t; $<HTMLButtonElement>('stock-go').disabled = false; };
  if (over) return fail(`${goodName(over.good)} : il faudrait plus de ${M.MAX_STOCK} conteneurs. Choisissez un convoyeur plus rapide.`);
  $<HTMLButtonElement>('stock-go').disabled = true; $('stock-error').textContent = 'Mise à jour de l\'usine…';
  work({ stocks: piles, factory: { collect: field('stock-collect').checked } }, (r) => {
    if (isError(r)) return fail(r.error);
    stockDialog.close();
    adopt(r, `Stocks mis à jour.${r.also.length ? ` Lignes refaites : ${r.also.join(', ')}.` : ''}`);
  });
});

/* ----- Ligne de production ----- */

const siteDialog = $<HTMLDialogElement>('site');
let site: Production = newLine(newFactory(), 0, '');
/** Lignes à agrandir en même temps : objet -> quantité voulue de la ligne qui le fournit. */
const raised = new Map<string, number>();
const siteMadeBy: Record<string, string> = {};
/** Nouvelle ligne : prend d'office dans les stocks ce qui s'y trouve. */
let fresh = false;
let siteTimer = 0, result: Outcome | null = null;
/** Étape affichée, et ligne déjà dans l'usine (« Appliquer » reste alors accessible partout). */
let siteStep = 0, siteKnown = false;
const siteTabs = [...document.querySelectorAll<HTMLElement>('#site-nav button')], siteSections = [...document.querySelectorAll<HTMLElement>('#site-steps > section')];
const stepName = (i: number) => siteTabs[i].textContent!.slice(3);
function goStep(i: number, focus = true) {
  siteStep = i;
  siteSections.forEach((s, k) => { s.hidden = k !== i; });
  siteTabs.forEach((t, k) => { if (k === i) t.setAttribute('aria-current', 'step'); else t.removeAttribute('aria-current'); });
  const last = i === siteTabs.length - 1;
  $('site-back').hidden = !i; $('site-next').hidden = last; $('site-go').hidden = !last && !siteKnown;
  $('site-next').classList.toggle('on', !siteKnown);
  $('site-steps').scrollTop = 0;
  if (focus) siteSections[i].querySelector<HTMLElement>('h3')!.focus();
}
/** Étape où corriger une impossibilité, d'après son message. */
const fixStep = (text: string) => (/Ressources insuffisantes|il manque|boucle/.test(text) ? 1 : /quantité|au moins un produit|recette|être fabriqué|machines \(maximum|étage est trop bas|étage n'existe|ne reste plus de place/.test(text) ? 0 : 2);
/** Verdict du bandeau ; `fix` : étape à revoir. */
function siteState(html: string, fix?: number) {
  siteTabs.forEach((t, k) => t.classList.toggle('fix', k === fix));
  $('site-state').innerHTML = html + (fix === undefined ? '' : `<button type="button" data-step="${fix}">Voir « ${stepName(fix)} »</button>`);
}

function openLine(l?: Production, floor = storey ?? (plan.factory?.stocks.length && plan.factory.floors > 1 ? 1 : 0)) {
  const f = plan.factory;
  if (!f) return openPlant(true);
  setTool({ k: 'select' });
  const known = l && f.lines.some((k) => k.id === l.id);
  site = l ? structuredClone(l) : newLine(f, floor, M.uid());
  raised.clear(); fresh = !known; siteKnown = !!known;
  $('site-title').textContent = known ? 'Modifier la ligne de production' : 'Ajouter une ligne de production';
  $('site-go').textContent = known ? 'Appliquer' : 'Ajouter la ligne';
  field('site-name').value = site.name;
  $('site-floor').innerHTML = Array.from({ length: f.floors }, (_, i) => option(String(i), floorName(i), i === site.floor)).join('');
  $('site-belt').innerHTML = lineOptions('belt', site.belt); $('site-pipe').innerHTML = lineOptions('pipe', site.pipe);
  $<HTMLSelectElement>('site-priority').value = site.priority ? '1' : '';
  field('site-shrink').checked = site.shrink;
  $<HTMLSelectElement>('site-shards').value = site.shards; field('site-shard-max').value = String(site.shardMax ?? '');
  for (const k of ['enter', 'leave'] as const) $<HTMLSelectElement>(`site-${k}`).value = site[k];
  field('site-auto').checked = !site.zone;
  $('site-replace').hidden = !known;
  // Tout redescend au stock : le choix général ne sert à rien.
  $('site-leave').parentElement!.hidden = f.collect;
  siteZone(); siteGoods(); sitePreview(); goStep(0, false); siteDialog.showModal();
  $('site-goods').querySelector<HTMLElement>('select')?.focus();
}
function siteZone() {
  $('site-zone').hidden = !site.zone;
  if (site.zone) for (const k of ['x', 'z', 'w', 'l'] as const) field(`zone-${k}`).value = String(site.zone[k]);
}
const doorOptions = (cur: M.Door | undefined, base: M.Door, down = false) => [option('auto', down ? 'Stock du rez-de-chaussée' : `${{ '': 'Conteneur', wall: 'Mur', floor: 'Sol' }[base]} (par défaut)`, cur === undefined), option('', 'Conteneur', cur === ''), option('wall', 'Mur', cur === 'wall'), option('floor', 'Sol', cur === 'floor')].join('');
/** Lignes qui prennent un produit de celle-ci. */
const clientsOf = (g: string) => plan.factory!.lines.filter((k) => k.id !== site.id && k.avail[g]?.from === site.id);
const recipeOptions = (good: string, cur: string | undefined) => makersOf(good).map((r) => option(r.id, `${shortName(BUILDINGS.get(r.m)!.name)}${r.id === defaultChoice(good) ? '' : ` (${r.fr})`} ← ${r.in.map(([g]) => goodName(g)).join(', ')}`, r.id === cur)).join('');
function siteGoods() {
  const list = targets();
  $('site-goods').innerHTML = site.goods.map((g, i) => {
    const clients = clientsOf(g.good), need = clients.length ? demandOn(plan, site, g.good) : 0;
    return `<div class="site-good"><label>Produit<select data-good-at="${i}" aria-label="Produit ${i + 1}">${list.map((t) => option(t.id, t.fr, t.id === g.good)).join('')}</select></label>
    <label>Quantité/min<input data-rate-at="${i}" type="number" min="0.01" step="any" value="${g.rate || ''}" aria-label="Quantité par minute du produit ${i + 1}"></label>
    ${clients.length ? `<span class="note">vers ${esc(clients.map((c) => c.name).join(', '))} (${nf(need, 2)}/min)</span>` : `<label>Sortie du produit<select data-door-at="${i}">${doorOptions(g.door, site.leave, collected(plan.factory!, { ...site, goods: [{ ...g, door: undefined }] }, g.good))}</select></label>`}
    ${site.goods.length > 1 ? `<button type="button" data-drop="${i}" aria-label="Retirer le produit ${i + 1}">Retirer</button>` : ''}
    ${makersOf(g.good).length > 1 ? `<label class="made">Recette<select data-made="${g.good}" aria-label="Recette du produit ${i + 1}">${recipeOptions(g.good, recipeFor(g.good, site.choices))}</select></label>` : ''}</div>`;
  }).join('');
}
/** Lignes pouvant fournir un objet, avec ce qu'elles ont encore de libre. */
function suppliers(g: string): { line: Owner & { goods?: Production['goods'] }; free: number }[] {
  const f = plan.factory!, piles = f.stocks.filter((s) => s.way === 'in' && s.good === g);
  return [...piles.map((s) => ({ line: ownerOf(s), free: Math.max(0, supplyOf(s) - demandOn(plan, s, g, site.id)) })), ...f.lines.filter((k) => k.id !== site.id && !suppliersOf(f, k.id).has(site.id) && (madeByLine(plan, k).has(g) || k.goods.some((p) => p.good === g)))
    .map((line) => ({ line, free: Math.max(0, (madeByLine(plan, line).get(g) ?? 0) - demandOn(plan, line, g, site.id)) }))];
}
/** Prend dans les stocks ce dont la ligne a besoin ; une ligne neuve y prend aussi ce qu'elle saurait fabriquer. */
function useStocks() {
  for (let k = 0; fresh && k < 10; k++) {
    let parts: ReturnType<typeof outline> = [];
    try { parts = outline(site); } catch { return; }
    const next = parts.find((s) => s.recipe && site.choices[s.good] === undefined && plan.factory!.stocks.some((o) => o.way === 'in' && o.good === s.good) && site.goods.every((g) => g.good !== s.good));
    if (!next) break;
    site.choices[next.good] = EXTERNAL;
  }
  attach(plan.factory!, site);
}
/** Tableau des objets nécessaires, puis recherche de l'implantation. */
function sitePreview() {
  $('site-shard-field').hidden = !site.shards;
  const focus = document.activeElement as HTMLElement | null, at = focus?.dataset.key;
  useStocks();
  let parts: ReturnType<typeof outline> = [];
  try { parts = outline(site); } catch { /* l'erreur est affichée par la recherche */ }
  const short: string[] = [];
  const row = (s: (typeof parts)[number]) => {
    const makers = makersOf(s.good), cur = s.recipe ?? EXTERNAL, name = esc(goodName(s.good)), a = site.avail[s.good] ?? {}, from = suppliers(s.good);
    // Une seule liste pour l'origine : fabriqué ici (recettes), reçu d'une autre ligne, ou venu de l'extérieur.
    const origin = [...makers.length || from.length ? [`<optgroup label="Reçu">${option(EXTERNAL, "Vient de l'extérieur", cur === EXTERNAL && !a.from)}${from.map(({ line, free }) => option(`@${line.id}`, `${line.goods ? `${line.name}, ${floorName(line.floor).toLowerCase()}` : 'Stock du rez-de-chaussée'} (${nf(free)}/min libres)`, a.from === line.id)).join('')}</optgroup>`] : [],
      ...(makers.length ? [`<optgroup label="Fabriqué dans cette ligne">${recipeOptions(s.good, cur)}</optgroup>`] : [])];
    const linked = from.find(({ line }) => line.id === a.from), own = !s.recipe;
    if (linked && own && linked.free < s.rate - 0.01) {
      const up = raised.has(s.good), fix = linked.line.goods?.some((g) => g.good === s.good);
      short.push(`<p class="warn">${esc(linked.line.name)} n'a que ${nf(linked.free, 2)} ${name}/min de libre, il en faut ${nf(s.rate, 2)}. ${fix ? `<label><input type="checkbox" data-raise="${s.good}"${up ? ' checked' : ''}> Augmenter sa production en même temps</label>` : ''}</p>`);
    } else raised.delete(s.good);
    const cell = (k: 'q' | 'n', label: string, what: string, empty: string) => `<label>${label}<input type="number" min="${k === 'n' ? 1 : 0}" step="${k === 'n' ? 1 : 'any'}" data-key="${k}${s.good}" data-avail="${k}" data-res="${s.good}" value="${a[k] ?? ''}" placeholder="${empty}" aria-label="${what} : ${name}"></label>`;
    return `<div class="site-part"><span>${name}</span><span class="q">${nf(s.rate, 2)}/min</span>${origin.length ? `<select data-key="r${s.good}" data-recipe="${s.good}" aria-label="Origine de ${name}">${origin.join('')}</select>` : '<span>Matière première</span>'}
      ${!own ? '' : `<div class="more">${linked ? '<span class="note">Reliée automatiquement</span>' : `<label>Arrivée<select data-key="d${s.good}" data-door="${s.good}" aria-label="Arrivée de ${name}">${doorOptions(a.door, site.enter)}</select></label>`}${cell('q', 'Disponible/min', 'Quantité disponible par minute', 'illimité')}${cell('n', 'Entrées maximum', "Nombre d'entrées maximal", 'auto')}</div>`}</div>`;
  };
  const ingots = parts.filter((s) => isIngot(s.good)), made = parts.filter((s) => s.recipe).map(row).join(''), brought = parts.filter((s) => !s.recipe).map(row).join('');
  const bars = ingots.length ? `<label class="check"><input type="checkbox" data-key="ingots" id="site-ingots"${ingots.every((s) => !s.recipe) ? ' checked' : ''}> Faire venir les lingots</label>` : '';
  $('site-parts').innerHTML = !parts.length ? '<p class="note">Choisissez d\'abord un produit et une quantité.</p>' : `${short.join('')}${made ? `<div class="site-head"><h4>Fabriqué dans la ligne</h4>${bars}</div>${made}` : ''}
    ${brought ? `<div class="site-head"><h4>À faire venir</h4>${made ? '' : bars}</div>${brought}` : ''}`;
  if (at) siteDialog.querySelector<HTMLElement>(`[data-key="${at}"]`)?.focus();
  siteSearch();
}
/** La ligne, et celles qu'il faut agrandir avec elle. */
function siteChange(): Change {
  const f = plan.factory!, parts = outline(site), more = new Map<string, Production>();
  const next = structuredClone(site);
  // Un objet qui n'est plus nécessaire, ou fabriqué ici, ne garde pas de liaison.
  for (const [g, a] of Object.entries(next.avail)) if (a.from && !parts.some((s) => s.good === g && !s.recipe)) delete a.from;
  for (const g of raised.keys()) {
    const need = parts.find((s) => s.good === g)?.rate, from = f.lines.find((l) => l.id === next.avail[g]?.from);
    if (!need || !from) continue;
    const up = more.get(from.id) ?? structuredClone(from), good = up.goods.find((k) => k.good === g);
    if (good) good.rate = Math.max(good.rate, Math.ceil((need + demandOn(plan, from, g, site.id)) * 100 - 1e-6) / 100);
    more.set(from.id, up);
  }
  return { lines: [...more.values(), next] };
}
function siteSearch() {
  clearTimeout(siteTimer); stopWork(); result = null;
  $<HTMLButtonElement>('site-go').disabled = true;
  $('site-result').innerHTML = '<p class="note">Recherche de la meilleure implantation…</p>';
  siteState('<p class="note">Recherche de la meilleure implantation…</p>');
  siteTimer = window.setTimeout(() => {
    let change: Change;
    try { change = siteChange(); } catch (e) { return siteShow({ error: (e as Error).message }); }
    work(change, siteShow);
  }, 350);
}
function siteShow(a: Reply) {
  const el = $('site-result');
  if (isError(a)) { el.innerHTML = `<p class="warn">${esc(a.error)}</p>`; siteState(`<p class="warn">Impossible : ${esc(a.error)}</p>`, fixStep(a.error)); return; }
  result = a;
  const p = a.placed[site.id], by = p.by.filter(([g]) => !collected(a.plan.factory!, site, g)), cut = p.goods.some((g) => g.rate < g.asked - 1e-6), up = Object.keys(a.placed).filter((id) => id !== site.id).map((id) => a.plan.factory!.lines.find((l) => l.id === id)!.name);
  const kinds = new Map<string, number>(), count = `${p.machines} machine${p.machines > 1 ? 's' : ''}, ${nf(p.power)} MW`;
  for (const s of p.steps) { const k = shortName(BUILDINGS.get(RECIPES.get(s.recipe)!.m)!.name); kinds.set(k, (kinds.get(k) ?? 0) + s.machines); }
  el.innerHTML = `<div class="site-sum"><div><h4>Production par minute</h4><table><thead><tr><th>Produit</th><th>Demandé</th><th>Retenu</th></tr></thead><tbody>${p.goods.map((g) => {
      const less = g.rate < g.asked - 1e-6;
      return `<tr><td>${esc(goodName(g.good))}${less ? `<div class="note">Limité par : ${esc(g.why.join(', '))}</div>` : ''}</td><td>${nf(g.asked, 2)}</td><td class="${less ? 'warn' : 'plus'}">${nf(g.rate, 2)}</td></tr>`; }).join('')}</tbody></table></div>
    <div><h4>À apporter par minute</h4><table><thead><tr><th>Ressource</th><th>Utilisé</th><th>Disponible</th><th>Entrées</th></tr></thead><tbody>${p.sources.map((s) =>
      `<tr><td>${esc(goodName(s.good))}</td><td>${nf(s.need)}</td><td>${s.limit === undefined ? '–' : nf(s.limit)}</td><td>${s.entries}</td></tr>`).join('')}</tbody></table></div>
    <div><h4>Machines</h4><table><tbody>${[...kinds].map(([k, n]) => `<tr><td>${esc(k)}</td><td>${n}</td></tr>`).join('')}</tbody></table></div>
    <div><h4>Installation</h4><table><tbody><tr><td>Étage</td><td>${floorName(site.floor)}</td></tr><tr><td>Emprise</td><td>${p.w} × ${p.l} m${p.blocks > 1 ? `, ${p.blocks} blocs` : ''}</td></tr><tr><td>Électricité</td><td>${nf(p.power)} MW</td></tr>${p.shards ? `<tr><td>Éclats de charge</td><td>${p.shards}</td></tr>` : ''}</tbody></table></div></div>
    ${cut ? `<p class="warn">Tout ne passe pas : la production a été réduite.${!site.shards && p.goods.some((g) => g.why.includes('place')) ? ' Des éclats de charge peuvent en faire tenir davantage : voir « Installation ».' : ''}</p>` : ''}
    ${up.length ? `<p class="note">Sera aussi refaite : ${esc(up.join(', '))}.</p>` : ''}${a.notes.map((n) => `<p class="warn">${esc(n)}</p>`).join('')}
    ${by.length ? `<p class="warn">Sous-produits à évacuer, sinon la ligne se bloquera une fois leur stockage plein : ${esc(by.map(([g, q]) => `${goodName(g)} ${nf(q)}/min`).join(', '))}. Une autre ligne peut les utiliser.</p>` : ''}`;
  const why = [...new Set(p.goods.flatMap((g) => (g.rate < g.asked - 1e-6 ? g.why : [])))], warned = a.notes.length + (by.length ? 1 : 0);
  if (cut) siteState(`<p class="warn">Production réduite. Limitée par : ${esc(why.join(', '))}</p><p class="note">${count}</p>`, why.some((w) => /place|machines au maximum/.test(w)) ? 2 : 1);
  else if (warned) siteState(`<p class="warn">Possible, avec ${warned > 1 ? `${warned} avertissements` : 'un avertissement'}</p><p class="note">${count}</p>`, siteStep === 3 ? undefined : 3);
  else siteState(`<p class="plus">Tout tient</p><p class="note">${count}</p>`);
  $<HTMLButtonElement>('site-go').disabled = false;
}
siteDialog.addEventListener('input', (e) => {
  const f = e.target as HTMLInputElement, z = f.id.match(/^zone-([xzwl])$/)?.[1] as 'x' | 'z' | 'w' | 'l' | undefined;
  if (f.id === 'site-name') { site.name = f.value.trim() || site.name; return; }
  if (z && site.zone) site.zone[z] = Math.max(0, Math.floor(f.valueAsNumber || 0));
  else if (f.dataset.rateAt) site.goods[Number(f.dataset.rateAt)].rate = f.valueAsNumber || 0;
  else return;
  sitePreview();
});
siteDialog.addEventListener('change', (e) => {
  const f = e.target as HTMLInputElement, d = f.dataset;
  const patch = (g: string, p: Production['avail'][string]) => { site.avail[g] = JSON.parse(JSON.stringify({ ...site.avail[g], ...p })); };
  if (d.goodAt) { site.goods[Number(d.goodAt)].good = f.value; siteGoods(); }
  else if (d.made) { site.choices[d.made] = f.value; patch(d.made, { from: undefined }); raised.delete(d.made); }
  else if (d.doorAt) { const g = site.goods[Number(d.doorAt)]; if (f.value === 'auto') delete g.door; else g.door = f.value as M.Door; }
  else if (d.door) patch(d.door, { door: f.value === 'auto' ? undefined : f.value as M.Door });
  else if (d.raise) { if (f.checked) raised.set(d.raise, 1); else raised.delete(d.raise); }
  else if (f.id === 'site-ingots') { for (const g of targets()) if (isIngot(g.id)) { setImported(g.id, f.checked, site.choices, siteMadeBy); if (!f.checked) { site.choices[g.id] ??= defaultChoice(g.id); patch(g.id, { from: undefined }); } } siteGoods(); }
  else if (d.recipe) {
    const link = f.value.startsWith('@') ? f.value.slice(1) : undefined;
    if (link || f.value === EXTERNAL) setImported(d.recipe, true, site.choices, siteMadeBy); else site.choices[d.recipe] = f.value;
    // « Extérieur » alors qu'un stock existe : un choix, à ne pas défaire.
    patch(d.recipe, { from: link, apart: f.value === EXTERNAL && plan.factory!.stocks.some((s) => s.way === 'in' && s.good === d.recipe) || undefined }); raised.delete(d.recipe);
    siteGoods(); // un produit voulu peut aussi servir de composant : même recette
  } else if (d.avail && d.res) {
    const v = d.avail === 'n' ? Math.ceil(f.valueAsNumber) : f.valueAsNumber;
    patch(d.res, { [d.avail]: v >= (d.avail === 'n' ? 1 : 0) ? v : undefined });
  } else if (f.id === 'site-floor') site.floor = Number(f.value);
  else if (f.id === 'site-auto') {
    const at = plan.factory!, box = areaOfLine(plan, site), u = FOUNDATION;
    if (f.checked) delete site.zone;
    else site.zone = box && at.lines.some((l) => l.id === site.id) ? { x: Math.max(0, Math.floor((box.x0 - at.x) / u)), z: Math.max(0, Math.floor((box.z0 - at.z) / u)), w: Math.ceil((box.x1 - at.x) / u) - Math.max(0, Math.floor((box.x0 - at.x) / u)), l: Math.ceil((box.z1 - at.z) / u) - Math.max(0, Math.floor((box.z0 - at.z) / u)) } : { x: 0, z: 0, w: at.w, l: at.l };
    siteZone();
  } else if (f.id === 'site-belt') site.belt = f.value;
  else if (f.id === 'site-pipe') site.pipe = f.value;
  else if (f.id === 'site-priority') site.priority = !!f.value;
  else if (f.id === 'site-shrink') site.shrink = f.checked;
  else if (f.id === 'site-enter' || f.id === 'site-leave') { site[f.id === 'site-enter' ? 'enter' : 'leave'] = f.value as M.Door; siteGoods(); }
  else if (f.id === 'site-shards') site.shards = f.value as Production['shards'];
  else if (f.id === 'site-shard-max') { if (f.valueAsNumber >= 0) site.shardMax = Math.floor(f.valueAsNumber); else delete site.shardMax; }
  else return;
  sitePreview();
});
$('site-goods').addEventListener('click', (e) => {
  const i = (e.target as HTMLElement).dataset.drop;
  if (i !== undefined) { site.goods.splice(Number(i), 1); siteGoods(); sitePreview(); }
});
$('site-add').addEventListener('click', () => {
  site.goods.push({ good: targets().find((g) => site.goods.every((k) => k.good !== g.id))!.id, rate: 10 });
  siteGoods(); sitePreview();
  $('site-goods').querySelector<HTMLElement>(`[data-good-at="${site.goods.length - 1}"]`)?.focus();
});
$('site-cancel').addEventListener('click', () => siteDialog.close());
$('site-back').addEventListener('click', () => goStep(siteStep - 1));
siteDialog.addEventListener('click', (e) => { const i = (e.target as HTMLElement).dataset.step; if (i !== undefined) goStep(Number(i)); });
// L'événement peut arriver en retard, la fenêtre étant déjà rouverte : ne pas arrêter la nouvelle recherche.
siteDialog.addEventListener('close', () => { if (siteDialog.open) return; clearTimeout(siteTimer); stopWork(); });
on('line-add', () => openLine());
siteDialog.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  // « Entrée » dans un champ passe à la suite, comme « Suivant ».
  if (siteStep < siteTabs.length - 1 && (e as SubmitEvent).submitter !== $('site-go')) return goStep(siteStep + 1);
  if (!result) return;
  const o = result, l = o.plan.factory!.lines.find((k) => k.id === site.id)!, first = o.plan.factory!.lines.length === 1;
  l.name = site.name.slice(0, 40);
  siteDialog.close();
  if (storey !== null && storey !== site.floor) storey = site.floor;
  showPane('plant');
  adopt(o, 'Ligne enregistrée. « Modifier », à droite, permet de la reprendre.');
  if (first) fit();
});

/* ================= Blueprints du jeu ================= */

const bpDialog = $<HTMLDialogElement>('bp'), bpSize = $<HTMLDialogElement>('bp-size');
/** Assistant lancé par le raccourci (`desktop/pont.mjs`) : lui seul peut écrire dans le dossier du jeu. */
const [, pontPort, pontToken] = location.hash.match(/^#pont=(\d+)\.([0-9a-f]+)$/) ?? [];
const pontUrl = (path: string) => `http://127.0.0.1:${pontPort}${path}?jeton=${pontToken}`;
// Gardée ouverte tant que la fenêtre vit : l'assistant s'arrête quand elle se ferme.
if (pontPort) new EventSource(pontUrl('/vie'));
async function pont<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(pontUrl(path), body ? { method: 'POST', body: JSON.stringify(body) } : undefined); }
  catch { throw new Error("L'assistant d'enregistrement ne répond plus. Fermez cette fenêtre et rouvrez-la par le raccourci."); }
  const o = await r.json() as T & { error?: string };
  if (!r.ok) throw new Error(o.error ?? 'Enregistrement refusé.');
  return o;
}
interface Session { name: string; plans: string[] }
let bp: { mk: Designer; zone: Zone; folder: string; sessions: Session[] } | null = null;
/** Dossier du jeu, tel qu'on peut le coller dans l'explorateur. */
const GAME_FOLDER = '%LOCALAPPDATA%\\FactoryGame\\Saved\\SaveGames\\blueprints';

$('bp-sizes').innerHTML = Object.entries(DESIGNERS).map(([id, d]) => `<button value="${id}"><b>${d.name}</b>${d.n * FOUNDATION} × ${d.n * FOUNDATION} × ${d.n * FOUNDATION} m</button>`).join('');
on('bp-open', () => {
  if (!Object.keys(plan.items).length) return toast("L'usine est vide : il n'y a rien à enregistrer.");
  bpSize.returnValue = ''; bpSize.showModal();
});
bpSize.addEventListener('close', () => { if (bpSize.returnValue in DESIGNERS) setTool({ k: 'frame', mk: bpSize.returnValue as Designer }); });

async function openBlueprint(mk: Designer) {
  const z = zone;
  if (!z || !z.items.length && !z.lines.length) return toast(z?.refused.size ? `Un blueprint ne peut pas contenir : ${[...z.refused.keys()].join(', ')}.` : 'Rien à enregistrer dans ce cadre.');
  bp = { mk, zone: z, folder: GAME_FOLDER, sessions: [] };
  const count = new Map<string, number>(), many = (n: number, one: string, more: string) => (n > 1 ? `${n} ${more}` : one);
  for (const i of z.items) { const n = M.defOf(i).name; count.set(n, (count.get(n) ?? 0) + 1); }
  const warn = [
    z.cut.length ? `${many(z.cut.length, 'Un élément ou une ligne dépasse', 'éléments ou lignes dépassent')} du cadre et ne ${z.cut.length > 1 ? 'seront' : 'sera'} pas dans le blueprint.` : '',
    z.refused.size ? `Impossible à mettre dans un blueprint : ${[...z.refused].map(([n, k]) => `${n}${k > 1 ? ` (${k})` : ''}`).join(', ')}.` : '',
    z.fast ? `${many(z.fast, 'Une machine tourne', 'machines tournent')} à plus de 100 % : ${z.fast > 1 ? 'elles seront enregistrées' : 'elle sera enregistrée'} à 100 %. Les éclats de charge et la cadence sont à remettre dans le jeu.` : '',
    z.passages ? `${many(z.passages, 'Un passage de mur ou de sol est remplacé', 'passages de mur ou de sol sont remplacés')} par un simple bout de ligne.` : '',
  ].filter(Boolean);
  $('bp-info').innerHTML = `<p><b>${DESIGNERS[mk].name}</b> : ${esc([...count].map(([n, k]) => `${k} × ${n}`).join(', '))}${z.lines.length ? `, ${many(z.lines.length, 'une ligne', 'lignes')}` : ''}</p>${warn.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}`;
  $<HTMLInputElement>('bp-name').value = fileName(plan.name);
  $<HTMLInputElement>('bp-replace').checked = false;
  $('bp-session-field').hidden = true; $('bp-go').textContent = pontPort ? 'Enregistrer' : 'Télécharger';
  bpDialog.showModal(); $<HTMLInputElement>('bp-name').select(); bpCheck();
  if (!pontPort) return;
  try {
    const o = await pont<{ folder: string; sessions: Session[] }>('/parties');
    if (!bp || bp.zone !== z) return;
    Object.assign(bp, o);
    $('bp-session').innerHTML = o.sessions.map((s) => `<option>${esc(s.name)}</option>`).join('');
    $('bp-session-field').hidden = !o.sessions.length;
    bpCheck();
    if (!o.sessions.length) $('bp-error').textContent = "Aucune partie n'a encore de dossier de blueprints. Enregistrez un premier blueprint dans le jeu, puis revenez ici.";
  } catch (e) { $('bp-error').textContent = (e as Error).message; }
}
/** Destination, et accord demandé avant de remplacer un blueprint. */
function bpCheck() {
  if (!bp) return;
  const name = fileName($<HTMLInputElement>('bp-name').value), session = $<HTMLSelectElement>('bp-session').value;
  const taken = !!bp.sessions.find((s) => s.name === session)?.plans.some((n) => n.toLowerCase() === name.toLowerCase());
  $('bp-replace-field').hidden = !taken; $('bp-error').textContent = '';
  $('bp-where').textContent = pontPort ? (bp.sessions.length && name ? `Fichier : ${bp.folder}\\${session}\\${name}.sbp` : '')
    : `${online ? 'Un site ne peut pas écrire dans les fichiers du jeu. Téléchargez' : "Cette fenêtre ne peut pas écrire dans les fichiers du jeu. Ouvrez l'outil par le raccourci « Planificateur Satisfactory » pour un enregistrement direct, ou téléchargez"} les deux fichiers puis placez-les dans le dossier de votre partie, sous ${GAME_FOLDER}`;
  $<HTMLButtonElement>('bp-go').disabled = !name || (!!pontPort && !bp.sessions.length) || (taken && !$<HTMLInputElement>('bp-replace').checked);
}
$('bp-name').addEventListener('input', () => { $<HTMLInputElement>('bp-replace').checked = false; bpCheck(); });
$('bp-session').addEventListener('change', () => { $<HTMLInputElement>('bp-replace').checked = false; bpCheck(); });
$('bp-replace').addEventListener('change', bpCheck);
$('bp-cancel').addEventListener('click', () => bpDialog.close());
bpDialog.addEventListener('close', () => { bp = null; });
const base64 = (b: Uint8Array) => new Promise<string>((ok, no) => {
  const r = new FileReader(); r.onload = () => ok((r.result as string).split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(new Blob([b as BlobPart]));
});
bpDialog.querySelector('form')!.addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = $<HTMLButtonElement>('bp-go'), now = bp, name = fileName($<HTMLInputElement>('bp-name').value), session = $<HTMLSelectElement>('bp-session').value;
  if (!now || go.disabled) return;
  go.disabled = true;
  try {
    const made = makeBlueprint(plan, analysis.paths, now.zone, now.mk, `Planificateur : ${plan.name}`.slice(0, 100)), sbp = await packBlueprint(made);
    if (pontPort) await pont('/blueprint', { session, name, replace: $<HTMLInputElement>('bp-replace').checked, sbp: await base64(sbp), cfg: await base64(made.config) });
    else for (const [ext, data] of [['sbp', sbp], ['sbpcfg', made.config]] as const) {
      const a = document.createElement('a'), u = URL.createObjectURL(new Blob([data as BlobPart]));
      a.href = u; a.download = `${name}.${ext}`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000);
    }
    bpDialog.close(); setTool({ k: 'select' });
    toast(pontPort ? `Blueprint « ${name} » enregistré dans la partie « ${session} ». Rechargez la partie pour le voir.` : `Blueprint « ${name} » téléchargé : deux fichiers à placer dans le dossier du jeu.`);
  } catch (err) { go.disabled = false; $('bp-error').textContent = (err as Error).message; }
});

/* ================= Démarrage ================= */

try { index = JSON.parse(localStorage.getItem(INDEX) ?? '{}'); } catch { index = {}; }
buildPalette();
$<HTMLSelectElement>('grid').value = '1';
resize(); setMode(2); setLevel(0);
const last = localStorage.getItem(CURRENT) ?? '';
open(last || M.uid(), (last && loadStored(last)) || M.emptyPlan());
$('textures').title = hasAssets ? 'Affiche les modèles et textures du jeu, ou des volumes simples' : 'Absentes de la version en ligne';
void showTextures(hasAssets && !localStorage.getItem(SCHEMA));

/* Une seule fenêtre active : la dernière ouverte. Deux fenêtres écraseraient mutuellement leurs sauvegardes. */
const OWNER = 'sfp:owner', me = M.uid();
try { localStorage.setItem(OWNER, me); } catch { /* sans stockage, rien à protéger */ }
addEventListener('storage', (e) => {
  if (e.key !== OWNER || !e.newValue || e.newValue === me || paused) return;
  paused = true;
  $<HTMLDialogElement>('taken').showModal();
});
// Échap ne doit pas laisser travailler dans une fenêtre qui n'enregistre plus.
$('taken').addEventListener('close', () => $<HTMLDialogElement>('taken').showModal());
on('take', () => location.reload());
