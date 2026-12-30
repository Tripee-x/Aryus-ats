/**
 * DOCX text extraction.
 *
 * DOCX is the most common recruiter format. mammoth converts the document body
 * to HTML, which preserves the inline colour/size styling that
 * integrityScanner.scanHiddenText needs; raw text extraction would discard it.
 */

const mammoth = require('mammoth');
const { assertZipFits } = require('../../utils/zipGuard');

const STYLE_COLOR = /color\s*:\s*([^;"']+)/i;
const STYLE_SIZE = /font-size\s*:\s*([\d.]+)\s*(pt|px)/i;

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

// Walk the generated HTML pulling out each styled span so hidden-text detection
// has colour and size to work with. Deliberately a small regex scan rather than a
// full HTML parse: the input is mammoth's own narrow, predictable output, not
// arbitrary web HTML.
function extractStyledRuns(html) {
  const runs = [];
  const tagPattern = /<(span|p|strong|em)([^>]*)>([\s\S]*?)<\/\1>/gi;

  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const attrs = match[2] || '';
    const inner = decodeEntities(match[3].replace(/<[^>]+>/g, ''));
    if (!inner.trim()) continue;

    const colorMatch = attrs.match(STYLE_COLOR);
    const sizeMatch = attrs.match(STYLE_SIZE);

    const run = { text: inner };
    if (colorMatch) run.color = colorMatch[1].trim();
    if (sizeMatch) {
      const value = Number(sizeMatch[1]);
      // Normalise px to pt so the <4pt hidden-text threshold means one thing.
      run.fontSize = sizeMatch[2].toLowerCase() === 'px' ? value * 0.75 : value;
    }
    if (run.color || run.fontSize !== undefined) runs.push(run);
  }

  return runs;
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim();
}

async function extractDocx(buffer) {
  assertZipFits(buffer);
  const { value: html, messages } = await mammoth.convertToHtml({ buffer });

  return {
    text: htmlToText(html),
    styledRuns: extractStyledRuns(html),
    warnings: (messages || []).map((m) => m.message),
  };
}

module.exports = { extractDocx, htmlToText, extractStyledRuns };
