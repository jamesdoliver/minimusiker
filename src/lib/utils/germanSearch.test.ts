import { normalizeGermanSearchText, matchesGermanSearch } from './germanSearch';

describe('normalizeGermanSearchText', () => {
  it('lowercases and trims', () => {
    expect(normalizeGermanSearchText('  Grundschule  ')).toBe('grundschule');
  });

  it('transliterates ß to ss', () => {
    expect(normalizeGermanSearchText('Schloß')).toBe('schloss');
  });

  it('transliterates umlauts to their ae/oe/ue forms', () => {
    expect(normalizeGermanSearchText('Grundschule Höfen')).toBe('grundschule hoefen');
    expect(normalizeGermanSearchText('Räuberbande')).toBe('raeuberbande');
    expect(normalizeGermanSearchText('Müller')).toBe('mueller');
    expect(normalizeGermanSearchText('ÄÖÜ')).toBe('aeoeue');
  });

  it('collapses repeated whitespace', () => {
    expect(normalizeGermanSearchText('Schloß   Neuhaus')).toBe('schloss neuhaus');
  });

  it('treats punctuation as a word separator', () => {
    expect(normalizeGermanSearchText('Erich-Kästner Schule')).toBe('erich kaestner schule');
    expect(normalizeGermanSearchText('St. Michael')).toBe('st michael');
    expect(normalizeGermanSearchText('GS Lengerich/Gersten')).toBe('gs lengerich gersten');
    expect(normalizeGermanSearchText('-Kästner-')).toBe('kaestner');
  });
});

describe('matchesGermanSearch', () => {
  it('matches "Schloss" typed for a school spelled with ß', () => {
    expect(matchesGermanSearch('Grundschule Schloß Neuhaus', 'Schloss Neuhaus')).toBe(true);
  });

  it('matches "schloß" typed for a school spelled with ss', () => {
    expect(matchesGermanSearch('Schlossschule', 'schloß')).toBe(true);
  });

  it('matches umlaut input against transliterated school name and vice versa', () => {
    expect(matchesGermanSearch('Grundschule Langfoerden', 'Langförden')).toBe(true);
    expect(matchesGermanSearch('Grundschule Langförden', 'langfoerden')).toBe(true);
  });

  it('matches plain substrings case-insensitively', () => {
    expect(matchesGermanSearch('Grundschule Schloß Neuhaus', 'neuhaus')).toBe(true);
  });

  it('matches a hyphenated school name typed with a space', () => {
    // Live prod bug 2026-07-29: "Erich Kästner" found only the OTHER school,
    // never "Erich-Kästner Schule", so its parents could not find their own school.
    expect(matchesGermanSearch('Erich-Kästner Schule', 'Erich Kästner')).toBe(true);
    expect(matchesGermanSearch('Erich-Kästner Schule', 'erich kaestner')).toBe(true);
  });

  it('matches a spaced school name typed with a hyphen', () => {
    expect(matchesGermanSearch('Erich Kästner Grundschule Veitrsbronn', 'Erich-Kästner')).toBe(true);
  });

  it('matches when the separator is omitted entirely', () => {
    expect(matchesGermanSearch('Erich-Kästner Schule', 'erichkästner')).toBe(true);
    expect(matchesGermanSearch('Grundschule Schloß Neuhaus', 'schlossneuhaus')).toBe(true);
  });

  it('does not let short queries match across a word boundary', () => {
    // "gs" must not match "Peter-Härtling-Schule" via the joined form "haertlingschule"
    expect(matchesGermanSearch('Peter-Härtling-Schule Hülben', 'gs')).toBe(false);
    expect(matchesGermanSearch('Kindergarten St. Michael', 'ns')).toBe(false);
  });

  it('does not match unrelated schools', () => {
    expect(matchesGermanSearch('Schlossschule', 'Schloss Neuhaus')).toBe(false);
    expect(matchesGermanSearch('Erich-Kästner Schule', 'Veitrsbronn')).toBe(false);
    expect(matchesGermanSearch('Erich-Kästner Schule', 'Kästner Gymnasium')).toBe(false);
  });

  it('does not match empty or missing values', () => {
    expect(matchesGermanSearch('', 'neuhaus')).toBe(false);
    expect(matchesGermanSearch(undefined, 'neuhaus')).toBe(false);
    expect(matchesGermanSearch('Grundschule', '')).toBe(false);
  });
});
