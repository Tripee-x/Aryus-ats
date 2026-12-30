'use strict';
/**
 * Text from a person's file or request, made safe for the resume and contact regexes.
 *
 * Their running time grows with the square of an unbroken run (one "word", one line,
 * one stretch of blanks): 40 KB of the letter "a" held the server for 15 s. No real
 * document has such runs, so the lengths are capped here, once, before any of them.
 */
const MAX_CHARS = 200 * 1000;
const MAX_TOKEN = 200;
const MAX_LINE = 2000;
const MAX_BLANKS = 100;

const LONG_TOKEN = new RegExp(`\\S{${MAX_TOKEN}}(?=\\S)`, 'g');
const LONG_BLANKS = new RegExp(`[^\\S\\n]{${MAX_BLANKS + 1},}`, 'g');
const MANY_EMPTY_LINES = /(?:\n[^\S\n]*){7,}/g;

function wrapLine(line) {
    if (line.length <= MAX_LINE) return line;
    const parts = [];
    let rest = line;
    while (rest.length > MAX_LINE) {
        // No token is longer than MAX_TOKEN by now, so there is always a blank to break at.
        const at = rest.lastIndexOf(' ', MAX_LINE);
        const cut = at > 0 ? at : MAX_LINE;
        parts.push(rest.slice(0, cut));
        rest = rest.slice(cut).trimStart();
    }
    return [...parts, rest].join('\n');
}

function boundText(value) {
    return String(value == null ? '' : value)
        .slice(0, MAX_CHARS)
        .replace(LONG_TOKEN, '$& ')
        .replace(LONG_BLANKS, ' '.repeat(MAX_BLANKS))
        .replace(MANY_EMPTY_LINES, '\n\n\n\n\n\n')
        .split('\n').map(wrapLine).join('\n');
}

module.exports = { boundText, MAX_CHARS, MAX_TOKEN, MAX_LINE };
