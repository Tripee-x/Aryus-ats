const ExcelJS = require('exceljs');
const { assertZipFits } = require('./zipGuard');
const { runIsolated } = require('../services/ingestion/isolate');

const MAX_ROWS = 5000;
const MAX_COLUMNS = 200;

// Shared spreadsheet helpers on exceljs. The `xlsx` (SheetJS) package is avoided
// because it has an unpatched prototype-pollution / ReDoS advisory with no fixed
// release. exceljs only understands the OOXML .xlsx format, so callers should
// reject legacy binary .xls files up front.

const cellToPlainValue = (value) => {
    if (value == null) return '';
    if (value instanceof Date) return value;
    if (typeof value === 'object') {
        if (Array.isArray(value.richText)) return value.richText.map((rt) => rt.text).join('');
        if (typeof value.text === 'string') return value.text; // hyperlink cells
        if ('result' in value) return value.result; // formula cells
        return '';
    }
    return value;
};

// Reads the first worksheet of an .xlsx buffer into a 2D array of row
// values, one array per row (including blank rows, so row indices line up
// with the sheet's own row numbers), each padded out to the sheet's full
// column count with '' for empty cells. Callers rely on this shape for
// fixed-column-index fallbacks.
const readGrid = async (buffer) => {
    assertZipFits(buffer);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) return { sheetName: null, grid: [] };

    // The extent of the cells that hold something. rowCount and columnCount are the
    // file's word for it: two cells in opposite corners make 17 billion.
    let rowCount = 0;
    let colCount = 0;
    worksheet.eachRow({ includeEmpty: false }, (row, r) => {
        row.eachCell({ includeEmpty: false }, (cell, c) => {
            if (cell.value == null || cell.value === '') return;
            rowCount = Math.max(rowCount, r);
            colCount = Math.max(colCount, c);
        });
    });
    if (rowCount > MAX_ROWS || colCount > MAX_COLUMNS) {
        throw Object.assign(new Error(`This sheet is too large. Please use at most ${MAX_ROWS} rows and ${MAX_COLUMNS} columns, starting at the top left.`), { code: 'DOCUMENT_TOO_COMPLEX', status: 422 });
    }
    const grid = [];
    for (let r = 1; r <= rowCount; r++) {
        const row = worksheet.getRow(r);
        const values = [];
        for (let c = 1; c <= colCount; c++) {
            values.push(cellToPlainValue(row.getCell(c).value));
        }
        grid.push(values);
    }
    return { sheetName: worksheet.name, grid };
};

const xlsxBufferToGrid = (buffer) => runIsolated(__filename, 'readGrid', [buffer]);

// Writes an array of plain objects (all sharing the same keys, in the order
// the first row defines them) to a single-sheet .xlsx buffer.
const jsonRowsToXlsxBuffer = async (rows, sheetName) => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(sheetName);
    if (rows.length) {
        const headers = Object.keys(rows[0]);
        worksheet.addRow(headers);
        rows.forEach((row) => worksheet.addRow(headers.map((h) => (row[h] ?? ''))));
    }
    return workbook.xlsx.writeBuffer();
};

module.exports = { readGrid, MAX_ROWS, xlsxBufferToGrid, jsonRowsToXlsxBuffer, cellToPlainValue };
