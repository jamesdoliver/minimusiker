/**
 * German-aware text matching for school search.
 *
 * Parents type transliterated forms interchangeably with the originals
 * ("Schloss" for "Schloß", "Hoefen" for "Höfen"), so both sides of a
 * comparison are normalized to the same transliterated form.
 *
 * Punctuation is treated as a word separator, because parents type a school's
 * name the way they say it rather than the way it is registered: "Erich Kästner"
 * must find "Erich-Kästner Schule".
 */
export function normalizeGermanSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Same normalization with separators removed, so "erichkaestner" still matches. */
function stripSeparators(text: string): string {
  return normalizeGermanSearchText(text).replace(/ /g, '');
}

/**
 * Joining words to compare ("haertlingschule") can match across a word boundary,
 * so a two-letter query like "gs" would hit "Peter-Härtling-Schule". Only fall
 * back to the joined form for queries long enough that such a collision is
 * deliberate rather than accidental.
 */
const MIN_JOINED_QUERY_LENGTH = 5;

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
  if (normalizeGermanSearchText(haystack).includes(normalizedQuery)) {
    return true;
  }
  const joinedQuery = stripSeparators(query);
  if (joinedQuery.length < MIN_JOINED_QUERY_LENGTH) {
    return false;
  }
  return stripSeparators(haystack).includes(joinedQuery);
}
