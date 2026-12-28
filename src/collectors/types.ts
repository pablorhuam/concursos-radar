import type { Edital } from "../core/types.js";

/** A deterministic source. collect() throws on failure; the pipeline isolates and retries it. */
export interface Collector {
  /** Stable source id used in meta.sources and in Edital.fonte. */
  fonte: string;
  collect(now: Date): Promise<Edital[]>;
}
