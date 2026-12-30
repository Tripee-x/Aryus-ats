/**
 * Centralized Date & Time utilities for Indian Standard Time (IST, UTC+05:30).
 *
 * Rules:
 *  - Database & server always store timestamps in UTC (ISO string ending in 'Z' or standard Postgres UTC).
 *  - Frontend displays MUST ALWAYS show date and time in IST (Asia/Kolkata).
 *  - User inputs for dates/times represent IST and must be converted to UTC when saving.
 */

export const IST_TIMEZONE = 'Asia/Kolkata';

/**
 * Safely parses any date input into a valid Date object. Returns null if invalid or missing.
 */
export function safeDate(val) {
    if (!val) return null;
    const d = val instanceof Date ? val : new Date(val);
    return isNaN(d.getTime()) ? null : d;
}

/**
 * Formats a timestamp into an IST Date string.
 * Default: "07 Sep 2026" (or configurable via options)
 *
 * @param {string|number|Date} val
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatISTDate(val, options = {}) {
    const d = safeDate(val);
    if (!d) return '—';

    const defaultOptions = {
        timeZone: IST_TIMEZONE,
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        ...options
    };

    return d.toLocaleDateString('en-IN', defaultOptions);
}

/**
 * Formats a timestamp into an IST Time string.
 * Default: "11:25 AM"
 *
 * @param {string|number|Date} val
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatISTTime(val, options = {}) {
    const d = safeDate(val);
    if (!d) return '';

    const defaultOptions = {
        timeZone: IST_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
        ...options
    };

    return d.toLocaleTimeString('en-IN', defaultOptions);
}

/**
 * Formats a timestamp into an IST Date & Time string.
 * Default: "07 Sep 2026, 11:25 AM"
 *
 * @param {string|number|Date} val
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string}
 */
export function formatISTDateTime(val, options = {}) {
    const d = safeDate(val);
    if (!d) return '—';

    const defaultOptions = {
        timeZone: IST_TIMEZONE,
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
        ...options
    };

    return d.toLocaleString('en-IN', defaultOptions);
}

/**
 * Formats today's date in IST for page headers.
 * Example: "Monday, September 7, 2026"
 */
export function formatISTHeaderToday() {
    return new Date().toLocaleDateString('en-US', {
        timeZone: IST_TIMEZONE,
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
}

/**
 * Extracts IST { date: 'YYYY-MM-DD', time: 'HH:mm' } parts from a UTC timestamp.
 * Essential for prefilling HTML <input type="date"> and <input type="time">.
 */
export function getISTParts(val) {
    const d = safeDate(val);
    if (!d) return { date: '', time: '' };

    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: IST_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });

    const parts = formatter.formatToParts(d);
    const p = {};
    parts.forEach(part => { p[part.type] = part.value; });

    let hour = p.hour;
    if (hour === '24') hour = '00';

    return {
        date: `${p.year}-${p.month}-${p.day}`,
        time: `${hour}:${p.minute}`
    };
}

/**
 * Returns 'YYYY-MM-DD' in IST for <input type="date" value={...}>
 */
export function toISTDateInput(val) {
    return getISTParts(val).date;
}

/**
 * Returns 'YYYY-MM-DDTHH:mm' in IST for <input type="datetime-local" value={...}>
 */
export function toISTDateTimeLocalInput(val) {
    const { date, time } = getISTParts(val);
    return date && time ? `${date}T${time}` : '';
}

/**
 * Converts an IST Date ('YYYY-MM-DD') and Time ('HH:mm') into a standard UTC ISO string.
 * Example: '2026-09-10', '10:00' -> '2026-09-10T04:30:00.000Z'
 *
 * @param {string} dateStr 'YYYY-MM-DD'
 * @param {string} timeStr 'HH:mm' (default '00:00')
 * @returns {string|null} UTC ISO string
 */
export function istToUTC(dateStr, timeStr = '00:00') {
    if (!dateStr) return null;
    const cleanTime = timeStr || '00:00';
    try {
        // Indian Standard Time is fixed offset UTC+05:30
        const isoString = `${dateStr}T${cleanTime.length === 5 ? cleanTime + ':00' : cleanTime}+05:30`;
        const d = new Date(isoString);
        return isNaN(d.getTime()) ? null : d.toISOString();
    } catch {
        return null;
    }
}
