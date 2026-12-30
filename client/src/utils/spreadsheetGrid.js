// Shared helpers for the client-side "upload a small spreadsheet, read it back
// as a grid of rows" flows (question banks, ad-hoc imports). These replace the
// old `xlsx` (SheetJS) read path, which has an unpatched prototype-pollution /
// ReDoS advisory with no fixed release. exceljs only understands the OOXML
// .xlsx format, so legacy binary .xls files are no longer supported — callers
// should reject those before reading and ask for .xlsx or .csv instead.

const cellToPlainValue = (value) => {
    if (value == null) return '';
    if (typeof value === 'object') {
        if (Array.isArray(value.richText)) return value.richText.map((rt) => rt.text).join('');
        if (typeof value.text === 'string') return value.text; // hyperlink cells
        if (value instanceof Date) return value;
        if ('result' in value) return value.result; // formula cells
        return '';
    }
    return value;
};

// Reads the first worksheet of an .xlsx ArrayBuffer/Buffer into a 2D array of
// row values, one array per non-empty row — the same shape as SheetJS's
// `XLSX.utils.sheet_to_json(ws, { header: 1 })`.
export async function xlsxBufferToGrid(data) {
    // Loaded on use: exceljs is by far the largest dependency.
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(data);
    const worksheet = workbook.worksheets[0];
    const grid = [];
    if (!worksheet) return grid;
    worksheet.eachRow({ includeEmpty: false }, (row) => {
        grid.push(row.values.slice(1).map(cellToPlainValue));
    });
    return grid;
}

// Splits plain CSV text into the same row-of-cells shape. Quote-aware (RFC
// 4180-ish): a field wrapped in double quotes may contain commas, newlines
// and doubled `""` as an escaped quote, matching what a spreadsheet app
// produces when a cell's text itself contains a comma (e.g. a free-text
// question like "Describe your experience with Java, Spring Boot, and
// Hibernate"). A naive comma-split would break that one field into three.
export function csvTextToGrid(text) {
    const input = String(text || '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    let lineLength = 0; // raw chars seen on the current line, ignoring the line terminator itself
    let i = 0;

    const endField = () => {
        row.push(field.trim());
        field = '';
    };
    const endRow = () => {
        endField();
        if (lineLength > 0) rows.push(row);
        row = [];
        lineLength = 0;
    };

    while (i < input.length) {
        const char = input[i];

        if (inQuotes) {
            if (char === '"' && input[i + 1] === '"') {
                field += '"';
                i += 2;
                continue;
            }
            if (char === '"') {
                inQuotes = false;
                i += 1;
                continue;
            }
            field += char;
            lineLength += 1;
            i += 1;
            continue;
        }

        if (char === '"') {
            inQuotes = true;
            lineLength += 1;
            i += 1;
            continue;
        }
        if (char === ',') {
            endField();
            lineLength += 1;
            i += 1;
            continue;
        }
        if (char === '\r') {
            i += 1;
            continue;
        }
        if (char === '\n') {
            endRow();
            i += 1;
            continue;
        }
        field += char;
        lineLength += 1;
        i += 1;
    }
    if (lineLength > 0 || field.length > 0) endRow();

    return rows;
}
