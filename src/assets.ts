// Modèles et textures du jeu, lus dans game-assets.bin (généré par tools/gen-textures.py, qui en décrit le format).
import * as THREE from 'three';

/** Adresse du fichier. Absente de la version publique : ces modèles et textures ne peuvent pas être diffusés. */
const url = Object.values(import.meta.glob<string>('./game-assets.bin', { query: '?url', import: 'default', eager: true }))[0];
export const hasAssets = !!url;

interface Group { t: string; v: number; i: number; o: number }
interface Header { models: Record<string, { min: number[]; span: number; groups: Group[] }>; images: Record<string, [number, number, number]> }
/** Partie d'un modèle dessinée avec une même texture. */
export interface Piece { geo: THREE.BufferGeometry; tex: string }

export interface Assets {
  /** Modèle d'un bâtiment ou d'une pièce ; undefined s'il n'en existe pas. */
  model(id: string): Piece[] | undefined;
  /** `glow` : lueur ajoutée pour signaler une sélection ou un problème. */
  material(tex: string, glow?: number): THREE.Material;
}

/** Nombre à virgule flottante sur 16 bits, donné par ses bits. */
const half = (b: number) => {
  const e = (b >> 10) & 31, m = b & 1023;
  return (b & 0x8000 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + m / 1024) : (2 ** -14 * m) / 1024);
};

async function read(): Promise<Assets> {
  const packed = (await fetch(url)).body!.pipeThrough(new DecompressionStream('gzip'));
  const buf = await new Response(packed).arrayBuffer(), size = new DataView(buf).getUint32(0, true);
  const head: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, size)));
  const base = 4 + size, bytes = new Uint8Array(buf);

  const textures = new Map<string, THREE.Texture>();
  await Promise.all(Object.entries(head.images).map(async ([key, [o, n, mirror]]) => {
    const tex = new THREE.Texture(await createImageBitmap(new Blob([bytes.subarray(base + o, base + o + n)], { type: 'image/webp' })));
    tex.flipY = false; tex.wrapS = tex.wrapT = mirror ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.needsUpdate = true;
    // Grille de matières presque unies : ses définitions réduites mélangeraient les cases.
    if (key.startsWith('factory')) { tex.generateMipmaps = false; tex.minFilter = THREE.LinearFilter; }
    textures.set(key, tex);
  }));

  const geometry = ({ v, i, o }: Group, min: number[], span: number) => {
    let at = base + o;
    /** Colonne d'écarts successifs sur 16 bits, octets faibles puis octets forts. */
    const column = () => {
      const out = new Uint16Array(v);
      for (let k = 0, sum = 0; k < v; k++) out[k] = sum = (sum + bytes[at + k] + (bytes[at + v + k] << 8)) & 0xffff;
      at += 2 * v;
      return out;
    };
    const cols = [column(), column(), column(), column(), column()];
    const pos = new Float32Array(3 * v), uv = new Float32Array(2 * v), normal = new Int8Array(4 * v), index = new Uint32Array(i);
    for (let k = 0; k < v; k++) {
      for (let c = 0; c < 3; c++) { pos[3 * k + c] = min[c] + (cols[c][k] / 65535) * span; normal[4 * k + c] = bytes[at + c * v + k]; }
      uv[2 * k] = half(cols[3][k]); uv[2 * k + 1] = half(cols[4][k]);
    }
    at += 3 * v;
    for (let k = 0, sum = 0; k < i; k++) index[k] = sum = (sum + (bytes[at + k] | (bytes[at + i + k] << 8) | (bytes[at + 2 * i + k] << 16) | (bytes[at + 3 * i + k] << 24))) | 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('normal', new THREE.BufferAttribute(normal, 4, true));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
  };

  const models = new Map<string, Piece[]>(), materials = new Map<string, THREE.Material>();
  return {
    model(id) {
      let m = models.get(id);
      if (!m && Object.hasOwn(head.models, id)) {
        const { groups, min, span } = head.models[id];
        models.set(id, (m = groups.map((g) => ({ geo: geometry(g, min, span), tex: g.t }))));
      }
      return m;
    },
    material(tex, glow = 0) {
      const key = `${tex}|${glow}`;
      let m = materials.get(key);
      if (!m) {
        const more: THREE.MeshLambertMaterialParameters = { emissive: glow, emissiveIntensity: 0.45 };
        const map = textures.get(tex);
        if (tex === 'glass') m = new THREE.MeshLambertMaterial({ ...more, color: 0x9fc0cc, transparent: true, opacity: 0.3, depthWrite: false });
        else if (!map) m = new THREE.MeshLambertMaterial({ ...more, color: 0x33363c });
        // Autocollants : découpés, et légèrement devant la tôle qui les porte.
        else if (tex === 'decal') m = new THREE.MeshLambertMaterial({ ...more, map, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
        else m = new THREE.MeshLambertMaterial({ ...more, map });
        materials.set(key, m);
      }
      return m;
    },
  };
}

let loading: Promise<Assets> | null = null;
/** Ne lit le fichier qu'une fois, au premier affichage ; un échec permet de réessayer. */
export const loadAssets = () => (loading ??= read().catch((e) => { loading = null; throw e; }));
