export const FORBIDDEN: RegExp[];
export function findViolations(template: unknown): { id: string; type: string }[];
export function checkPaths(paths: string[]): { files: string[]; report: { file: string; violations: { id: string; type: string }[] }[]; ok: boolean };
