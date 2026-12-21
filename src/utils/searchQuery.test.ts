import { describe, it, expect } from 'vitest';
import { sanitizeSearchTerm } from './searchQuery';

describe('sanitizeSearchTerm', () => {
  it('keeps ordinary text, accents and ñ', () => {
    expect(sanitizeSearchTerm('  Pan de maíz  ')).toBe('Pan de maíz');
    expect(sanitizeSearchTerm('piñata')).toBe('piñata');
  });

  it('removes characters that break the PostgREST or() filter', () => {
    expect(sanitizeSearchTerm('pan, queso')).toBe('pan queso');
    expect(sanitizeSearchTerm('café (frío)')).toBe('café frío');
    expect(sanitizeSearchTerm('a"b')).toBe('a b');
    expect(sanitizeSearchTerm('a\\b')).toBe('a b');
  });

  it('removes user-supplied wildcards so they match literally nothing extra', () => {
    expect(sanitizeSearchTerm('50%')).toBe('50');
    expect(sanitizeSearchTerm('a_b*c')).toBe('a b c');
  });

  it('passes through characters that are plain values inside ilike', () => {
    expect(sanitizeSearchTerm('1.5 kg')).toBe('1.5 kg');
    expect(sanitizeSearchTerm("it's")).toBe("it's");
    expect(sanitizeSearchTerm('a\nb')).toBe('a b');
  });

  it('returns an empty string when nothing searchable is left', () => {
    expect(sanitizeSearchTerm(' ,()% ')).toBe('');
  });
});
