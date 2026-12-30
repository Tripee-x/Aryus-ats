// A "skills listed, never used" risk check is decided in code from the resume's own facts, so it is not
// charged when the resume contradicts it and not charged twice when a scored rule already marked the same skill down.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { assessSkillClaimFlag, skillClaimShape, familiarOnly, OUTCOME, DROP_REASON, NOTE_REASON } = require('./redFlagGate');

const RF2 = {
    rule_id: 'RF2', type: 'red_flag', score_penalty: 10,
    description: 'The skills section lists Kafka, Go or microservices, but no role or project description shows work with messaging systems or Go services.',
};
const R4 = { rule_id: 'R4', type: 'baseline', weight: 4, description: 'A role shows designing or operating an event-driven architecture on Kafka or a similar messaging system.' };
const R5 = { rule_id: 'R5', type: 'baseline', weight: 3, description: 'Has built production services in Go, or has picked up a second backend language and shipped real services with it.' };
const RULES = [RF2, R4, R5];

const base = (over = {}) => ({
    rule: RF2,
    flag: { rule_id: 'RF2', note: 'Kafka is listed under skills but no role describes it.' },
    facts: {
        skills: ['Node.js', 'Kafka', 'PostgreSQL'],
        work_experience: [{ role: 'Backend Engineer', company: 'Acme', description: 'Built NestJS APIs on PostgreSQL for the billing service.' }],
        projects: [],
    },
    resumeText: 'Skills\nNode.js, Kafka, PostgreSQL\nExperience\nBuilt NestJS APIs on PostgreSQL for the billing service.',
    rules: RULES,
    evidenceItems: [{ rule_id: 'R4', verdict: 'fail' }, { rule_id: 'R5', verdict: 'fail' }],
    ...over,
});

test('only a skills-against-the-work check is assessed', () => {
    assert.equal(skillClaimShape(RF2), true);
    assert.equal(skillClaimShape({ type: 'red_flag', description: 'Every role lists the same CRUD-service scope with no growth in system complexity.' }), false);
    assert.equal(skillClaimShape({ type: 'red_flag', description: 'Titled senior but every role is described as contributing to a team codebase.' }), false);
    assert.equal(skillClaimShape({ type: 'red_flag', description: 'Skills: Kafka, Redis' }), false, 'a bare mention of skills is not the shape');
    assert.equal(assessSkillClaimFlag(base({ rule: { type: 'red_flag', description: 'Every role lists the same scope.' } })), null);
});

test('(a) a role shows the skill the check names: the flag is dropped, not charged', () => {
    const out = assessSkillClaimFlag(base({
        facts: {
            skills: ['Kafka', 'Node.js'],
            work_experience: [{ role: 'SDE', company: 'Acme', description: 'Consumed Kafka topics for ledger events and replayed failed batches.' }],
        },
    }));
    assert.equal(out.outcome, OUTCOME.DROP);
    assert.equal(out.reason, DROP_REASON.SHOWN);
    assert.deepEqual(out.skills.map((s) => [s.skill, s.status]), [['Kafka', 'shown']]);
});

test('(a) a project that shows the skill counts the same as a role', () => {
    const out = assessSkillClaimFlag(base({
        facts: { skills: ['Kafka'], work_experience: [{ role: 'SDE', description: 'Built dashboards.' }], projects: [{ name: 'Replay tool', description: 'A Kafka consumer that replays dead letters.' }] },
    }));
    assert.equal(out.outcome, OUTCOME.DROP);
});

test('(b) a scored rule on the same skill already marked it down: a free note, not a second charge', () => {
    const out = assessSkillClaimFlag(base());
    assert.equal(out.outcome, OUTCOME.NOTE);
    assert.equal(out.reason, NOTE_REASON);
    assert.deepEqual(out.skills, [{ skill: 'Kafka', status: 'paid', scored_rules: [{ rule_id: 'R4', verdict: 'fail' }] }]);
});

test('(b) partial counts as paid; pass, needs_review and an unscored skill do not', () => {
    assert.equal(assessSkillClaimFlag(base({ evidenceItems: [{ rule_id: 'R4', verdict: 'partial' }] })).outcome, OUTCOME.NOTE);
    assert.equal(assessSkillClaimFlag(base({ evidenceItems: [{ rule_id: 'R4', verdict: 'pass' }] })).outcome, OUTCOME.CHARGE, 'a pass on the Kafka rule paid nothing');
    assert.equal(assessSkillClaimFlag(base({ evidenceItems: [{ rule_id: 'R4', verdict: 'needs_review' }] })).outcome, OUTCOME.CHARGE, 'an undecided rule paid nothing');
    assert.equal(assessSkillClaimFlag(base({ rules: [RF2, R5] })).outcome, OUTCOME.CHARGE, 'no scored rule names Kafka');
});

test('a skill the check names that no role shows and no rule paid for still costs, as before', () => {
    const out = assessSkillClaimFlag(base({
        rule: { ...RF2, description: 'The skills section lists Kafka, Cassandra or Redis, but no role or project shows work with them.' },
        facts: { skills: ['Kafka', 'Cassandra'], work_experience: [{ role: 'SDE', description: 'Built APIs.' }] },
        evidenceItems: [{ rule_id: 'R4', verdict: 'fail' }],
    }));
    assert.equal(out.outcome, OUTCOME.CHARGE);
    assert.deepEqual(out.skills.map((s) => [s.skill, s.status]), [['Kafka', 'paid'], ['Cassandra', 'unpaid']], 'one unpaid skill is enough');
});

