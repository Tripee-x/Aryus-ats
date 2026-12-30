#!/usr/bin/env node
'use strict';

/**
 * Zero-model hidden-text harness. Runs the product's OWN extraction and hidden-text scan
 * (extractDocument -> integrityGate.hiddenTextFindingsAt, the two calls the upload paths make) over a directory of
 * resumes and writes, per file, which hidden-text findings fire. It is how a change to the scan or to the pdf.js style
 * extraction is measured before and after on several corpora.
 *
 * NO MODEL CALLS, no API server, no database, no OCR: an image-only PDF has no text layer and so no runs to scan,
 * exactly as in production (an OCR'd file carries no styledRuns).
 *
 * CLI (from server/):
 *   node evals/hiddenTextCorpus.js --dir <dir> --out <file.json> [--list <file>] [--anonymise]
 *     --dir <dir>     directory of .pdf / .docx files (non-recursive)
 *     --list <file>   only the file names listed in this text file (one per line)
 *     --out <file>    write the JSON here (default: stdout)
 *     --anonymise     real candidates: file names become their index in the sorted listing and a finding carries
 *                     counts only, never the quarantined text
 *
 * Output: { corpus, generatedAt, anonymised, count, files: [record] } where a record is { file, status, runs,
 * runsWithColor, runsWithBackdrop, colorIndeterminate, findings: { <type>: count } } (`quarantined` holds the first
 * 60 characters of each finding unless --anonymise). Compare two outputs with evals/hiddenTextCorpus.js --diff a b.
 */

const fs = require('fs');
const path = require('path');

for (const key of ['DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY']) {
    process.env[key] = '';
}

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--anonymise' || a === '--anonymize') args.anonymise = true;
        else if (a === '--dir') args.dir = argv[++i];
        else if (a === '--list') args.list = argv[++i];
        else if (a === '--out') args.out = argv[++i];
        else if (a === '--diff') { args.diff = [argv[++i], argv[++i]]; }
        else if (a === '--help' || a === '-h') args.help = true;
        else throw new Error(`Unknown argument ${a}`);
    }
    return args;
}

async function scanFile(buffer, fileName, { anonymise }) {
    const { extractDocument } = require('../services/ingestion/extract');
    const { hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');
    // No OCR: a scanned file has no styledRuns to scan either way.
    const noOcr = async () => { throw new Error('ocr disabled in this harness'); };
    let extracted;
    try {
        extracted = await extractDocument(buffer, { fileName, ocr: noOcr });
    } catch (err) {
        return { status: 'error', reason: String(err.message || err).slice(0, 80) };
    }
    if (!extracted || extracted.ok === false) {
        return { status: 'unreadable', reason: extracted && extracted.code ? extracted.code : 'unreadable' };
    }
    const runs = Array.isArray(extracted.styledRuns) ? extracted.styledRuns : [];
    const found = hiddenTextFindingsAt({ styledRuns: runs, backgroundColor: extracted.backgroundColor });
    const findings = {};
    for (const f of found) findings[f.type] = (findings[f.type] || 0) + 1;
    const record = {
        status: 'scanned',
        runs: runs.length,
        runsWithColor: runs.filter((r) => r.color).length,
        runsWithBackdrop: runs.filter((r) => r.backdrop).length,
        colorIndeterminate: Boolean(extracted.colorIndeterminate),
        findings,
    };
    if (!anonymise) record.quarantined = found.map((f) => ({ type: f.type, text: String(f.quarantined_text || '').slice(0, 60) }));
    return record;
}

async function run({ dir, list, anonymise = false }) {
    const names = fs.readdirSync(dir).filter((n) => /\.(pdf|docx)$/i.test(n)).sort();
    let wanted = names;
    if (list) {
        const set = new Set(fs.readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
        wanted = names.filter((n) => set.has(n));
    }
    const files = [];
    for (let i = 0; i < wanted.length; i += 1) {
        const buffer = fs.readFileSync(path.join(dir, wanted[i]));
        const record = await scanFile(buffer, wanted[i], { anonymise });
        files.push({ file: anonymise ? `file-${i + 1}` : wanted[i], ...record });
    }
    return { corpus: anonymise ? 'anonymised' : path.basename(dir), generatedAt: new Date().toISOString(), anonymised: Boolean(anonymise), count: files.length, files };
}

function diff(a, b) {
    const byFile = new Map(a.files.map((f) => [f.file, f]));
    const changed = [];
    for (const f of b.files) {
        const before = byFile.get(f.file);
        if (!before) continue;
        if (JSON.stringify(before.findings || {}) !== JSON.stringify(f.findings || {})) {
            changed.push({ file: f.file, before: before.findings || {}, after: f.findings || {} });
        }
    }
    return { compared: b.files.length, changed };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); return; }
    if (args.diff) {
        const [a, b] = args.diff.map((p) => JSON.parse(fs.readFileSync(p, 'utf8')));
        console.log(JSON.stringify(diff(a, b), null, 2));
        return;
    }
    if (!args.dir) throw new Error('--dir is required');
    const out = await run(args);
    const json = JSON.stringify(out, null, 2);
    if (args.out) { fs.writeFileSync(args.out, json); console.log(`wrote ${args.out} (${out.count} files)`); } else console.log(json);
}

if (require.main === module) {
    main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { run, diff, scanFile };
