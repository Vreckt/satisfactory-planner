import { reply, type Change } from './workshop.ts';
import type { Plan } from './model.ts';

/* La recherche d'une implantation peut durer plusieurs secondes : elle se fait hors de la fenêtre, qui reste utilisable. */
addEventListener('message', (e: MessageEvent<{ plan: Plan; change: Change }>) => postMessage(reply(e.data.plan, e.data.change)));
