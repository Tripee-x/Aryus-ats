const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEvidenceCards } = require('./evidenceCards');

const RESUME = [
    'Priya Sharma',
    'EXPERIENCE',
    'Zenith Payments — Senior Backend Engineer (Jan 2020 - Present)',
    'Owned the payments settlement service handling real production traffic.',
    'EDUCATION',
    'Bachelor of Technology, Indian Institute of Technology Bombay, 2018',
].join('\n');

const FACTS = {
    name: 'Priya Sharma',
    work_experience: [{
        company: 'Zenith Payments',
        role: 'Senior Backend Engineer',
        start_date: '2020-01',
        end_date: 'present',
        duration_months: 53,
        description: 'Owned the payments settlement service handling real production traffic.',
    }],
    education: [{ degree: 'Bachelor of Technology', institution: 'Indian Institute of Technology Bombay', year: 2018 }],
};

test('builds cards whose source_text traces verbatim to the resume', () => {
    const { cards } = buildEvidenceCards(FACTS, RESUME);
    assert.ok(cards.length >= 2);
    for (const card of cards) {
        assert.ok(card.source_text && card.source_text.length > 0);
        assert.equal(card.confidence, 'high');
    }
    const work = cards.find((c) => c.field === 'work_experience');
    assert.match(work.source_text, /payments settlement service/);
});

test('a fabricated source_text is dropped, never emitted', () => {
    const factsWithLie = {
        work_experience: [{
            company: 'Zenith Payments',
            role: 'Senior Backend Engineer',
            start_date: '2020-01',
            end_date: 'present',
            // This sentence is NOT anywhere in the resume text.
            description: 'Single-handedly increased revenue by 400 percent across all regions.',
        }],
    };
    const { cards, dropped } = buildEvidenceCards(factsWithLie, RESUME);
    assert.equal(cards.some((c) => /400 percent/.test(c.source_text)), false);
    assert.ok(dropped >= 1);
});

test('allowlist ranks rubric-relevant fields first', () => {
    const { cards } = buildEvidenceCards(FACTS, RESUME, { allowlist: ['education'] });
    assert.equal(cards[0].field, 'education');
});

test('never throws on malformed input', () => {
    for (const bad of [null, undefined, 'x', 42, { work_experience: 'nope' }]) {
        assert.doesNotThrow(() => buildEvidenceCards(bad, ''));
    }
});

test('respects the max cap', () => {
    const many = { work_experience: Array.from({ length: 30 }, () => ({
        role: 'Engineer', company: 'Zenith Payments',
        description: 'Owned the payments settlement service handling real production traffic.',
    })) };
    const { cards } = buildEvidenceCards(many, RESUME, { max: 5 });
    assert.equal(cards.length, 5);
});
