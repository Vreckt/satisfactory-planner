import { answerJob, type Job } from './standard.ts';

/* La recherche d'une implantation peut durer plusieurs secondes : elle se fait hors de la fenêtre, qui reste utilisable. */
addEventListener('message', (e: MessageEvent<Job>) => postMessage(answerJob(e.data)));
