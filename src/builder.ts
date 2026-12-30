import { LINES, PIPE_Y, PORT_Y } from './catalog.ts';
import { portsOf, portWorld, uid, type Clip, type End, type Item, type Line, type V3 } from './model.ts';
import { GOODS } from './recipes.ts';

/* Outils communs aux deux implantations (generate.ts et compact.ts). */

/** Hauteurs des lignes de distribution superposées derrière une rangée. */
const HEIGHTS = [1, 6, 9, 12, 15];
export const isWet = (g: string) => GOODS.get(g)!.fluid;
/** Un tuyau raccordé à une machine passe plus haut qu'un convoyeur. */
export const baseOf = (wet: boolean) => (wet ? PIPE_Y : PORT_Y);
export const heightAt = (level: number, wet: boolean) => HEIGHTS[level] - PORT_Y + baseOf(wet);

/** Plus petite ligne suffisante. */
export const typeFor = (g: string, rate: number) => {
  const kind = isWet(g) ? 'pipe' : 'belt';
  return [...LINES.values()].find((d) => d.kind === kind && d.rate! >= rate - 0.01)!.id;
};

/** Point d'arrivée ou de départ d'une ligne, sans conteneur. */
export const doorFor = (g: string, door: 'wall' | 'floor') => `${door}-${isWet(g) ? 'pipe' : 'belt'}`;

let count = 0;
/** Identifiant provisoire, bien plus rapide que `uid` : pour des implantations d'essai, à reprendre par `withNewIds`. */
export const draftId = () => `~${count++}`;

export function builder(newId = uid) {
  const clip: Clip = { items: [], lines: [] };
  return {
    clip,
    add(t: string, x: number, y: number, z: number, r = 0, extra: Partial<Item> = {}): Item {
      const it: Item = { id: newId(), t, x, y, z, r, ...extra };
      clip.items.push(it);
      return it;
    },
    link(t: string, a: End, b: End, pts: V3[] = []) { clip.lines.push({ id: newId(), t, a, b, pts } satisfies Line); },
    /** Connecteur d'un bâtiment orienté vers (dx, dz). */
    toward: (it: Item, dx: number, dz: number): End =>
      ({ b: it.id, port: portsOf(it).findIndex((_, i) => { const d = portWorld(it, i).dir!; return d.x === dx && d.z === dz; }) }),
  };
}
