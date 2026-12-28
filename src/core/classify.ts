import taxonomy from "../../taxonomy/carreiras.json" with { type: "json" };
import { normalizeText } from "./normalize.js";
import type { Cargo, CarreiraId, Edital } from "./types.js";

interface Rule {
  id: CarreiraId;
  keywords: string[];
}

// Order in the JSON is the priority order (specific careers before generic ones).
const RULES: Rule[] = taxonomy.carreiras
  .filter((c) => c.sinonimos.length > 0)
  .map((c) => ({
    id: c.id as CarreiraId,
    keywords: c.sinonimos.map((s) => ` ${normalizeText(s)} `),
  }));

export interface CargoClassification {
  carreiraId: CarreiraId;
  /** false when no rule matched: the cargo needs the headless classifier. */
  matched: boolean;
}

export function classifyCargo(nome: string): CargoClassification {
  const haystack = ` ${normalizeText(nome)} `;
  for (const rule of RULES) {
    if (rule.keywords.some((k) => haystack.includes(k))) {
      return { carreiraId: rule.id, matched: true };
    }
  }
  return { carreiraId: "outras", matched: false };
}

export interface EditalClassification {
  edital: Edital;
  /** true when at least one cargo had no rule match (candidate for headless). */
  needsHeadless: boolean;
}

type CargoInput = Omit<Cargo, "carreiraId"> & { carreiraId?: CarreiraId };

export function classifyEdital(
  edital: Omit<Edital, "cargos" | "carreiras" | "classificadoPor"> & { cargos: CargoInput[] },
): EditalClassification {
  let needsHeadless = false;
  const cargos: Cargo[] = edital.cargos.map((c) => {
    const r = classifyCargo(c.nome);
    if (!r.matched) needsHeadless = true;
    return { ...c, carreiraId: r.carreiraId };
  });
  const carreiras = [...new Set(cargos.map((c) => c.carreiraId))];
  if (carreiras.length === 0) {
    carreiras.push("outras");
    needsHeadless = true;
  }
  return {
    edital: { ...edital, cargos, carreiras, classificadoPor: "regra" },
    needsHeadless,
  };
}

/** Share of cargos that ended up in "outras" (0 when there are no cargos). */
export function outrasRate(editais: readonly Edital[]): number {
  let total = 0;
  let outras = 0;
  for (const e of editais) {
    for (const c of e.cargos) {
      total += 1;
      if (c.carreiraId === "outras") outras += 1;
    }
  }
  return total === 0 ? 0 : outras / total;
}
