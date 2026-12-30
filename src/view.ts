import * as THREE from 'three';
import { insetOf, LINES, type LineDef } from './catalog.ts';
import type { Assets } from './assets.ts';
import { boxOf, defOf, dims, distance, isSlab, portsOf, smooth, type Item, type V3 } from './model.ts';
import { PUMPS } from './recipes.ts';

export type State = 'normal' | 'selected' | 'bad' | 'ghost' | 'ghostBad';

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
const unitEdges = new THREE.EdgesGeometry(unitBox);
const portGeo = new THREE.ConeGeometry(0.5, 1, 4).rotateX(Math.PI / 2);
const unitRamp = (() => {
  const s = new THREE.Shape([new THREE.Vector2(-0.5, -0.5), new THREE.Vector2(0.5, -0.5), new THREE.Vector2(0.5, 0.5)]);
  return new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5).rotateY(Math.PI / 2);
})();
const SHARED = new Set<THREE.BufferGeometry>([unitBox, unitCyl, unitEdges, portGeo, unitRamp]);

function memo<K, T>(make: (k: K) => T) {
  const m = new Map<K, T>();
  return (k: K) => { let v = m.get(k); if (!v) m.set(k, (v = make(k))); return v; };
}
const solid = memo((color: number) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }));
const glass = memo((color: number) => new THREE.MeshLambertMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false }));
/** Jamais dessiné, mais toujours visé par la souris. */
const hidden = new THREE.MeshBasicMaterial({ visible: false });
const lineMat = memo((color: number) => new THREE.LineBasicMaterial({ color }));

const EDGE: Record<State, number> = { normal: 0x15181d, selected: 0xffd75e, bad: 0xff4545, ghost: 0x7dff9a, ghostBad: 0xff4545 };
const PORT_COLOR = { belt: { in: 0xffa234, out: 0x5fe07a, io: 0xffffff }, pipe: { in: 0x4aa8ff, out: 0x59f0f0, io: 0xa9d4ff } };

const labelTexture = memo((key: string) => {
  const [text, sub] = key.split('\n');
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 160;
  const g = cv.getContext('2d')!;
  g.textAlign = 'center'; g.lineJoin = 'round';
  const draw = (t: string, y: number, size: number, color: string) => {
    do g.font = `600 ${size}px "Segoe UI", sans-serif`; while (g.measureText(t).width > 490 && --size > 12);
    g.strokeStyle = 'rgba(10,12,16,.85)'; g.lineWidth = size / 5; g.strokeText(t, 256, y);
    g.fillStyle = color; g.fillText(t, 256, y);
  };
  draw(text, 75, 68, '#fff');
  draw(sub, 135, 44, '#d5dae3');
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
});
const labelGeo = new THREE.PlaneGeometry(1, 160 / 512).rotateX(-Math.PI / 2);
SHARED.add(labelGeo);

export const shortName = (n: string) => n.replace(/ \(.*\)/, '');
const fmt = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',');

let assets: Assets | null = null;
/** Modèles et textures du jeu, ou null pour les volumes schématiques. */
export const setAssets = (a: Assets | null) => { assets = a; };

/** Modèle du jeu, dans le repère du bâtiment ; null s'il n'en existe pas. */
function gameModel(it: Item): THREE.Group | null {
  const def = defOf(it), { h } = dims(it), g = new THREE.Group();
  const add = (id: string, y = 0, turn = 0, sy = 1) => {
    for (const { geo, tex } of assets?.model(id) ?? []) {
      const m = new THREE.Mesh(geo, assets!.material(tex));
      m.position.y = y; m.rotation.y = turn; m.scale.y = sy;
      m.raycast = () => {}; // le volume schématique, invisible, est visé à la place : bien plus rapide
      SHARED.add(geo);
      g.add(m);
    }
  };
  if (it.t === 'lift') {
    // Tronçons de 2 m entre les deux têtes, dont l'ouverture est côté +x.
    const back = Math.PI / 2, low = it.down ? -back : back, n = Math.max(1, Math.round((h - 2) / 2)), step = (h - 2) / n;
    // Un quart de tour horaire vu de dessus est négatif autour de y.
    const turn = (up: boolean) => (-Math.PI / 2) * ((up === !!it.down ? it.turnIn : it.turnOut) ?? 0);
    add('lift-bottom', 1, low + turn(false)); add('lift-top', h - 1, -low + turn(true));
    for (let i = 0; i < n; i++) add('lift-mid', 1 + i * step, low, step / 2);
  } else add(it.t, 0, 0, def.editable?.includes('h') ? h / def.h : 1);
  return g.children.length ? g : null;
}

