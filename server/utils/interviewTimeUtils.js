/**
 * Server-side utility functions for separate Date, Start Time, and End Time interview scheduling.
 *
 * Saves into database as UTC ISO strings.
 * Formats and displays in Indian Standard Time (IST, UTC+05:30, Asia/Kolkata).
 */

const IST_TIMEZONE = 'Asia/Kolkata';

function pad(n) {
    return n < 10 ? '0' + n : String(n);
}

function addMinutesToTime(timeStr, minutesToAdd = 60) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return '';
    const totalMinutes = h * 60 + m + minutesToAdd;
    const newH = Math.floor(totalMinutes / 60) % 24;
    const newM = totalMinutes % 60;
    return pad(newH) + ':' + pad(newM);
}

function calculateDurationMinutes(startTime, endTime) {
    if (!startTime || !endTime) return 60;
    const [h1, m1] = startTime.split(':').map(Number);
    const [h2, m2] = endTime.split(':').map(Number);
    if (isNaN(h1) || isNaN(m1) || isNaN(h2) || isNaN(m2)) return 60;
    let diff = (h2 * 60 + m2) - (h1 * 60 + m1);
    if (diff <= 0) diff += 24 * 60;
    return diff;
}

function formatTime12h(timeStr) {
    if (!timeStr) return '';
    const [h, m] = timeStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return timeStr;
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 || 12;
    return `${hour12}:${pad(m)} ${period}`;
}

function getISTParts(val) {
    if (!val) return { date: '', time: '' };
    const d = val instanceof Date ? val : new Date(val);
    if (isNaN(d.getTime())) return { date: '', time: '' };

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

function formatDatePretty(dateStr) {
    if (!dateStr) return '';
    try {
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
 * Combines Date ('YYYY-MM-DD') and Time ('HH:mm') entered in IST into a UTC ISO String.
 * Example: '2026-09-10', '10:00' -> '2026-09-10T04:30:00.000Z'
 */
function combineDateAndTime(dateStr, timeStr) {
    if (!dateStr || !timeStr) return null;
    try {
        const cleanTime = timeStr.length === 5 ? `${timeStr}:00` : timeStr;
        const isoString = `${dateStr}T${cleanTime}+05:30`;
        const dt = new Date(isoString);
        return isNaN(dt.getTime()) ? null : dt.toISOString();
    } catch {
        return null;
    }
}

/**
 * Formats an interview schedule into clean Date and Time range in IST
 * Example: "Thu, 20 Aug 2026 · 10:00 AM – 11:00 AM (1h)"
 */
function formatInterviewScheduleDisplay(slotOrRound) {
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

module.exports = {
    IST_TIMEZONE,
    getISTParts,
    combineDateAndTime,
    addMinutesToTime,
    calculateDurationMinutes,
    formatTime12h,
    formatDatePretty,
    formatInterviewScheduleDisplay
};
