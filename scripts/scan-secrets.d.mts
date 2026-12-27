export const RULES: { name: string; re: RegExp }[];
export function scanText(text: string): { rule: string; line: number }[];
export function scanFiles(files: string[]): { file: string; rule: string; line: number }[];
