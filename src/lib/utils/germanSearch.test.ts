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

  it('does not match unrelated schools', () => {
    expect(matchesGermanSearch('Schlossschule', 'Schloss Neuhaus')).toBe(false);
  });

  it('does not match empty or missing values', () => {
    expect(matchesGermanSearch('', 'neuhaus')).toBe(false);
    expect(matchesGermanSearch(undefined, 'neuhaus')).toBe(false);
    expect(matchesGermanSearch('Grundschule', '')).toBe(false);
  });
});
