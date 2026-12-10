const supportedTypes = ['film', 'television', 'book', 'game'] as const;

export function enrichmentDraft(input: unknown) {
  if (!input || typeof input !== 'object') return null;
  const { type, title, year } = input as Record<string, unknown>;
  const mediaType = supportedTypes.find((supported) => supported === type);
  if (!mediaType || typeof title !== 'string' || !title.trim() || title.length > 300) return null;
  if (year != null && (typeof year !== 'number' || !Number.isInteger(year) || year < 1000 || year > 3000)) return null;
  return { type: mediaType, title: title.trim(), year: typeof year === 'number' ? year : null };
}