/** Volume d'un bâtiment, origine au sol, au centre de l'emprise. */
export function buildItem(it: Item, state: State, caption?: [string, string]): THREE.Group {
  const def = defOf(it), { w, l, h } = dims(it);
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const ghost = state === 'ghost' || state === 'ghostBad';
  const real = ghost ? null : gameModel(it);
  if (real) body.add(real);
  const tint = state === 'ghostBad' ? 0xff4545 : def.color;
  const dark = new THREE.Color(tint).multiplyScalar(0.55).getHex();
  const part = (geo: THREE.BufferGeometry, pw: number, ph: number, pl: number, x: number, y: number, z: number, color: number) => {
    const m = new THREE.Mesh(geo, real ? hidden : ghost ? glass(color) : solid(color));
    m.scale.set(pw, ph, pl); m.position.set(x, y + ph / 2, z);
    body.add(m);
  };
  const y0 = isSlab(it) ? -h : 0;

  switch (def.shape) {
    case 'slab': part(unitBox, w, h, l, 0, y0, 0, tint); break;
    case 'ramp': part(unitRamp, w, h, l, 0, 0, 0, tint); break;
    case 'wall': part(unitBox, w, h, l, 0, 0, 0, tint); break;
    case 'attach':
      part(unitBox, w, 0.4, l, 0, 0, 0, dark);
      part(unitBox, w * 0.8, h - 0.4, l * 0.8, 0, 0.4, 0, tint); break;
    case 'zone': {
      const m = new THREE.Mesh(unitBox, glass(tint));
      m.scale.set(w, h, l); m.position.y = h / 2; body.add(m); break;
    }
    case 'lift':
      part(unitBox, w, 0.3, l, 0, 0, 0, dark);
      part(unitBox, 0.4, h, 0.4, -0.7, 0, 0, dark); part(unitBox, 0.4, h, 0.4, 0.7, 0, 0, dark);
      part(unitBox, 1, h, 0.2, 0, 0, 0, tint);
      if (it.pump) { const s = PUMPS.get(it.pump.t)!.size; part(unitCyl, 2.2, s, 2.2, 0, it.pump.at, 0, 0xf29a3f); part(unitCyl, 2.5, 0.6, 2.5, 0, it.pump.at + s / 2, 0, dark); }
      break;
    case 'pole':
      part(unitCyl, w, Math.min(1, h * 0.05), l, 0, 0, 0, dark);
      part(unitCyl, Math.min(w * 0.4, 3), h, Math.min(l * 0.4, 3), 0, 0, 0, tint); break;
    case 'tank':
      part(unitBox, w, 0.5, l, 0, 0, 0, dark);
      part(unitCyl, w * 0.92, h - 0.5, l * 0.92, 0, 0.5, 0, tint); break;
    case 'tower': {
      const low = Math.min(h * 0.4, 12), d = Math.min(w, l) * 0.45;
      part(unitBox, w, 0.5, l, 0, 0, 0, dark);
      part(unitBox, w * 0.92, low - 0.5, l * 0.92, 0, 0.5, 0, tint);
      part(unitCyl, d, h - low, d, 0, low, -l * 0.2, dark); break;
    }
    default:
      part(unitBox, w, 0.5, l, 0, 0, 0, dark);
      part(unitBox, w * 0.94, h - 0.5, l * 0.94, 0, 0.5, 0, tint);
  }

  const edges = new THREE.LineSegments(unitEdges, lineMat(EDGE[state]));
  edges.scale.set(w, h, l); edges.position.y = y0 + h / 2;
  if (state !== 'normal') edges.renderOrder = 5;
  if (!real || state !== 'normal') body.add(edges);

  // Sur les modèles du jeu, les entrées et sorties se voient : on ne les marque que sur la sélection.
  if (!real || state !== 'normal') for (const p of portsOf(it)) {
    const m = new THREE.Mesh(portGeo, solid(PORT_COLOR[p.m][p.f]));
    // Repère posé sur la face : le connecteur réel est à l'intérieur, donc caché.
    const d = insetOf(p, w, l) + 0.1;
    m.position.set(p.x + p.dx * d, p.y, p.z + p.dz * d);
    m.rotation.y = Math.atan2(p.dx, p.dz) + (p.f === 'in' ? Math.PI : 0);
    body.add(m);
  }
  body.rotation.y = (-it.r * Math.PI) / 2;

  // L'étiquette reste lisible (horizontale) quelle que soit la rotation.
  if (def.shape !== 'slab' && def.shape !== 'wall' && def.shape !== 'pole' && def.shape !== 'attach' && def.shape !== 'lift') {
    const [a, b] = it.r % 2 ? [l, w] : [w, l];
    const label = new THREE.Mesh(labelGeo, labelTexture((caption ?? [it.label || shortName(def.name), `${fmt(w)} × ${fmt(l)} × ${fmt(h)} m`]).join('\n')));
    // Machine étroite : l'étiquette suit la longueur.
    const tall = b > a * 1.3;
    const size = Math.min((tall ? b : a) * 0.96, ((tall ? a : b) * 0.9 * 512) / 160);
    if (tall) label.rotation.y = Math.PI / 2;
    label.scale.set(size, 1, size);
    label.position.y = h + 0.06;
    label.renderOrder = 3;
    root.add(label);
  }
  root.position.set(it.x, it.y, it.z);
  return root;
}

