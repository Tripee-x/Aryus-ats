const SHORT_FORMS = { Ai: 'AI', Ats: 'ATS', Bdm: 'BDM', Hr: 'HR', Mcq: 'MCQ', Pm: 'PM', Spoc: 'SPOC' };

// "ats_reviewed" -> "ATS Reviewed"
export function formatLabel(value) {
    if (!value) return '—';
    return String(value)
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .replace(/\b[A-Z][a-z]+\b/g, (word) => SHORT_FORMS[word] || word);
}
