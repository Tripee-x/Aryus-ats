#!/usr/bin/env node
'use strict';

/**
 * Zero-model parse harness. Runs the product's OWN bulk-parse path over a
 * directory of resumes and writes what it read as JSON, so a parser change can
 * be measured on a corpus before and after.
 *
 * NO MODEL CALLS, no API server, no database. It calls
 * services/ats/bulkUpload.js createParseBatch, the function POST /api/ats/bulk-parse
 * uses, with the same dependencies atsController.bulkParse hands it
 * (validateResumeFile, extractResumeWithStyles with local OCR, checkIngestionIntegrity,
 * hiddenTextFindingsAt, parseResume, parseContact). The only stand-ins are an
 * in-memory `prisma` (two create calls) and the absence of a file store. The
 * parse and contact functions are wrapped, not replaced: the wrapper calls the
 * real function and keeps the full result, because the batch item itself carries
 * only name / email / phone and this harness also reports roles, years and gaps.
 *
 * CLI (from server/):
 *   node evals/parseCorpus.js --dir <dir> --out <file.json> [options]
 *     --dir <dir>        directory of .pdf / .docx files (non-recursive)
 *     --list <file>      only the file names listed in this text file (one per line)
 *     --out <file>       write the JSON here (default: stdout)
 *     --anonymise        real candidates: file names become short hashes and every
 *                        value that could identify a person (name, email, phone,
 *                        location, links, role titles, companies, stacks, the roles a
 *                        career gap sits between) becomes a
 *                        keyed hash (secret salt, see below) plus a shape flag. Counts, dates and years stay.
 *                        The salt comes from PARSE_CORPUS_SALT or PARSE_CORPUS_SALT_FILE and
 *                        must live outside the repo; reuse it across before/after runs.
 *     --now YYYY-MM-DD   what "present" means (default 2026-10-04, so two runs on
 *                        different days compare cleanly)
 *     --concurrency <n>  files in flight (default 3: OCR is heavy)
 *
 * Output: { corpus, generatedAt, now, anonymised, count, files: [record] } where a
 * record is { file, status, reason?, name, email, phone, location, linkedIn, github,
 * roles: [{ title, company, location, start, end, type, stack, descriptionChars }],
 * roleCount, totalYears, statedYears, gaps: [{ afterRole, beforeRole, months }],
 * textChars }. `title` is the role field, `company` the company field, exactly as
 * the parser filed them (a swap shows up as a title that looks like a company).
 *
 * Compare two outputs with evals/parseCorpusDiff.js.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Never let a stray .env or key reach this process: the harness is offline.
for (const key of ['DEEPSEEK_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY']) {
    process.env[key] = '';
}

const { isPlaceName } = require('../utils/placeNames');

// The salt is a secret kept OUTSIDE the repo: a salt in the source would let anyone
// brute-force a phone number or a common name from the output. Set PARSE_CORPUS_SALT,
// or PARSE_CORPUS_SALT_FILE to a local file holding it; use the same one for the
// before and after runs so their hashes still line up.
let saltCache = null;
const saltValue = () => {
    if (saltCache) return saltCache;
    let salt = process.env.PARSE_CORPUS_SALT || '';
    if (!salt && process.env.PARSE_CORPUS_SALT_FILE) salt = fs.readFileSync(process.env.PARSE_CORPUS_SALT_FILE, 'utf8').trim();
    if (salt.length < 16) {
        throw new Error('--anonymise needs a secret salt of 16+ characters outside the repo: set PARSE_CORPUS_SALT or PARSE_CORPUS_SALT_FILE.');
    }
    saltCache = salt;
    return salt;
};
const hash = (value) => crypto.createHmac('sha256', saltValue()).update(String(value).toLowerCase().trim()).digest('hex').slice(0, 8);
const JOB_WORD = /\b(engineer|developer|manager|analyst|scientist|designer|consultant|architect|lead|intern|director|head|specialist|administrator|officer|associate|executive|technician|programmer|devops|sre|qa|founder|researcher|trainee|vp|principal|staff|president)\b/i;

function parseArgs(argv) {
    const args = { concurrency: 3, now: '2026-10-04' };
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === '--anonymise' || a === '--anonymize') args.anonymise = true;
        else if (a === '--dir') args.dir = argv[++i];
        else if (a === '--list') args.list = argv[++i];
        else if (a === '--out') args.out = argv[++i];
        else if (a === '--now') args.now = argv[++i];
        else if (a === '--concurrency') args.concurrency = Number(argv[++i]) || 3;
        else if (a === '--help' || a === '-h') args.help = true;
        else throw new Error(`Unknown argument ${a}`);
    }
    return args;
}

// A stack line a role carries, however the parser names the field. Read defensively
// so the same harness measures the code before and after the field exists.
const stackOf = (role) => {
    const s = role.stack || role.technologies || null;
    if (Array.isArray(s)) return s.join(', ');
    return s || null;
};

function shape(value, anon) {
    if (value == null || value === '') return null;
    return anon ? { h: hash(value), words: String(value).trim().split(/\s+/).length } : value;
}

function toRecord({ file, item, facts, contact, anon }) {
    const rec = { file: anon ? hash(file) : file, status: item.status };
    if (item.status !== 'parsed') {
        rec.reason = item.failureReason || null;
        return rec;
    }
    const roles = (facts.work_experience || []).map((r) => {
        const title = r.role || null;
        const company = r.company || null;
        const stack = stackOf(r);
        const base = {
            start: r.start_date || null,
            end: r.end_date || null,
            type: r.type || null,
            descriptionChars: r.description ? String(r.description).length : 0,
        };
        if (!anon) return { title, company, location: r.location || null, ...base, stack };
        return {
            title: shape(title, true),
            company: shape(company, true),
            titleLooksLikeJob: title ? JOB_WORD.test(title) : null,
            titleIsPlace: title ? isPlaceName(title) : null,
            companyLooksLikeJob: company ? JOB_WORD.test(company) : null,
            hasLocation: Boolean(r.location),
            stackItems: stack ? String(stack).split(',').length : 0,
            ...base,
        };
    });
    Object.assign(rec, {
        name: shape(item.candidateName, anon),
        email: shape(item.candidateEmail, anon),
        phone: shape(item.phone, anon),
        location: shape(contact.location, anon),
        linkedIn: shape(contact.linkedIn, anon),
        github: shape(contact.github, anon),
        roles,
        roleCount: roles.length,
        totalYears: facts.total_experience_years ?? null,
        statedYears: facts.stated_experience_years ?? null,
        // A gap's neighbours are the parser's "Title @ Company" labels: as identifying
        // as the role fields, so hashed the same way.
        gaps: (facts.career_gaps_months || []).map((g) => ({
            afterRole: shape(g.after_role, anon), beforeRole: shape(g.before_role, anon), months: g.gap_months ?? null,
        })),
        textChars: item.resumeText ? item.resumeText.length : 0,
    });
    return rec;
}

async function run({ dir, list, anonymise = false, now = '2026-10-04', concurrency = 3 }) {
    const names = fs.readdirSync(dir).filter((n) => /\.(pdf|docx)$/i.test(n)).sort();
    let wanted = names;
    if (list) {
        const set = new Set(fs.readFileSync(list, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
        wanted = names.filter((n) => set.has(n));
    }

    // Same wiring as controllers/atsController.js bulkParse.
    const { createParseBatch } = require('../services/ats/bulkUpload');
    const { extractResumeWithStyles } = require('../services/screeningBridge');
    const { parseResume } = require('../services/ingestion/resumeParser');
    const { parseContact } = require('../services/ingestion/resumeContact');
    const { validateResumeFile } = require('../utils/pdfValidator');
    const { checkIngestionIntegrity, hiddenTextFindingsAt } = require('../services/ingestion/integrityGate');
    const { mapWithConcurrency } = require('../utils/concurrency');

    const nowDate = new Date(`${now}T12:00:00Z`);
    const factsByText = new Map();
    const contactByText = new Map();
    const prisma = {
        bulkUploadBatch: { create: async () => ({ id: 'offline-batch' }), update: async () => ({ id: 'offline-batch' }) },
        bulkUploadItem: { create: async ({ data }) => ({ ...data }) },
    };

    const files = wanted.map((n) => ({ originalname: n, buffer: fs.readFileSync(path.join(dir, n)) }));
    const result = await createParseBatch({
        jobId: 'offline-job',
        uploadedById: 'offline-user',
        files,
        parseConcurrency: concurrency,
        deps: {
            prisma,
            extractResumeWithStyles,
            // Wrapped, not replaced: the real function runs, its full result is kept.
            parseResume: (text) => {
                const facts = parseResume(text, { now: nowDate });
                factsByText.set(text, facts);
                return facts;
            },
            extractContact: (text, opts) => {
                const contact = parseContact(text, opts);
                contactByText.set(text, contact);
                return contact;
            },
            concurrency: mapWithConcurrency,
            validateFile: validateResumeFile,
            checkIngestionIntegrity,
            hiddenTextFindingsAt,
        },
    });

    const records = result.items.map((item, i) => toRecord({
        file: wanted[i],
        item,
        facts: factsByText.get(item.resumeText) || {},
        contact: contactByText.get(item.resumeText) || {},
        anon: anonymise,
    }));
    return {
        generatedAt: new Date().toISOString(),
        now,
        anonymised: Boolean(anonymise),
        count: records.length,
        files: records,
    };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help || !args.dir) {
        console.log('usage: node evals/parseCorpus.js --dir <dir> [--list f] [--out f] [--anonymise] [--now YYYY-MM-DD] [--concurrency n]');
        process.exit(args.help ? 0 : 1);
    }
    // Quiet the pdf.js font warnings: the output is the JSON, not the log.
    const out = await run(args);
    const json = JSON.stringify({ corpus: path.basename(args.dir), ...out }, null, 1);
    if (args.out) fs.writeFileSync(args.out, `${json}\n`);
    else process.stdout.write(`${json}\n`);
    const parsed = out.files.filter((f) => f.status === 'parsed').length;
    console.error(`[parseCorpus] ${parsed}/${out.count} parsed${args.out ? ` -> ${args.out}` : ''}`);
}

if (require.main === module) {
    main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
}

module.exports = { run, toRecord, hash };
