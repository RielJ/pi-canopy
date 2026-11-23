import ELK, { type ELK as ElkApi } from "elkjs/lib/elk-api";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";

let engine: ElkApi | undefined;

/**
 * The one ELK instance, running in a Web Worker (spec §6.7) so layout never blocks the main thread.
 * Created on first use: the worker script is only fetched once a graph is shown.
 */
export function layoutEngine(): ElkApi {
  engine ??= new ELK({ workerFactory: () => new Worker(elkWorkerUrl) });
  return engine;
}
