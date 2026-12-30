/**
 * Utility functions for separate Date, Start Time, and End Time interview scheduling in IST.
 *
 * Saves into database as UTC ISO strings.
 * Formats and displays in Indian Standard Time (IST, UTC+05:30).
 */
import { IST_TIMEZONE, getISTParts, istToUTC } from './dateUtils';

// Combines Date ('YYYY-MM-DD') and Time ('HH:mm') into a UTC ISO String via IST offset
export function combineDateAndTime(dateStr, timeStr) {
    if (!dateStr || !timeStr) return null;
    return istToUTC(dateStr, timeStr);
}

function pad(n) {
    return n < 10 ? '0' + n : String(n);
}

// Parses an ISO string or object into { date: 'YYYY-MM-DD', startTime: 'HH:mm', endTime: 'HH:mm' } in IST
export function parseMeetingSlot(slot) {
    if (!slot) return { date: '', startTime: '', endTime: '', durationMinutes: 60 };

    if (typeof slot === 'object') {
        let date = slot.interviewDate || slot.date;
        let startTime = slot.interviewStartTime || slot.startTime;
        let endTime = slot.interviewEndTime || slot.endTime;

        // If direct date/time strings are not present, extract in IST from UTC ISO strings
        if (!date || !startTime) {
            const iso = slot.startIso || slot.scheduledAt;
            if (iso) {
                const parts = getISTParts(iso);
                if (!date) date = parts.date;
                if (!startTime) startTime = parts.time;
            }
        }
        if (!endTime) {
            const endIso = slot.endIso || slot.scheduledEndTime;
            if (endIso) {
                const endParts = getISTParts(endIso);
                endTime = endParts.time;
            }
        }

        return {
            date: date || '',
            startTime: startTime || '',
            endTime: endTime || (startTime ? addMinutesToTime(startTime, 60) : ''),
            durationMinutes: slot.durationMinutes || (startTime && endTime ? calculateDurationMinutes(startTime, endTime) : 60)
        };
    }

    if (typeof slot === 'string') {
        if (slot.includes('T')) {
            const parts = getISTParts(slot);
            if (parts.date && parts.time) {
                const endTime = addMinutesToTime(parts.time, 60);
                return { date: parts.date, startTime: parts.time, endTime, durationMinutes: 60 };
            }
        }
    }

    return { date: '', startTime: '', endTime: '', durationMinutes: 60 };
}

export function addMinutesToTime(timeStr, minutesToAdd = 60) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return '';
    const totalMinutes = h * 60 + m + minutesToAdd;
    const newH = Math.floor(totalMinutes / 60) % 24;
    const newM = totalMinutes % 60;
    return pad(newH) + ':' + pad(newM);
}

export function calculateDurationMinutes(startTime, endTime) {
    if (!startTime || !endTime) return 60;
    const [h1, m1] = startTime.split(':').map(Number);
    const [h2, m2] = endTime.split(':').map(Number);
    if (isNaN(h1) || isNaN(m1) || isNaN(h2) || isNaN(m2)) return 60;
    let diff = (h2 * 60 + m2) - (h1 * 60 + m1);
    if (diff <= 0) diff += 24 * 60; // crossed midnight
    return diff;
}

export function formatTime12h(timeStr) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return timeStr;
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 || 12;
    return `${hour12}:${pad(m)} ${period}`;
}

export function formatDatePretty(dateStr) {
    if (!dateStr) return '';
    try {
        // If it's already YYYY-MM-DD, parse as IST date
        const parts = dateStr.split('-');
        if (parts.length === 3) {
            const dt = new Date(`${dateStr}T00:00:00+05:30`);
            if (!isNaN(dt.getTime())) {
                return dt.toLocaleDateString('en-IN', {
                    timeZone: IST_TIMEZONE,
                    weekday: 'short',
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric'
                });
            }
        }
        const dt = new Date(dateStr);
        if (isNaN(dt.getTime())) return dateStr;
        return dt.toLocaleDateString('en-IN', {
            timeZone: IST_TIMEZONE,
            weekday: 'short',
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });
    } catch {
        return dateStr;
    }
}

/**
 * Formats a complete interview schedule window with Date and Start-to-End time in IST.
 * Example: "Thu, 20 Aug 2026 · 10:00 AM – 11:00 AM (1h)"
 */
export function formatInterviewScheduleDisplay(slotOrRound) {
    if (!slotOrRound) return 'Not scheduled';

    let date = '';
    let startTime = '';
    let endTime = '';

    if (typeof slotOrRound === 'object') {
        date = slotOrRound.interviewDate || slotOrRound.date;
        startTime = slotOrRound.interviewStartTime || slotOrRound.startTime;
        endTime = slotOrRound.interviewEndTime || slotOrRound.endTime;

        if (!date && slotOrRound.scheduledAt) {
            const parts = getISTParts(slotOrRound.scheduledAt);
            date = parts.date;
            startTime = parts.time;
            if (slotOrRound.scheduledEndTime) {
                const endParts = getISTParts(slotOrRound.scheduledEndTime);
                endTime = endParts.time;
            }
            if (!endTime && slotOrRound.durationMinutes && startTime) {
                endTime = addMinutesToTime(startTime, slotOrRound.durationMinutes);
            }
        }
    } else if (typeof slotOrRound === 'string') {
        const parsed = parseMeetingSlot(slotOrRound);
        date = parsed.date;
        startTime = parsed.startTime;
        endTime = parsed.endTime;
    }

    if (!date) return 'Not scheduled';

    const formattedDate = formatDatePretty(date);
    if (!startTime) return formattedDate;

    if (!endTime) {
        endTime = addMinutesToTime(startTime, 60);
    }

    const start12 = formatTime12h(startTime);
    const end12 = formatTime12h(endTime);
    const duration = calculateDurationMinutes(startTime, endTime);
    const durText = duration >= 60
        ? `${Math.floor(duration / 60)}h${duration % 60 ? ` ${duration % 60}m` : ''}`
        : `${duration}m`;

    return `${formattedDate} · ${start12} – ${end12} (${durText})`;
}
