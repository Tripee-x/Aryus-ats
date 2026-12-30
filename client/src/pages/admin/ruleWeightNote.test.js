import { describe, it, expect } from 'vitest';
import { ruleWeightNote } from './ruleWeightNote';

const label = (id) => `Rule ${id}`;

describe('ruleWeightNote', () => {
    it('says a shared-line rule was lowered, naming the other rule', () => {
        expect(ruleWeightNote({ jd_line_shared: 'R2', weight_shared_from: 23 }, 11, label))
            .toBe('Weight lowered from 23 to 11: the job description line it checks is also checked by “Rule R2”, so the line is not paid twice.');
    });
    it('says a capped rule was capped', () => {
        expect(ruleWeightNote({ weight_capped_from: 27 }, 20, label)).toBe('Weight capped at 20 (it was 27) so that no single rule decides the score.');
    });
    it('never calls a rule reduced when it kept its weight, has no earlier figure, or was raised again', () => {
        expect(ruleWeightNote({ jd_line_shared: 'R2', weight_shared_from: 18 }, 18, label)).toBe('');
        expect(ruleWeightNote({ jd_line_shared: 'R2' }, 18, label)).toBe('');
        expect(ruleWeightNote({ weight_capped_from: 27 }, 30, label)).toBe('');
        expect(ruleWeightNote({}, 12, label)).toBe('');
    });
    it('judges at row precision: a kept 17.4 stored as 17 is not lowered, 11 is; a cap of 20.3 at 20 is not a cap, 27 is', () => {
        expect(ruleWeightNote({ jd_line_shared: 'R1', weight_shared_from: 17.4 }, 17, label)).toBe('');
        expect(ruleWeightNote({ jd_line_shared: 'R1', weight_shared_from: 17.4 }, 11, label)).toMatch(/^Weight lowered from 17\.4 to 11:/);
        expect(ruleWeightNote({ weight_capped_from: 20.3 }, 20, label)).toBe('');
        expect(ruleWeightNote({ weight_capped_from: 27 }, 20, label)).toMatch(/^Weight capped at 20 /);
    });
});
