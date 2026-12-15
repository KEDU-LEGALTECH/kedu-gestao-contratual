/** PostgreSQL jsonb rejects NUL and unpaired UTF-16 surrogates. Keep an explicit
 * replacement character rather than deleting bytes and joining words or digits.
 * This only changes derived JSON; attachment bytes are never passed here. */
const unsupported = /\u0000|[\uD800-\uDFFF]/gu;
export function compatibleReadingJson(source: string): string {
  if (!/\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(source) && !source.includes('\0')) return source;
  let changed = false;
  const text = (value: string) => value.replace(unsupported, () => { changed = true; return '\uFFFD'; });
  const visit = (value: any): any => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    const entries = Object.entries(value).map(([key, item]) => [text(key), visit(item)] as const);
    if (new Set(entries.map(([key]) => key)).size !== entries.length) throw Error('Chaves de leitura incompatíveis após recuperação Unicode.');
    return Object.fromEntries(entries);
  };
  const value = visit(JSON.parse(source));
  return changed ? JSON.stringify(value) : source;
}
export const readingJson = (value: unknown): string => compatibleReadingJson(JSON.stringify(value));
