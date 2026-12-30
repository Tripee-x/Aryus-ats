import { describe, it, expect } from 'vitest';
import { csvTextToGrid } from './spreadsheetGrid';

// A plain line.split(',') breaks any quoted field containing a comma, the exact shape a free-text
// interview question takes when a spreadsheet app exports it. csvTextToGrid must be quote-aware (RFC
// 4180).
describe('csvTextToGrid', () => {
    it('keeps a quoted field with an embedded comma as one cell', () => {
        expect(csvTextToGrid('"Describe your experience with Java, Spring Boot, and Hibernate"'))
            .toEqual([['Describe your experience with Java, Spring Boot, and Hibernate']]);
    });

    it('splits an unquoted row on commas as before', () => {
        expect(csvTextToGrid('question,category')).toEqual([['question', 'category']]);
    });

    it('unescapes a doubled quote inside a quoted field', () => {
        expect(csvTextToGrid('"She said ""hello"", then left"'))
            .toEqual([['She said "hello", then left']]);
    });

    it('keeps a comma inside quotes on one line among several plain rows', () => {
        const csv = 'Tell me about a time you led a team\n'
            + '"Describe your experience with Java, Spring Boot, and Hibernate"\n'
            + 'What is your greatest strength?';
        expect(csvTextToGrid(csv)).toEqual([
            ['Tell me about a time you led a team'],
            ['Describe your experience with Java, Spring Boot, and Hibernate'],
            ['What is your greatest strength?'],
        ]);
    });

    it('preserves an embedded newline inside a quoted field', () => {
        expect(csvTextToGrid('"line one\nline two",b'))
            .toEqual([['line one\nline two', 'b']]);
    });

    it('drops blank lines and trims unquoted whitespace, same as before', () => {
        expect(csvTextToGrid('a, b \n\nc,d\n')).toEqual([['a', 'b'], ['c', 'd']]);
    });

    it('returns an empty grid for empty input', () => {
        expect(csvTextToGrid('')).toEqual([]);
        expect(csvTextToGrid(null)).toEqual([]);
    });
});
