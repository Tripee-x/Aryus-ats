// Usage: node scripts/calibrateResumeSignals.js <dir> [<dir>...]  Prints counts only, never file content.
//
// Mirrors production's extraction path (screeningBridge.extractResumeText): OCR
// is wired in via localOcr, the same way real uploads are read. Without this, a
// scanned/blank-template file stops at NEEDS_OCR here while production recovers
// its text via OCR and scores it, and the "refused" counts measured here would be
// meaningless.
const fs = require('fs'); const path = require('path');
const { extractDocument } = require('../services/ingestion/extract');
const { localOcr } = require('../services/ingestion/ocr');
const { resumeSignals } = require('../services/ingestion/resumeSignals');
(async () => {
    for (const dir of process.argv.slice(2)) {
        const files = fs.readdirSync(dir).filter((f) => /\.(pdf|docx)$/i.test(f));
        let refused = 0; let skipped = 0; const hist = {}; const skipCodes = {};
        for (const f of files) {
            const r = await extractDocument(fs.readFileSync(path.join(dir, f)), {
                fileName: f,
                ocr: (buf) => localOcr(buf, { fileName: f }),
            });
            if (!r.ok) {
                skipped++; skipCodes[r.code] = (skipCodes[r.code] || 0) + 1; continue;
            }
            const s = resumeSignals(r.text); hist[s.score] = (hist[s.score] || 0) + 1; if (!s.isResume) refused++;
        }
        console.log(JSON.stringify({ dir, files: files.length, scored: files.length - skipped, skipped, skipCodes, refused, scoreHistogram: hist }));
    }
})();
