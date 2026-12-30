// The one client formatter for money: every amount is in rupees. The server owns every conversion and
// sends rupees; this only formats them. Kept byte-for-byte in step with server/utils/money.js
// formatInr by a parity test (server/utils/money.test.js).
export function formatInr(inr) {
    const n = Number(inr);
    if (!Number.isFinite(n) || n === 0) return '₹0.00';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    if (abs < 0.0001) return `${sign}<₹0.0001`;
    const digits = abs < 0.01 ? { minimumFractionDigits: 2, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    return `${sign}₹${abs.toLocaleString('en-IN', digits)}`;
}
