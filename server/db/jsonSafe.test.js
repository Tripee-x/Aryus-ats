const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { jsonSafe, jsonSafeColumns } = require('./jsonSafe');
const { createScreeningRepository, SCORE_JSON_COLUMNS, EVIDENCE_JSON_COLUMNS } = require('./repositories/screeningRepository');

/** Every undefined (or non-JSON value) anywhere inside `value`, as a path. */
const strays = (value, at = '$') => {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return [at];
    if (Array.isArray(value)) return value.flatMap((v, i) => strays(v, `${at}[${i}]`));
    if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strays(v, `${at}.${k}`));
    return [];
};

test('undefined inside an array becomes null, an undefined key is dropped', () => {
    const out = jsonSafe({ a: undefined, list: [undefined, 'P0', undefined], nested: { b: undefined, c: [1, [undefined]] } });
    assert.deepEqual(out, { list: [null, 'P0', null], nested: { c: [1, [null]] } });
    assert.deepEqual(strays(out), []);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'survives a JSON round trip unchanged');
});

test('functions, symbols, NaN and Infinity cannot reach the database', () => {
    const out = jsonSafe({ f() {}, s: Symbol('x'), arr: [() => 1, Symbol('y'), NaN, Infinity, -Infinity, 3] });
    assert.deepEqual(out, { arr: [null, null, null, null, null, 3] });
});

test('dates become ISO strings, bigints decimal strings, an invalid date null', () => {
    const out = jsonSafe({ at: new Date('2026-10-04T10:00:00Z'), bad: new Date('nope'), big: 12n });
    assert.deepEqual(out, { at: '2026-10-04T10:00:00.000Z', bad: null, big: '12' });
});

test('real values are untouched, and the input is not mutated', () => {
    const input = { score: 0, ok: false, text: '', none: null, list: [], obj: {} };
    const frozen = JSON.parse(JSON.stringify(input));
    assert.deepEqual(jsonSafe(input), frozen);
    const dirty = { list: [undefined] };
    jsonSafe(dirty);
    assert.equal(dirty.list.length, 1);
    assert.equal(dirty.list[0], undefined, 'the caller\'s object keeps its own shape');
});

test('a circular reference does not throw', () => {
    const a = { name: 'a', list: [] };
    a.self = a;
    a.list.push(a);
    let out;
    assert.doesNotThrow(() => { out = jsonSafe(a); });
    assert.equal(out.name, 'a');
    assert.equal(out.self, null);
    assert.deepEqual(out.list, [null]);
    assert.doesNotThrow(() => JSON.stringify(out));
});

test('a shared (non-circular) reference is kept in both places', () => {
    const shared = { x: 1 };
    assert.deepEqual(jsonSafe({ a: shared, b: [shared] }), { a: { x: 1 }, b: [{ x: 1 }] });
});

test('top-level undefined stays undefined, Prisma null sentinels pass through', () => {
    assert.equal(jsonSafe(undefined), undefined);
    assert.equal(jsonSafe(null), null);
    assert.equal(jsonSafe('text'), 'text');
    const { Prisma } = require('@prisma/client');
    assert.equal(jsonSafe(Prisma.DbNull), Prisma.DbNull);
    assert.deepEqual(jsonSafe({ erase: Prisma.JsonNull }), { erase: Prisma.JsonNull });
});

test('jsonSafeColumns cleans only the named columns and leaves text columns alone', () => {
    const data = { classification: 'P0', reasoning: 'text', secondOpinionJson: { c: [undefined] }, gateJson: undefined, other: { keep: [undefined] } };
    const out = jsonSafeColumns(data, ['secondOpinionJson', 'gateJson', 'missing']);
    assert.deepEqual(out.secondOpinionJson, { c: [null] });
    assert.equal('gateJson' in out, false, 'an undefined column is simply not written');
    assert.equal('missing' in out, false);
    assert.equal(out.reasoning, 'text');
    assert.deepEqual(out.other, { keep: [undefined] }, 'a column that is not listed is the caller\'s business');
    assert.equal(jsonSafeColumns(null, ['a']), null);
});

// The guard is only as good as its column list. Check it against the schema.
const schema = fs.readFileSync(path.join(__dirname, '..', 'prisma', 'schema.prisma'), 'utf8');
const jsonColumnsOf = (model) => {
    const body = new RegExp(`^model\\s+${model}\\s*\\{([\\s\\S]*?)^\\}`, 'm').exec(schema)[1];
    return body.split('\n').map((l) => l.trim().split(/\s+/)).filter(([name, type]) => name && /^Json\??$/.test(type || '')).map(([name]) => name);
};

test('the repository guards every Json column of CandidateScore and EvidenceItem', () => {
    assert.deepEqual([...SCORE_JSON_COLUMNS].sort(), jsonColumnsOf('CandidateScore').sort());
    assert.deepEqual([...EVIDENCE_JSON_COLUMNS].sort(), jsonColumnsOf('EvidenceItem').sort());
});

// A db that refuses what Prisma refuses: an undefined element inside an array (an
// undefined object KEY is fine to Prisma, it is just omitted).
const undefinedInArray = (value, at = '$') => {
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
            if (value[i] === undefined) return `${at}[${i}]`;
            const deeper = undefinedInArray(value[i], `${at}[${i}]`);
            if (deeper) return deeper;
        }
    } else if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        for (const [k, v] of Object.entries(value)) {
            const deeper = undefinedInArray(v, `${at}.${k}`);
            if (deeper) return deeper;
        }
    }
    return null;
};

const prismaLikeDb = () => {
    const saved = [];
    return {
        saved,
        candidateScore: {
            create: async ({ data }) => {
                const hit = undefinedInArray(data);
                if (hit) {
                    throw Object.assign(
                        new Error(`\nInvalid \`prisma.candidateScore.create()\` invocation:\n\nInvalid value for argument \`${hit}\``),
                        { name: 'PrismaClientValidationError' },
                    );
                }
                saved.push(data);
                return { id: 's1', ...data };
            },
        },
    };
};

test('the fake db really does throw on undefined in a JSON array (so the guard below proves something)', async () => {
    const db = prismaLikeDb();
    await assert.rejects(
        db.candidateScore.create({ data: { secondOpinionJson: { classifications: [undefined] } } }),
        (err) => err.name === 'PrismaClientValidationError' && /Invalid value for argument/.test(err.message),
    );
});

test('createScore saves a score whose second-opinion record held undefined', async () => {
    const db = prismaLikeDb();
    const repo = createScreeningRepository(db);
    const score = await repo.createScore(
        {
            applicationId: 'a', classification: 'Baseline', reasoning: 'text',
            secondOpinionJson: { ran: true, first_classification: undefined, classifications: [undefined, 'P0', undefined] },
            scoreMetricsJson: { per_rule: [{ rule_id: 'R1', earned: undefined }] },
        },
        [{ ruleId: 'R1', verdict: 'pass', evidenceQuote: 'q', reviewReasons: [undefined, { code: 'X' }] }],
    );
    assert.deepEqual(db.saved[0].secondOpinionJson, { ran: true, classifications: [null, 'P0', null] });
    assert.deepEqual(db.saved[0].scoreMetricsJson, { per_rule: [{ rule_id: 'R1' }] });
    assert.deepEqual(db.saved[0].evidence.create[0].reviewReasons, [null, { code: 'X' }]);
    assert.equal(db.saved[0].reasoning, 'text');
    assert.equal(score.id, 's1');
});
