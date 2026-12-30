import { describe, expect, it } from 'vitest';
import { xlsxBufferToGrid } from '../../utils/spreadsheetGrid';
import { MAX_IMPORT_BYTES, commitInGroups, duplicatesWorkbook, splitRecords, withoutErrorRows } from './volumeImport';

const records = (n) => Array.from({ length: n }, (_, i) => ({ excelRowNum: i + 2, candidateName: `Cándidate ${i}`, remarks: 'x'.repeat(400) }));
const bodyBytes = (group) => new TextEncoder().encode(JSON.stringify({ records: group })).length;

describe('volume import requests', () => {
    it('keeps every request under the limit and every record once, in order', () => {
        const all = records(1000);
        const groups = splitRecords(all);
        expect(groups.length).toBeGreaterThan(1);
        expect(groups.every((g) => g.length > 0 && bodyBytes(g) < MAX_IMPORT_BYTES + 100)).toBe(true);
        expect(groups.flat()).toEqual(all);
    });

    it('sends an over-size record alone instead of losing it', () => {
        expect(splitRecords(records(3), 10).map((g) => g.length)).toEqual([1, 1, 1]);
    });

    it('adds up the counts and row errors of every request', async () => {
        const post = async (group) => ({ insertedCount: group.length - 1, errors: [{ rowNumber: group[0].excelRowNum, error: 'no' }] });
        const result = await commitInGroups({ records: records(4), maxBytes: 1000, post });
        expect(result).toMatchObject({ inserted: 2, remaining: [], error: null });
        expect(result.rowErrors).toHaveLength(2);
    });

    it('a failure part-way names what was inserted and what is left', async () => {
        const all = records(4);
        let calls = 0;
        const post = async (group) => {
            calls += 1;
            if (calls === 2) throw new Error('down');
            return { insertedCount: group.length, errors: [] };
        };
        const result = await commitInGroups({ records: all, maxBytes: 1000, post });
        expect(result.inserted).toBe(2);
        expect(result.remaining).toEqual(all.slice(2));
        expect(result.error.message).toBe('down');
    });
});

it('leaves out rows the API reported as errors', () => {
    const result = withoutErrorRows({ errors: [{ rowNumber: 3 }], uniqueRecords: records(3), uniqueCount: 3 });
    expect(result.uniqueRecords.map((r) => r.excelRowNum)).toEqual([2, 4]);
    expect(result.uniqueCount).toBe(2);
});

it('writes the duplicates workbook with its reasons', async () => {
    const grid = await xlsxBufferToGrid(await duplicatesWorkbook([{ excelRowNum: 5, duplicateReason: 'Same PAN', candidateName: 'A' }]));
    expect(grid[0].slice(0, 4)).toEqual(['Excel Row', 'Duplicate Reason', 'PAN', 'Candidate Name']);
    expect(grid[1].slice(0, 4)).toEqual([5, 'Same PAN', '', 'A']);
});
