import { describe, it, expect } from 'vitest';
import { formatInr } from './money';

describe('formatInr', () => {
    it('uses the rupee sign, en-IN grouping and two decimals', () => {
        expect(formatInr(0)).toBe('₹0.00');
        expect(formatInr(0.14)).toBe('₹0.14');
        expect(formatInr(1234567.891)).toBe('₹12,34,567.89');
        expect(formatInr(-5)).toBe('-₹5.00');
    });

    it('keeps precision below one paisa and never prints NaN', () => {
        expect(formatInr(0.0034)).toBe('₹0.0034');
        expect(formatInr(0.00002)).toBe('<₹0.0001');
        expect(formatInr(undefined)).toBe('₹0.00');
        expect(formatInr('abc')).toBe('₹0.00');
    });
});
