#!/usr/bin/env node
'use strict';

/**
 * Companion to evals/parseCorpus.js. Offline, no model.
 *
 *   node evals/parseCorpusDiff.js diff <before.json> <after.json>
 *       Every file whose name, email, phone, location, links, role count, total
 *       years, gap count or any role field changed, and a one-line summary per
 *       field. Works on anonymised runs too (it compares the hashes and flags).
 *   node evals/parseCorpusDiff.js score <run.json> <ANSWER_KEY.csv>
 *       Against a corpus answer key: name correct, dated years within 0.5 of the key
 *       (years_from_dates), role count equal to the key (roles). A "twin_resume_NN"
 *       file is scored against the key row of "resume_NN".
 */

const fs = require('fs');

const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const ROLE_FIELDS = ['title', 'company', 'location', 'start', 'end', 'type', 'stack', 'hasLocation', 'stackItems', 'titleLooksLikeJob', 'titleIsPlace', 'companyLooksLikeJob'];
const TOP_FIELDS = ['status', 'name', 'email', 'phone', 'location', 'linkedIn', 'github', 'roleCount', 'totalYears', 'statedYears'];

function diffRuns(before, after) {
    const byFile = new Map(before.files.map((f) => [f.file, f]));
    const changes = [];
    const tally = {};
    for (const a of after.files) {
        const b = byFile.get(a.file);
        if (!b) { changes.push({ file: a.file, fields: ['(new file)'] }); continue; }
        const fields = [];
        for (const key of TOP_FIELDS) {
            if (!same(a[key], b[key])) { fields.push(key); tally[key] = (tally[key] || 0) + 1; }
        }
        if (!same(a.gaps, b.gaps)) { fields.push('gaps'); tally.gaps = (tally.gaps || 0) + 1; }
        const n = Math.min((a.roles || []).length, (b.roles || []).length);
        for (let i = 0; i < n; i += 1) {
            for (const key of ROLE_FIELDS) {
                if (!same(a.roles[i][key], b.roles[i][key])) {
                    const label = `role${i + 1}.${key}`;
                    fields.push(label);
                    tally[`role.${key}`] = (tally[`role.${key}`] || 0) + 1;
                }
            }
        }
        if (fields.length) changes.push({ file: a.file, fields, before: b, after: a });
    }
    return { changes, tally, total: after.files.length };
}

// Minimal RFC 4180 reader: the key quotes fields that contain commas.
function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
            else if (c === '"') quoted = false;
            else field += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { row.push(field); field = ''; }
        else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
        else if (c !== '\r') field += c;
    }
    if (field || row.length) { row.push(field); rows.push(row); }
    const [head, ...body] = rows;
    return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ').trim();

function scoreAgainstKey(run, keyRows) {
    const key = new Map(keyRows.map((r) => [r.blind_file, r]));
    const rows = [];
    for (const f of run.files) {
        const k = key.get(f.file.replace(/^twin_/, ''));
        if (!k || f.status !== 'parsed') { rows.push({ file: f.file, missing: true }); continue; }
        const name = typeof f.name === 'object' && f.name ? null : f.name;
        const yearsKey = Number(k.years_from_dates);
        const rolesKey = Number(k.roles);
        rows.push({
            file: f.file,
            nameOk: norm(name) === norm(k.candidate),
            nameGot: name,
            nameKey: k.candidate,
            yearsOk: Number.isFinite(f.totalYears) && Math.abs(f.totalYears - yearsKey) <= 0.5,
            yearsGot: f.totalYears,
            yearsKey,
            rolesOk: f.roleCount === rolesKey,
            rolesGot: f.roleCount,
            rolesKeyN: rolesKey,
        });
    }
    const scored = rows.filter((r) => !r.missing);
    const sum = (pred) => scored.filter(pred).length;
    return {
        scored: scored.length,
        missing: rows.length - scored.length,
        nameOk: sum((r) => r.nameOk),
        yearsOk: sum((r) => r.yearsOk),
        rolesOk: sum((r) => r.rolesOk),
        rows,
    };
}

function main() {
    const [cmd, a, b] = process.argv.slice(2);
    if (cmd === 'diff' && a && b) {
        const { changes, tally, total } = diffRuns(load(a), load(b));
        for (const c of changes) console.log(`${c.file}: ${c.fields.join(', ')}`);
        console.log(`\n${changes.length}/${total} files changed`);
        console.log(Object.entries(tally).map(([k, v]) => `${k}=${v}`).join('  ') || '(no field changed)');
    } else if (cmd === 'score' && a && b) {
        const s = scoreAgainstKey(load(a), parseCsv(fs.readFileSync(b, 'utf8')));
        for (const r of s.rows) {
            if (r.missing) { console.log(`${r.file}: no key row or not parsed`); continue; }
            const bad = [];
            if (!r.nameOk) bad.push(`name "${r.nameGot}" != "${r.nameKey}"`);
            if (!r.yearsOk) bad.push(`years ${r.yearsGot} vs key ${r.yearsKey}`);
            if (!r.rolesOk) bad.push(`roles ${r.rolesGot} vs key ${r.rolesKeyN}`);
            if (bad.length) console.log(`${r.file}: ${bad.join('; ')}`);
        }
        console.log(`\nscored ${s.scored} (unscored ${s.missing}): name ${s.nameOk}/${s.scored}, years within 0.5 ${s.yearsOk}/${s.scored}, role count ${s.rolesOk}/${s.scored}`);
    } else {
        console.log('usage: node evals/parseCorpusDiff.js diff <before.json> <after.json> | score <run.json> <ANSWER_KEY.csv>');
        process.exit(1);
    }
}

if (require.main === module) main();

module.exports = { diffRuns, scoreAgainstKey, parseCsv };