/** Extrude un profil (u : latéral, v : vertical) le long d'un chemin. */
function extrude(path: THREE.Vector3[], profile: [number, number][]): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], n = profile.length;
  const up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(1, 0, 0), t = new THREE.Vector3(), s = new THREE.Vector3(), v = new THREE.Vector3();
  path.forEach((p, i) => {
    t.subVectors(path[Math.min(i + 1, path.length - 1)], path[Math.max(i - 1, 0)]).normalize();
    s.crossVectors(t, up);
    if (s.lengthSq() > 1e-4) side.copy(s).normalize();
    v.crossVectors(side, t).normalize();
    for (const [a, b] of profile) pos.push(p.x + side.x * a + v.x * b, p.y + side.y * a + v.y * b, p.z + side.z * a + v.z * b);
    if (i) for (let k = 0; k < n; k++) {
      const a = (i - 1) * n + k, b = (i - 1) * n + ((k + 1) % n);
      idx.push(a, a + n, b, b, a + n, b + n);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const flat = g.toNonIndexed(); g.dispose(); flat.computeVertexNormals();
  return flat;
}

const rect = (w: number, h: number): [number, number][] => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
const circle = (r: number): [number, number][] => Array.from({ length: 10 }, (_, i) => [r * Math.cos((i * Math.PI) / 5), r * Math.sin((i * Math.PI) / 5)]);
const PROFILE: Record<LineDef['kind'], [number, number][]> = {
  belt: rect(1.8, 0.3), pipe: circle(0.65), hyper: circle(0.9), power: circle(0.08), rail: rect(3, 0.3),
};
export const RADIUS: Record<LineDef['kind'], number> = { belt: 2, pipe: 1.5, hyper: 3, power: 0, rail: 12 };

/** Répète un tronçon du jeu (axe x) le long d'un chemin, en le courbant. */
function sweep(path: THREE.Vector3[], src: THREE.BufferGeometry, long: number): THREE.BufferGeometry {
  const at = [0];
  for (let i = 1; i < path.length; i++) at.push(at[i - 1] + path[i].distanceTo(path[i - 1]));
  const total = at[at.length - 1], n = Math.max(1, Math.round(total / long)), step = total / n;
  // Repère local en chaque point, comme pour extrude().
  const up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3(1, 0, 0), s = new THREE.Vector3();
  const frames = path.map((_, i) => {
    const t = new THREE.Vector3().subVectors(path[Math.min(i + 1, path.length - 1)], path[Math.max(i - 1, 0)]).normalize();
    s.crossVectors(t, up);
    if (s.lengthSq() > 1e-4) side.copy(s).normalize();
    return { t, side: side.clone(), up: new THREE.Vector3().crossVectors(side, t).normalize() };
  });
  const P = src.getAttribute('position'), N = src.getAttribute('normal'), U = src.getAttribute('uv').array as Uint16Array, I = src.getIndex()!.array;
  const count = P.count, pos = new Float32Array(3 * count * n), nor = new Float32Array(3 * count * n), uv = new Uint16Array(2 * count * n), idx = new Uint32Array(I.length * n);
  const c = new THREE.Vector3(), t = new THREE.Vector3(), r = new THREE.Vector3(), v = new THREE.Vector3();
  for (let k = 0; k < n; k++) {
    uv.set(U, 2 * count * k);
    for (let j = 0; j < I.length; j++) idx[I.length * k + j] = I[j] + count * k;
    for (let j = 0; j < count; j++) {
      const d = Math.min(total, Math.max(0, (k + P.getX(j) / long) * step));
      let i = 1;
      if (path.length > 2) { let hi = path.length - 1; while (i < hi) { const m = (i + hi) >> 1; if (at[m] < d) i = m + 1; else hi = m; } }
      const f = (d - at[i - 1]) / (at[i] - at[i - 1]), a = frames[i - 1], b = frames[i];
      c.lerpVectors(path[i - 1], path[i], f); t.lerpVectors(a.t, b.t, f); r.lerpVectors(a.side, b.side, f).normalize(); v.lerpVectors(a.up, b.up, f).normalize();
      c.addScaledVector(v, P.getY(j)).addScaledVector(r, P.getZ(j)).toArray(pos, 3 * (count * k + j));
      c.set(0, 0, 0).addScaledVector(t, N.getX(j)).addScaledVector(v, N.getY(j)).addScaledVector(r, N.getZ(j)).normalize().toArray(nor, 3 * (count * k + j));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float16BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
/** Longueur d'un tronçon du jeu, en mètres. */
const TILE: Record<LineDef['kind'], number> = { belt: 2, pipe: 1, hyper: 1, rail: 12, power: 0 };

/** Chevrons indiquant le sens de circulation, posés sur la ligne. */
function chevrons(path: THREE.Vector3[], lift: number): THREE.BufferGeometry {
  const pos: number[] = [], t = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Vector3();
  let next = 1;
  let done = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], len = a.distanceTo(b);
    for (; next < done + len; next += 3) {
      t.subVectors(b, a).normalize(); s.crossVectors(t, up);
      if (s.lengthSq() < 1e-4) continue;
      s.normalize(); c.lerpVectors(a, b, (next - done) / len); c.y += lift;
      const put = (f: number, l: number) => pos.push(c.x + t.x * f + s.x * l, c.y + t.y * f, c.z + t.z * f + s.z * l);
      put(0.6, 0); put(-0.4, -0.5); put(-0.4, 0.5);
    }
    done += len;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}
const chevronMat = new THREE.MeshBasicMaterial({ color: 0x1b1f26, side: THREE.DoubleSide });
/** Lisible sur le tapis sombre des convoyeurs du jeu. */
const chevronReal = new THREE.MeshBasicMaterial({ color: 0xf2a65a, side: THREE.DoubleSide });

export function buildLine(type: string, raw: V3[], state: State, caption?: [string, string]): THREE.Group {
  const def = LINES.get(type)!, g = new THREE.Group();
  const path = smooth(raw, RADIUS[def.kind]).map((p) => new THREE.Vector3(...p)).filter((p, i, a) => !i || p.distanceTo(a[i - 1]) > 1e-4);
  if (path.length < 2) return g;
  const color = state === 'normal' || state === 'ghost' ? def.color : EDGE[state];
  const real = state.startsWith('ghost') ? undefined : assets?.model(def.kind === 'belt' ? type : def.kind);
  for (const { geo, tex } of real ?? []) {
    const m = new THREE.Mesh(sweep(path, geo, TILE[def.kind]), assets!.material(tex, state === 'normal' ? 0 : EDGE[state]));
    m.raycast = () => {};
    g.add(m);
  }
  g.add(new THREE.Mesh(extrude(path, PROFILE[def.kind]), real ? hidden : state.startsWith('ghost') ? glass(color) : solid(color)));
  if (def.kind === 'belt' || def.kind === 'pipe') g.add(new THREE.Mesh(chevrons(path, def.kind === 'belt' ? 0.18 : real ? 0.78 : 0.7), real ? chevronReal : chevronMat));
  if (caption) {
    // Débit affiché à plat, au milieu du plus long tronçon.
    let k = 1;
    for (let i = 2; i < raw.length; i++) if (distance(raw[i - 1], raw[i]) > distance(raw[k - 1], raw[k])) k = i;
    const [a, b] = [raw[k - 1], raw[k]], size = Math.min(8, distance(a, b) * 0.95);
    const label = new THREE.Mesh(labelGeo, labelTexture(caption.join('\n')));
    label.scale.set(size, 1, size);
    if (Math.abs(b[2] - a[2]) > Math.abs(b[0] - a[0])) label.rotation.y = Math.PI / 2;
    label.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 1, (a[2] + b[2]) / 2);
    label.renderOrder = 4;
    g.add(label);
  }
  return g;
}

export function dispose(o: THREE.Object3D) {
  o.removeFromParent();
  o.traverse((c) => { const g = (c as THREE.Mesh).geometry; if (g && !SHARED.has(g)) g.dispose(); });
}

export const centerOf = (it: Item) => {
  const b = boxOf(it);
  return new THREE.Vector3((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
};
