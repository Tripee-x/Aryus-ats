// About 500 candidate rows. The API reads JSON bodies of up to 2 MB (JSON_LIMIT in
// server/middleware/httpEdge.js), but it creates the rows one at a time and the
// host ends any request after 300 seconds, so a request stays well under that size.
export const MAX_IMPORT_BYTES = 256 * 1024;

const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

// Splits records into requests that fit, in order. Every group holds at least one record.
export function splitRecords(records, maxBytes = MAX_IMPORT_BYTES) {
    const groups = [];
    let bytes = 0;
    for (const record of records) {
        const size = byteLength(record) + 1;
        if (groups.length && bytes + size <= maxBytes) {
            groups[groups.length - 1].push(record);
            bytes += size;
        } else {
            groups.push([record]);
            bytes = size;
        }
    }
    return groups;
}

// Sends the records in order, one request at a time. Like uploadInChunks, never
// throws: a failure reports what was inserted and which records are left.
export async function commitInGroups({ records, post, maxBytes }) {
    let inserted = 0;
    let sent = 0;
    const rowErrors = [];
    for (const group of splitRecords(records, maxBytes)) {
        try {
            const data = await post(group);
            inserted += data.insertedCount || 0;
            rowErrors.push(...(data.errors || []));
            sent += group.length;
        } catch (error) {
            return { inserted, rowErrors, remaining: records.slice(sent), error };
        }
    }
    return { inserted, rowErrors, remaining: [], error: null };
}

// The API lists rows with errors but also returns them as ready to insert. The
// review screen says they are skipped, so they are taken out here.
export function withoutErrorRows(result) {
    const bad = new Set((result.errors || []).map((e) => e.rowNumber));
    const uniqueRecords = (result.uniqueRecords || []).filter((r) => !bad.has(r.excelRowNum));
    return { ...result, uniqueRecords, uniqueCount: uniqueRecords.length };
}

const DUPLICATE_COLUMNS = [
    ['Excel Row', 'excelRowNum'], ['Duplicate Reason', 'duplicateReason'], ['PAN', 'pan'],
    ['Candidate Name', 'candidateName'], ['Mobile Number', 'phone'], ['Email Id', 'email'],
    ['Client Name', 'clientName'], ['Skill', 'skill'], ['Total Experience', 'totalExperience'],
    ['Current Location', 'currentLocation'], ['Notice Period', 'noticePeriod'],
    ['Interview Status', 'interviewStatus'], ['Final Status', 'finalStatus'],
];

// Built in the browser, which already holds every row: sending them all back to
// the API only to receive this file fails once they pass its body limit.
export async function duplicatesWorkbook(records) {
    // Loaded on use: exceljs is large and most visits never need it.
    const { default: ExcelJS } = await import('exceljs');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Duplicate_Records');
    sheet.addRow(DUPLICATE_COLUMNS.map(([label]) => label));
    records.forEach((r) => sheet.addRow(DUPLICATE_COLUMNS.map(([, key]) => r[key] || '')));
    return workbook.xlsx.writeBuffer();
}
