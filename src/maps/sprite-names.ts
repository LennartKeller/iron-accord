/**
 * Scripts sometimes use different capitalisation from res.xml, e.g. gate+E+W
 * and snow_pipeline+N. Keep the actual file spelling on both platforms.
 * Where two assets differ only by case, require an exact match.
 */
export function spriteNames(ids: Iterable<string>) {
  const names = new Map<string, string | undefined>();
  for (const id of ids) {
    const key = id.toLowerCase();
    names.set(key, names.has(key) ? undefined : id);
  }
  return (id: string) => names.get(id.toLowerCase()) ?? id;
}
