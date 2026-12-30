const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');

const { xlsxBufferToGrid, jsonRowsToXlsxBuffer } = require('./xlsxGrid');

const buildWorkbookBuffer = async (build) => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Sheet1');
    build(worksheet);
    return workbook.xlsx.writeBuffer();
};

test('xlsxBufferToGrid pads every row to the sheet\'s full column count, defaulting empty cells to \'\'', async () => {
    const buffer = await buildWorkbookBuffer((ws) => {
        ws.addRow(['A', 'B', 'C', 'D', 'E']);
        ws.addRow(['x', '', 'z']); // short row: C-E only present up to 'z', D/E blank
    });

    const { sheetName, grid } = await xlsxBufferToGrid(buffer);

    assert.equal(sheetName, 'Sheet1');
    assert.equal(grid.length, 2);
    assert.deepEqual(grid[0], ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(grid[1], ['x', '', 'z', '', '']);
});

test('xlsxBufferToGrid keeps date-formatted cells as Date instances (cellDates semantics)', async () => {
    const when = new Date(Date.UTC(2026, 2, 25));
    const buffer = await buildWorkbookBuffer((ws) => {
        ws.addRow(['Interview - Date']);
        const row = ws.addRow([when]);
        row.getCell(1).numFmt = 'yyyy-mm-dd';
    });

    const { grid } = await xlsxBufferToGrid(buffer);

    assert.ok(grid[1][0] instanceof Date, 'expected a Date instance for a date-formatted cell');
    assert.equal(grid[1][0].toISOString().slice(0, 10), '2026-03-25');
});

test('xlsxBufferToGrid keeps a fully blank row as its own entry so row numbers still line up', async () => {
    const buffer = await buildWorkbookBuffer((ws) => {
        ws.addRow(['A']);
        ws.addRow([]); // blank row 2
        ws.addRow(['x']); // row 3
    });

    const { grid } = await xlsxBufferToGrid(buffer);

    assert.equal(grid.length, 3);
    assert.deepEqual(grid[1], ['']);
});

test('xlsxBufferToGrid on a workbook with no sheets returns an empty grid and null sheet name', async () => {
    const workbook = new ExcelJS.Workbook();
    const buffer = await workbook.xlsx.writeBuffer();

    const { sheetName, grid } = await xlsxBufferToGrid(buffer);

    assert.equal(sheetName, null);
    assert.deepEqual(grid, []);
});

test('jsonRowsToXlsxBuffer writes a header row from the first object\'s keys, then one row per object', async () => {
    const buffer = await jsonRowsToXlsxBuffer(
        [
            { Name: 'Example Institute Candidate', Skill: 'Java' },
            { Name: 'Second Sample Candidate', Skill: '' }
        ],
        'Export'
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const worksheet = workbook.worksheets[0];

    assert.equal(worksheet.name, 'Export');
    assert.deepEqual(worksheet.getRow(1).values.slice(1), ['Name', 'Skill']);
    assert.deepEqual(worksheet.getRow(2).values.slice(1), ['Example Institute Candidate', 'Java']);
    assert.deepEqual(worksheet.getRow(3).values.slice(1), ['Second Sample Candidate', '']);
});

test('jsonRowsToXlsxBuffer on an empty row list still produces a readable, header-less sheet', async () => {
    const buffer = await jsonRowsToXlsxBuffer([], 'Export');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const worksheet = workbook.worksheets[0];

    assert.equal(worksheet.name, 'Export');
    assert.equal(worksheet.rowCount, 0);
});
