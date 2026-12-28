import type { z } from "zod";
import type {
  cargoSchema,
  carreiraIdSchema,
  editalSchema,
  extracaoSchema,
  extracaoStatusSchema,
  metaSchema,
  sourceStatusSchema,
} from "./schema.js";

export type CarreiraId = z.infer<typeof carreiraIdSchema>;
export type Cargo = z.infer<typeof cargoSchema>;
export type Edital = z.infer<typeof editalSchema>;
export type Extracao = z.infer<typeof extracaoSchema>;
export type ExtracaoStatus = z.infer<typeof extracaoStatusSchema>;
export type Meta = z.infer<typeof metaSchema>;
export type SourceStatus = z.infer<typeof sourceStatusSchema>;
