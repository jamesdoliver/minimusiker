/**
 * German-aware text matching for school search.
 *
 * Parents type transliterated forms interchangeably with the originals
 * ("Schloss" for "Schloß", "Hoefen" for "Höfen"), so both sides of a
 * comparison are normalized to the same transliterated form.
 */
export function normalizeGermanSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesGermanSearch(
  haystack: string | null | undefined,
  query: string
): boolean {
  if (!haystack || !query) {
    return false;
  }
  const normalizedQuery = normalizeGermanSearchText(query);
  if (!normalizedQuery) {
    return false;
  }
  return normalizeGermanSearchText(haystack).includes(normalizedQuery);
}
