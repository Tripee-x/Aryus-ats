import { describe, it, expect } from 'vitest';
import * as view from './aiUsageView';
import { balanceMessage, modelRateText } from './aiUsageView';

// The AI usage screen speaks rupees: no dollar figure is ever shown.
describe('AI usage screen wording', () => {
    it('the low-balance banner is in rupees with no dollar sign', () => {
        const text = balanceMessage({ inr: 581, original: [{ currency: 'USD', amount: 7 }] });
        expect(text).toContain('₹581.00');
        expect(text).toContain('₹0.00');
        expect(text).not.toContain('$');
    });

    it('shows no provider-currency text: the old "Provider reports USD" tooltip is gone', () => {
        expect(view.balanceTooltip).toBeUndefined();
        const text = balanceMessage({ inr: 1200, original: [{ currency: 'CNY', amount: 100 }] });
        expect(text).not.toMatch(/USD|CNY|Provider reports/);
    });

    it('a model rate is rupees per million tokens', () => {
        expect(modelRateText({ input: 12.45, output: 49.8, unpriced: false })).toBe('₹12.45/M in · ₹49.80/M out');
        expect(modelRateText({ input: 0, output: 0, unpriced: true })).toBe('price unknown');
    });
});
