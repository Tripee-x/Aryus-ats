/**
 * Placeholder substitution for prompts. Templates use the {{NAME}} convention.
 *
 * Uses a single-pass regex replace so injected {{...}} tokens in substituted
 * values are never expanded (prompt-injection defence). Candidate-controlled text like
 * resume content is never re-scanned.
 */
const render = (template, vars = {}) => {
    const missing = [];

    const out = template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, name) => {
        // Check own property only to avoid inherited (constructor, toString, etc.)
        if (Object.prototype.hasOwnProperty.call(vars, name)) {
            const value = vars[name];
            return value === null || value === undefined ? '' : String(value);
        }
        // Record the first missing name for error reporting
        if (missing.length === 0) {
            missing.push(name);
        }
        // Leave the placeholder untouched if not supplied
        return match;
    });

    if (missing.length > 0) {
        throw new Error(`Prompt placeholder not supplied: ${missing[0]}`);
    }

    return out;
};

module.exports = { render };