test('"familiar with" is not a claim: the check does not apply to it', () => {
    const out = assessSkillClaimFlag(base({
        facts: { skills: ['Node.js', 'Go'], work_experience: [{ role: 'SDE', description: 'Built NestJS APIs.' }] },
        resumeText: 'Skills\nNode.js, NestJS\nFamiliar with: Go, Rust\nExperience\nBuilt NestJS APIs.',
        evidenceItems: [],
    }));
    assert.equal(out.outcome, OUTCOME.DROP);
    assert.equal(out.reason, DROP_REASON.FAMILIAR);
});

test('familiar-only reads the label on the line, the heading above it, and a bracketed qualifier', () => {
    assert.equal(familiarOnly('Familiar with Go and Rust', 'Go'), true);
    assert.equal(familiarOnly('Languages\nFamiliar with\nGo, Rust', 'Go'), true, 'heading above');
    assert.equal(familiarOnly('Skills: Kafka (basic), Redis', 'Kafka'), true);
    assert.equal(familiarOnly('Skills: Go, Python', 'Go'), false, 'a plain skills line is a claim');
    assert.equal(familiarOnly('Skills: Go\nFamiliar with Go', 'Go'), false, 'one plain listing is enough to make it a claim');
    assert.equal(familiarOnly('nothing about it', 'Go'), false, 'unseen is not familiar');
    assert.equal(familiarOnly('Led learning sessions on Kafka for the team', 'Kafka'), false, 'a verb phrase is not a label');
    assert.equal(familiarOnly('Currently learning Kafka', 'Kafka'), true);
    assert.equal(familiarOnly('Familiar with Go, expert in Java, Kafka', 'Kafka'), false, 'a stronger tier ends the label');
});

test('a familiarity word inside a skill name, another skill\'s qualifier or a heading is not a label', () => {
    assert.equal(familiarOnly('Skills: Machine Learning, Python, Kafka', 'Kafka'), false, 'Machine Learning');
    assert.equal(familiarOnly('Skills: Visual Basic, Go, Kafka', 'Kafka'), false, 'Visual Basic');
    assert.equal(familiarOnly('Skills: Go (basic), Java, Kafka', 'Kafka'), false, 'another skill\'s qualifier');
    assert.equal(familiarOnly('Machine Learning & Data\nKafka, Spark, Python', 'Kafka'), false, 'a heading that only contains the word');
    assert.equal(familiarOnly('Tools: Learning Management System, Kafka', 'Kafka'), false, 'Learning Management System');
    assert.equal(familiarOnly('Skills: Go (basic), Java, Kafka', 'Go'), true, 'its own qualifier still counts');
    assert.equal(familiarOnly('Exposure: Go, Rust', 'Rust'), true);
    assert.equal(familiarOnly('Also familiar with: Go, Python', 'Go'), true);
    assert.equal(familiarOnly('Skills: Deep Learning, Kafka, Go', 'Go'), false);
});

test('a short ambiguous name only counts spelled exactly: "go" the verb is not the skill Go', () => {
    const out = assessSkillClaimFlag(base({
        rule: { ...RF2, description: 'The skills section lists Go or Rust, but no role shows work with them.' },
        facts: { skills: ['Go'], work_experience: [{ role: 'SDE', description: 'Owned the go-live of the payments cutover.' }] },
        evidenceItems: [],
    }));
    assert.equal(out.skills.find((s) => s.skill === 'Go').status, 'unpaid', 'a go-live is not Go');
});

test('nothing decidable returns null so the flag keeps its existing behaviour', () => {
    assert.equal(assessSkillClaimFlag(base({ facts: { skills: [], work_experience: [] } })), null, 'no parsed skills list');
    assert.equal(assessSkillClaimFlag(base({ facts: { skills: ['Excel'], work_experience: [] }, flag: { note: 'Something else.' } })), null, 'the check names nothing the candidate lists');
    assert.equal(assessSkillClaimFlag(undefined), null);
    assert.equal(assessSkillClaimFlag({ rule: RF2, facts: null }), null);
});

test('when the rubric names no listed skill the model\'s note is read, and only then', () => {
    const vague = { ...RF2, description: 'The skills section lists tools, but no role shows work with them.' };
    const out = assessSkillClaimFlag(base({
        rule: vague,
        flag: { note: 'Skills list Kafka but no role uses it.' },
        facts: { skills: ['Kafka'], work_experience: [{ role: 'SDE', description: 'Built Kafka consumers.' }] },
    }));
    assert.equal(out.outcome, OUTCOME.DROP);
});

test('same facts, same answer: the decision is a pure function of the resume', () => {
    const a = assessSkillClaimFlag(base());
    const b = assessSkillClaimFlag(base({ flag: { rule_id: 'RF2', note: 'A completely different sentence about Python.' } }));
    assert.deepEqual(a, b, 'the model\'s wording does not move the outcome when the rubric names the skill');
});

test('a skills line with Deep Learning does not waive an unsupported Kafka/Go claim', () => {
    const out = assessSkillClaimFlag(base({
        rule: { ...RF2, description: 'The skills section lists Kafka or Go, but no role or project shows work with them.' },
        facts: { skills: ['Kafka', 'Go', 'Deep Learning'], work_experience: [{ role: 'SDE', description: 'Built REST APIs in Java' }] },
        resumeText: 'SKILLS\nDeep Learning, Kafka, Go',
        evidenceItems: [],
    }));
    assert.equal(out.outcome, OUTCOME.CHARGE);
});
