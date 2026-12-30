const crypto = require('crypto');

const normalizeResumeText = (value) => String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const isSameResumeText = (left, right) => {
    const normalizedLeft = normalizeResumeText(left);
    const normalizedRight = normalizeResumeText(right);
    return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
};

const getResumeHash = (buffer) => (
    buffer ? crypto.createHash('sha256').update(buffer).digest('hex') : null
);

const isSameResume = (candidate, existing) => {
    if (!candidate || !existing) return false;
    if (candidate.resumeHash && existing.resumeHash && candidate.resumeHash === existing.resumeHash) {
        return true;
    }
    return isSameResumeText(candidate.resumeText, existing.resumeText);
};

module.exports = {
    normalizeResumeText,
    isSameResumeText,
    getResumeHash,
    isSameResume
};
