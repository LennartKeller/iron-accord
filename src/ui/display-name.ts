import type { ScriptRegistry } from '../scripts/types.ts';

/** Match the names used on the live board, the results and the replay. */
export function displayName(id: string, registry?: ScriptRegistry | null): string {
  try {
    const name = registry?.[id]?.getName?.();
    if (typeof name === 'string' && name.trim()) return name;
  } catch { /* The script may need additional context. */ }
  return id.replace(/^ACTION_/, '').replaceAll('_', ' ').toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase()).replace(/\b(Apc|Hq|Md|Aa)\b/g, c => c.toUpperCase());
}
