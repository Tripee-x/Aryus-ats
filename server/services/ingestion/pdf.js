/**
 * PDF text extraction.
 *
 * Returns plain text AND styled character runs. The styled runs exist so
 * integrityScanner.scanHiddenText can see colour and font size — the attack it
 * defends against (a JD pasted in 1pt white text) is invisible in plain text by
 * construction, so an extractor that only returns a string cannot detect it.
 */

// pdfjs ships as ESM; require() it lazily through a dynamic import so this module
// stays CommonJS and so the (heavy) library is only loaded when a PDF is actually
// parsed, not on every server boot.
let pdfjsPromise;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

// pdf.js needs the folder of its 14 standard fonts (Helvetica, Times, ...) to lay
// out a PDF that names one without embedding it. Left unset it logs "Ensure that
// the `standardFontDataUrl` API parameter is provided" once per such font on every
// parse, and substitutes a fallback whose glyph widths can shift text positions.
// In Node the value is a directory path with a trailing separator.
const path = require('path');
const STANDARD_FONT_DATA_URL = (() => {
  try {
    return path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;
  } catch {
    return undefined;
  }
})();

// Column detection. A naive (y-band, x) sort across the WHOLE page would repair
// a resume whose generator paints all dates before all roles (one column, two
// passes), but it would merge a two-column resume's sidebar text onto the same
// line as main-column text, because a sidebar line and a main-column line
// sharing a row height are not one row. So a vertical gap is trusted as a column
// boundary only when it is empty across most of the page's occupied rows -- a
// two-pass paint of one column has no such persistent gap; a real sidebar does.
const ROW_Y_TOLERANCE = 2; // pt; groups items into a "row" the same way lines are grouped below
const MIN_GAP_WIDTH = 20; // pt; smaller than this is normal word/column-internal spacing
const MIN_BOUNDARY_ROWS = 4; // a real column runs down most of the page, not just one row-pair
const BOUNDARY_MAJORITY = 0.8; // fraction of the gap's relevant rows that must actually leave it empty

// Buckets items into rows by y, independent of paint order, so column
// detection sees the page's true row structure rather than the order items
// happened to be drawn in.
function groupIntoRows(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y);
  const rows = [];
  for (const item of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(item.y - row[0].y) <= ROW_Y_TOLERANCE) {
      row.push(item);
    } else {
      rows.push([item]);
    }
  }
  return rows;
}

function mergeIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

// Finds a genuine, page-wide column boundary among `rows` (see groupIntoRows),
// or null when the page is single-column (including a one-column, two-pass
// paint, which never produces a gap recurring down the page).
function findColumnBoundary(rows) {
  // pdfjs synthesises a whitespace item to span the horizontal gap between two
  // text-showing operators on the same line (its own reconstruction of the
  // space between them) — exactly the gap a real column boundary would also
  // leave empty. Left in, that synthetic item bridges every candidate gap and
  // no column is ever detected; row occupancy for detection purposes counts
  // only items with actual (non-whitespace) text.
  const occupiedRows = rows
    .map((row) => row.filter((item) => item.str.trim()))
    .filter((row) => row.length > 0);
  if (occupiedRows.length < MIN_BOUNDARY_ROWS) return null;

  // Step 1: candidate gaps -- the internal break in each row that has more
  // than one text cluster, when that break is wide enough to plausibly be a
  // column gutter rather than word spacing.
  const candidates = [];
  for (const row of occupiedRows) {
    const merged = mergeIntervals(row.map((item) => [item.x, item.x + item.width]));
    for (let i = 0; i + 1 < merged.length; i++) {
      const gapStart = merged[i][1];
      const gapEnd = merged[i + 1][0];
      if (gapEnd - gapStart >= MIN_GAP_WIDTH) candidates.push([gapStart, gapEnd]);
    }
  }
  if (!candidates.length) return null;

  // Step 2: cluster overlapping candidates and keep the one seen on the most
  // rows -- the recurring gap, not a one-off gap inside a single line.
  candidates.sort((a, b) => a[0] - b[0]);
  const clusters = [];
  for (const [start, end] of candidates) {
    const last = clusters[clusters.length - 1];
    if (last && start <= last.end) {
      last.start = Math.max(last.start, start);
      last.end = Math.min(last.end, end);
      last.count += 1;
    } else {
      clusters.push({ start, end, count: 1 });
    }
  }
  const best = clusters.reduce((a, b) => (b.count > a.count ? b : a));
  if (best.count < MIN_BOUNDARY_ROWS) return null;

  // Step 3: the majority check. Among rows with content that could straddle
  // the candidate gap (something on each side of it), the gap must actually
  // stay empty on a large majority of them -- a same-row two-pass paint has
  // exactly the rows that produced the candidate and nothing else to check
  // against, so it can never clear this bar; a real column layout's other
  // rows (headers, short lines) overwhelmingly respect the same gutter.
  let relevant = 0;
  let respecting = 0;
  for (const row of occupiedRows) {
    const hasLeft = row.some((item) => item.x + item.width <= best.start + 0.5);
    const hasRight = row.some((item) => item.x >= best.end - 0.5);
    if (!hasLeft && !hasRight) continue;
    relevant += 1;
    const straddles = row.some((item) => item.x < best.end && item.x + item.width > best.start);
    if (!straddles) respecting += 1;
  }
  if (relevant === 0 || respecting / relevant < BOUNDARY_MAJORITY) return null;

  return { start: best.start, end: best.end };
}

// Assembles `items` (kept in THEIR OWN original paint-order sequence -- never
// position-sorted first) into lines using sequential y-jump/hasEOL grouping,
// and records each line's y. Sorting individual items by (y, x) before grouping
// would corrupt the empty hasEOL "line hint" items pdfjs emits per line
// (positioned at that line's own y): such a hint could land between two items
// that share a row (e.g. a role and its same-row, slightly off-baseline
// right-aligned date), splitting one real line into two. Grouping must stay in
// paint order; only the RESULT (whole, already-correct lines) is safe to
// reorder.
function buildLines(items) {
  const lines = [];
  let currentLine = [];
  let lineY = null;
  let lastY = null;
  for (const item of items) {
    if (lastY !== null && Math.abs(item.y - lastY) > 1) {
      if (currentLine.length) lines.push({ text: currentLine.join(''), y: lineY });
      currentLine = [];
    }
    if (currentLine.length === 0) lineY = item.y;
    currentLine.push(item.str);
    if (item.hasEOL) {
      lines.push({ text: currentLine.join(''), y: lineY });
      currentLine = [];
    }
    lastY = item.y;
  }
  if (currentLine.length) lines.push({ text: currentLine.join(''), y: lineY });
  return lines;
}

// Corrects a two-pass paint (e.g. every date painted, then every role) by
// stable-sorting already-assembled lines by y descending. A page painted
// top-to-bottom in a single pass -- the overwhelming majority -- is already in
// this order, so the sort is a no-op for it; only a page whose paint order
// revisited earlier y values gets reordered, and each line's own text is
// untouched.
function reorderLines(lineRecords) {
  return lineRecords
    .map((line, index) => ({ ...line, index }))
    .sort((a, b) => (b.y - a.y) || (a.index - b.index))
    .map((line) => line.text);
}

// Two helpers decide where exactly to cut the page, given that
// findColumnBoundary found a real gutter. The boundary it returns is the
// intersection of the gaps it clustered, and that clustering is order-dependent:
// a sidebar's own "dates <gap> place" rows open a small internal gap that absorbs
// every short sidebar line's gap too, and so out-votes the true gutter. The cut
// then lands inside the sidebar and files a long sidebar line under the right
// column's job title. So findColumnSplit tries every candidate gap's right edge
// as the cut, and the one fewest occupied rows cross wins -- the true gutter is
// the x almost nothing crosses. Only cuts supported by as many rows as
// findColumnBoundary itself demands are considered, so a one-off gap cannot
// become the cut either.
//
// columnRegionTop: where the two-column region starts for a cut at `split`, the
// lower of the two columns' first rows, over the rows that do not cross the cut.
function columnRegionTop(visibleRows, split) {
  const columnItems = visibleRows
    .filter((row) => !row.some((item) => item.x < split && item.x + item.width > split))
    .flat();
  const topOf = (inColumn) => Math.max(...columnItems.filter(inColumn).map((item) => item.y));
  return Math.min(topOf((item) => item.x < split), topOf((item) => item.x >= split));
}

function findColumnSplit(rows, boundary) {
  const occupiedRows = rows
    .map((row) => row.filter((item) => item.str.trim()))
    .filter((row) => row.length > 0);
  const gaps = [];
  for (const row of occupiedRows) {
    const merged = mergeIntervals(row.map((item) => [item.x, item.x + item.width]));
    for (let i = 0; i + 1 < merged.length; i++) {
      if (merged[i + 1][0] - merged[i][1] >= MIN_GAP_WIDTH) gaps.push([merged[i][1], merged[i + 1][0]]);
    }
  }
  // Rows above the two-column region are a header, which linesFromColumns
  // emits on its own; they say nothing about whether the cut is the gutter.
  // Only rows at or below the region's top count. Exempting just the LEADING
  // rows that cross is not enough: a narrow centred name crosses nothing, so
  // the contact row under it would become a "body" crossing, and a cut inside
  // the sidebar would beat the true gutter. The region's top is the highest any
  // supported cut gives: a cut inside the sidebar starts its "left column" low,
  // and would otherwise exempt most of the sidebar from the count. (A gap
  // inside the header, between the name's words, has no support and is not a
  // cut.)
  const supportAt = (x) => gaps.filter(([start, end]) => start <= x && end >= x).length;
  const candidates = [
    (boundary.start + boundary.end) / 2,
    ...gaps.map(([, gapEnd]) => gapEnd - 0.5).filter((x) => supportAt(x) >= MIN_BOUNDARY_ROWS),
  ];
  const regionTop = Math.max(...candidates.map((x) => columnRegionTop(occupiedRows, x)).filter(Number.isFinite));
  const bodyRows = Number.isFinite(regionTop)
    ? occupiedRows.filter((row) => row[0].y <= regionTop + ROW_Y_TOLERANCE)
    : occupiedRows;
  const crossings = (x) => bodyRows.filter((row) => row.some((item) => item.x < x && item.x + item.width > x)).length;

  let best = { x: (boundary.start + boundary.end) / 2, support: 0 };
  best.crossed = crossings(best.x);
  for (const [, gapEnd] of gaps) {
    const x = gapEnd - 0.5;
    const support = supportAt(x);
    if (support < MIN_BOUNDARY_ROWS) continue;
    const crossed = crossings(x);
    if (crossed < best.crossed || (crossed === best.crossed && support > best.support)) {
      best = { x, support, crossed };
    }
  }
  return best.x;
}

// Splits a page's items into a header band and left/right columns at `split`,
// PRESERVING each part's own original paint order, and reassembles each part
// independently -- so a sidebar sentence is never interleaved with a
// main-column sentence that happens to share a row, the way a page-wide
// reorder would (see findColumnBoundary's own comment).
//
// The header band is everything above where the two-column region starts (the
// lower of the two columns' first rows), down to the last row that spans the
// gutter -- a centred name and contact line, or a left-aligned name and title
// over a contact line that runs across the page. It is emitted FIRST. Read as
// part of the right column, a centred header would land after the whole
// sidebar, and the "top of the resume" readers (name, contact) would never see
// the candidate's name and email. With no spanning row above the columns there
// is no header band: a main column's own PROFILE heading that merely starts
// higher than the sidebar is column text, and hoisting it above the sidebar's
// name line would lose the name.
//
// Every other item goes to the column its LEFT edge starts in. A long sidebar
// line whose right end reaches past the cut is still a sidebar line.
//
// A header whose rows all sit on one side of the cut (a narrow centred name
// over a stacked phone and email) never crosses it. So a row above the region
// is hoisted too when it is centred on the page and does not start at the right
// column's left edge, which is where a main column's own PROFILE heading starts.
const CENTRED_TOLERANCE = 0.04; // fraction of the page width

function linesFromColumns(items, rows, split, pageWidth) {
  const crossesSplit = (item) => item.str.trim() && item.x < split && item.x + item.width > split;
  const visibleRows = rows
    .map((row) => row.filter((item) => item.str.trim()))
    .filter((row) => row.length > 0);
  const regionTop = columnRegionTop(visibleRows, split);
  const inRegion = visibleRows.filter((row) => !(row[0].y > regionTop + ROW_Y_TOLERANCE));
  const rightEdge = Math.min(...inRegion.flat().filter((item) => item.x >= split).map((item) => item.x));
  const centred = (row) => {
    if (!(pageWidth > 0)) return false;
    const start = Math.min(...row.map((item) => item.x));
    const end = Math.max(...row.map((item) => item.x + item.width));
    return Math.abs((start + end) / 2 - pageWidth / 2) <= pageWidth * CENTRED_TOLERANCE
      && Math.abs(start - rightEdge) > ROW_Y_TOLERANCE;
  };

  let headerFloor = Infinity;
  for (const row of visibleRows) {
    if (!Number.isFinite(regionTop) || row[0].y <= regionTop + ROW_Y_TOLERANCE) break;
    if (row.some(crossesSplit) || centred(row)) headerFloor = Math.min(...row.map((item) => item.y));
  }

  const header = [];
  const left = [];
  const right = [];
  for (const item of items) {
    if (item.y >= headerFloor) header.push(item);
    else (item.x < split ? left : right).push(item);
  }
  return [
    ...reorderLines(buildLines(header)),
    ...reorderLines(buildLines(left)),
    ...reorderLines(buildLines(right)),
  ];
}

const clamp255 = (n) => Math.max(0, Math.min(255, Math.round(n)));
const toHex = (r, g, b) => `#${[r, g, b].map((c) => clamp255(c).toString(16).padStart(2, '0')).join('')}`;

// pdfjs's operator-list colour args are already canvas-ready (0-255), verified
// empirically against pdfkit-generated PDFs: setFillRGBColor([0,0,0]) for black,
// [255,255,255] for white. setFillGray is defensively treated as EITHER a 0-1
// fraction (the PDF spec's own scale for the `g` operator) or an already-0-255
// value, since that specific operator was not directly observable in testing —
// a value already above 1 cannot be a fraction, so the branch is unambiguous.
function hexFromFillOp(pdfjs, fn, args) {
  const OPS = pdfjs.OPS;
  // pdfjs-dist >= 5.4 collapses every colour operator's args to a single
  // canvas-ready "#rrggbb" string; older builds passed the raw numeric
  // components. Accept both so a pdfjs upgrade cannot turn every run's colour
  // into "#NaNNaNNaN" again.
  if (typeof args?.[0] === 'string' && /^#[0-9a-f]{6}$/i.test(args[0])) return args[0].toLowerCase();
  if (fn === OPS.setFillRGBColor) return toHex(args[0], args[1], args[2]);
  if (fn === OPS.setFillGray) {
    const v = Number(args[0]);
    const g = v <= 1 ? v * 255 : v;
    return toHex(g, g, g);
  }
  if (fn === OPS.setFillCMYKColor) {
    const [c, m, y, k] = args.map(Number);
    return toHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
  }
  // setFillColorN (pattern/separation/indexed colour spaces) has no reliable
  // canvas-ready interpretation here — reported as indeterminate rather than
  // guessed, so a run under one is never wrongly cleared OR wrongly flagged.
  return null;
}

// The text a showText/showSpacedText operator actually draws. Its argument is a
// glyph array; showSpacedText interleaves kerning NUMBERS between the glyphs,
// which carry no text and must not be concatenated.
function shownText(args) {
  const arg = args && args[0];
  if (typeof arg === 'string') return arg;
  if (!Array.isArray(arg)) return '';
  let out = '';
  for (const glyph of arg) {
    if (typeof glyph === 'number') continue;
    if (typeof glyph === 'string') { out += glyph; continue; }
    if (glyph && typeof glyph.unicode === 'string') out += glyph.unicode;
  }
  return out;
}

// ── The paint walk ───────────────────────────────────────────────────────────────────────────────────────────────
//
// One pass over a page's operator list that records three things, in paint order:
//   - every text-showing operator and the fill colour it draws in (the graphics-state stack is honoured: a colour set
//     inside q ... Q does not leak out of it);
//   - every filled shape (a banner, a sidebar, a rectangle laid over text) with its page-space box and fill;
//   - every image, as a box whose colour is unknown.
// A run's colour is only half of "can a reader see it": white text is invisible on white and perfectly readable on a
// dark banner, and a rectangle painted AFTER the text hides it whatever its colour. extractPdf matches each text item
// to its operators (alignRuns) and then asks what was painted under and over it.

const IDENTITY = [1, 0, 0, 1, 0, 0];
// m1 first, then m2 (PDF row-vector convention): the transform a `cm` operator concatenates onto the CTM.
const concat = (m1, m2) => [
  m1[0] * m2[0] + m1[1] * m2[2], m1[0] * m2[1] + m1[1] * m2[3],
  m1[2] * m2[0] + m1[3] * m2[2], m1[2] * m2[1] + m1[3] * m2[3],
  m1[4] * m2[0] + m1[5] * m2[2] + m2[4], m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
];
const applyMatrix = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const axisAligned = (m) => Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6;

// pdf.js >= 5 hands a path over as one flat number array: an op code followed by its coordinates.
const DRAW_MOVE = 0;
const DRAW_LINE = 1;
const DRAW_CURVE = 2;
const DRAW_QUAD = 3;
const DRAW_CLOSE = 4;

/** The sub-paths of a constructPath operator's data, as { points, curved } in the CTM's own space. */
function subpathsOf(data) {
  const out = [];
  if (!data || typeof data.length !== 'number') return out;
  let current = null;
  for (let i = 0; i < data.length;) {
    const op = data[i];
    if (op === DRAW_MOVE) {
      current = { points: [[data[i + 1], data[i + 2]]], curved: false };
      out.push(current);
      i += 3;
    } else if (op === DRAW_LINE) {
      if (current) current.points.push([data[i + 1], data[i + 2]]);
      i += 3;
    } else if (op === DRAW_CURVE) {
      if (current) { current.curved = true; current.points.push([data[i + 5], data[i + 6]]); }
      i += 7;
    } else if (op === DRAW_QUAD) {
      if (current) { current.curved = true; current.points.push([data[i + 3], data[i + 4]]); }
      i += 5;
    } else if (op === DRAW_CLOSE) {
      i += 1;
    } else {
      return []; // a path format this reader does not know: no shapes, never a guessed one
    }
  }
  return out;
}

/** A filled sub-path as a page-space box. `exact` only for a true axis-aligned rectangle. */
function boxOf(subpath, ctm, singleSubpath) {
  const pts = subpath.points.map(([x, y]) => applyMatrix(ctm, x, y));
  if (pts.length < 3) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  let corners = pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (pts.length === 5 && Math.abs(first[0] - last[0]) < 1e-3 && Math.abs(first[1] - last[1]) < 1e-3) corners = pts.slice(0, 4);
  const onEdge = (v, a, b) => Math.abs(v - a) < 1e-3 || Math.abs(v - b) < 1e-3;
  const isRect = !subpath.curved && singleSubpath && axisAligned(ctm) && corners.length === 4
    && corners.every((p) => onEdge(p[0], box.x0, box.x1) && onEdge(p[1], box.y0, box.y1))
    && new Set(corners.map((p) => `${Math.round(p[0] * 100)}:${Math.round(p[1] * 100)}`)).size === 4;
  return { ...box, exact: isRect };
}

// Alpha below this is a see-through fill, whose colour on the page is not its own.
const OPAQUE = 0.95;

/**
 * Walk one page's operator list. Returns { shows, rects }:
 *   shows[i] = { text, color }   one per text-showing operator, in paint order; `color` is a "#rrggbb" or null
 *                                (unknown: a pattern fill, stroked or invisible text)
 *   rects[j] = { x0, y0, x1, y1, fill, opaque, exact, seq }   `seq` is how many shows came before it, so it was
 *                                painted before show k exactly when seq <= k
 */
async function paintWalk(page, pdfjs) {
  const opList = await page.getOperatorList();
  const OPS = pdfjs.OPS;
  const showOps = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const fillOps = new Set([OPS.setFillRGBColor, OPS.setFillGray, OPS.setFillCMYKColor, OPS.setFillColorN]);
  const paintsFill = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const imageOps = new Set([
    OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectRepeat,
  ].filter((op) => op !== undefined));

  // PDF's own defaults before any operator sets one: black, opaque, filled text.
  let state = { fill: '#000000', alpha: 1, blended: false, mode: 0, ctm: IDENTITY };
  const stack = [];
  const shows = [];
  const rects = [];
  const wholePage = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.save) { stack.push({ ...state }); continue; }
    if (fn === OPS.restore) { if (stack.length) state = stack.pop(); continue; }
    // A form XObject runs in its own graphics state: its /Matrix applies to its content and whatever it sets (a fill
    // colour for a logo, a transform) is undone at its end. Without this a rectangle inside a form lands in the wrong
    // place and its colour leaks into the text drawn after it. The group wrapper pdf.js puts around a transparency
    // group applies the same matrix to its own offscreen canvas, so only the form operator moves the CTM here.
    if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ...state });
      const m = args && args[0] ? Array.from(args[0], Number) : null;
      if (m && m.length >= 6 && m.slice(0, 6).every(Number.isFinite)) state = { ...state, ctm: concat(m.slice(0, 6), state.ctm) };
      continue;
    }
    if (fn === OPS.beginGroup) {
      stack.push({ ...state });
      const g = Array.isArray(args) ? args[0] : null;
      if (g && g.smask) state = { ...state, blended: true };
      continue;
    }
    if (fn === OPS.paintFormXObjectEnd || fn === OPS.endGroup) { if (stack.length) state = stack.pop(); continue; }
    if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) { state = { ...state, ctm: concat(args.slice(0, 6).map(Number), state.ctm) }; continue; }
    if (fillOps.has(fn)) {
      // A colour this reader cannot turn into RGB (a pattern) is unknown, never the previous one.
      state = { ...state, fill: hexFromFillOp(pdfjs, fn, args) };
      continue;
    }
    if (fn === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      for (const entry of args[0]) {
        if (!Array.isArray(entry)) continue;
        if (entry[0] === 'ca') state = { ...state, alpha: Number(entry[1]) };
        else if (entry[0] === 'BM') state = { ...state, blended: entry[1] !== 'Normal' && !(Array.isArray(entry[1]) && entry[1][0] === 'Normal') };
        else if (entry[0] === 'SMask') state = { ...state, blended: state.blended || Boolean(entry[1]) };
      }
      continue;
    }
    if (OPS.setFillTransparent !== undefined && fn === OPS.setFillTransparent) { state = { ...state, alpha: 0 }; continue; }
    if (fn === OPS.setTextRenderingMode && Array.isArray(args)) { state = { ...state, mode: Number(args[0]) }; continue; }
    if (showOps.has(fn)) {
      const text = shownText(Array.isArray(args) && Array.isArray(args[0]) ? args : [args[args.length - 1]]);
      // Mode 0 (fill) and 4 (fill, then clip) draw in the fill colour. Stroked, invisible (an OCR layer) and clip-only
      // text does not, so its colour is unknown rather than the fill colour it never shows.
      const drawsFill = state.mode === 0 || state.mode === 4;
      shows.push({ text, color: drawsFill ? state.fill : null });
      continue;
    }
    if (fn === OPS.constructPath && Array.isArray(args) && typeof args[0] === 'number') {
      // pdf.js >= 5: [paintOp, [flatPathData], minMax]. The paint op rides on the path operator.
      if (!paintsFill.has(args[0])) continue;
      const paths = subpathsOf(Array.isArray(args[1]) ? args[1][0] : null);
      for (const subpath of paths) {
        const box = boxOf(subpath, state.ctm, paths.length === 1);
        if (!box) continue;
        const fill = state.fill;
        rects.push({ ...box, fill, opaque: Boolean(fill) && state.alpha >= OPAQUE && !state.blended, seq: shows.length });
      }
      continue;
    }
    if (imageOps.has(fn)) {
      const [x0, y0] = applyMatrix(state.ctm, 0, 0);
      const [x1, y1] = applyMatrix(state.ctm, 1, 1);
      rects.push({
        x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1),
        fill: null, opaque: false, exact: false, seq: shows.length,
      });
      continue;
    }
    // A shading (gradient) fills whatever the clip allows, which this walk does not track: whatever is drawn after
    // it has an unknown backdrop.
    if (fn === OPS.shadingFill) rects.push({ ...wholePage, fill: null, opaque: false, exact: false, seq: shows.length });
  }
  return { shows, rects };
}

const IS_SPACE = /\s/u;

/**
 * Match each text item of getTextContent() to the operators that drew it, by CONTENT rather than by count. pdf.js
 * coalesces operators that share a line into one item (and splits others), so "the n-th item is the n-th operator" only
 * holds when the counts happen to agree: 47 of the 48 pdfkit-built test PDFs in one synthetic set never correlated that
 * way, and `color: null` is exactly the answer that lets a white-on-white block through. Both sides spell the same
 * characters in the same (stream) order, so walking the two non-space character streams together recovers which
 * operator each character came from. A mismatch the walk cannot resolve (an operator that drew nothing, a glyph pdf.js
 * re-spelled) is skipped within a short window; too many of them and the page is declared uncorrelatable, never
 * guessed.
 *
 * Returns { usable, itemShows } where itemShows[i] is, per code point of items[i].str, the index of the operator that
 * drew it (null for whitespace or an unmatched character).
 */
function alignRuns(items, shows) {
  const stream = [];
  shows.forEach((show, index) => {
    for (const ch of String(show.text).normalize('NFKC')) if (!IS_SPACE.test(ch)) stream.push({ ch, index });
  });
  const LOOKAHEAD = 8;
  let p = 0;
  let misses = 0;
  let visibleChars = 0;
  const itemShows = [];
  for (const item of items) {
    const owners = [];
    for (const cp of String(item.str)) {
      const piece = cp.normalize('NFKC');
      let owner = null;
      let counted = false;
      for (const ch of piece) {
        if (IS_SPACE.test(ch)) continue;
        if (!counted) { visibleChars += 1; counted = true; }
        let q = p;
        while (q < stream.length && q < p + LOOKAHEAD && stream[q].ch !== ch) q += 1;
        if (q < stream.length && stream[q].ch === ch && q < p + LOOKAHEAD) {
          misses += q - p;
          if (owner === null) owner = stream[q].index;
          p = q + 1;
        } else {
          misses += 1;
        }
      }
      owners.push(owner);
    }
    itemShows.push(owners);
  }
  misses += stream.length - p; // operators whose characters no item carries
  const tolerance = Math.max(2, Math.floor(visibleChars * 0.03));
  const usable = visibleChars > 0 ? misses <= tolerance : stream.length === 0;
  return { usable, itemShows };
}

/**
 * The styled run(s) for one text item. Normally one; an item that coalesced operators of different colours (white
 * text set straight after black on the same line) is split at the change, so a run never carries two colours.
 * `owners` is alignRuns's per-code-point operator index (null when the page could not be correlated).
 */
function runsOfItem(item, { fontSize, x, y, page, owners, walk }) {
  const text = item.str;
  const rotated = Math.abs(item.transform?.[1] ?? 0) > 1e-3 || Math.abs(item.transform?.[2] ?? 0) > 1e-3;
  if (!owners) return [{ text, fontSize, page, color: null }];

  const codePoints = [...text];
  const colors = owners.map((owner) => (owner === null ? undefined : walk.shows[owner].color));
  // Whitespace and unmatched characters take the colour of their neighbour: they are not a change of colour.
  let carry;
  for (let i = 0; i < colors.length; i++) { if (colors[i] !== undefined) carry = colors[i]; else colors[i] = carry; }
  carry = undefined;
  for (let i = colors.length - 1; i >= 0; i--) { if (colors[i] !== undefined) carry = colors[i]; else colors[i] = carry; }

  const segments = [];
  codePoints.forEach((cp, i) => {
    const color = colors[i] === undefined ? null : colors[i];
    const last = segments[segments.length - 1];
    if (last && last.color === color) { last.end = i + 1; } else segments.push({ color, start: i, end: i + 1 });
    if (owners[i] !== null) {
      const seg = segments[segments.length - 1];
      seg.first = seg.first === undefined ? owners[i] : Math.min(seg.first, owners[i]);
      seg.last = seg.last === undefined ? owners[i] : Math.max(seg.last, owners[i]);
    }
  });

  const width = item.width ?? 0;
  return segments.map((seg) => {
    const run = {
      text: segments.length === 1 ? text : codePoints.slice(seg.start, seg.end).join(''),
      fontSize,
      page,
      color: seg.color,
    };
    if (!run.text.trim()) return run;
    const box = {
      x: x + (width * seg.start) / codePoints.length,
      y,
      width: (width * (seg.end - seg.start)) / codePoints.length,
      height: fontSize,
    };
    return Object.assign(run, backdropOf(box, seg, walk.rects, rotated));
  });
}

/**
 * What was painted under and over a run: { backdrop } (the fill beneath it, when it is a known opaque colour),
 * { backdropUnknown } (something is beneath it whose colour cannot be known: an image, a gradient, a see-through
 * fill, or rotated text this walk does not place), and { covered } (an opaque rectangle painted AFTER the text sits
 * over all of it, so no reader sees it whatever its own colour). Absent keys mean "the plain page".
 */
function backdropOf(box, seg, rects, rotated) {
  if (rotated || seg.first === undefined) return rotated ? { backdropUnknown: true } : {};
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * 0.3;
  const out = {};

  // The topmost thing painted before the text that contains its middle.
  let under = null;
  for (const rect of rects) {
    if (rect.seq > seg.first) break;
    if (cx >= rect.x0 && cx <= rect.x1 && cy >= rect.y0 && cy <= rect.y1) under = rect;
  }
  if (under) {
    if (under.opaque && under.fill) out.backdrop = under.fill;
    else out.backdropUnknown = true;
  }

  // A rectangle painted after the last glyph that spans the whole run, from its baseline to above its x-height.
  if (box.width > 0 && box.height > 0) {
    for (const rect of rects) {
      if (rect.seq <= seg.last) continue;
      if (!rect.exact || !rect.opaque) continue;
      const spansX = rect.x0 <= box.x + box.width * 0.05 && rect.x1 >= box.x + box.width * 0.95;
      const spansY = rect.y0 <= box.y + box.height * 0.1 && rect.y1 >= box.y + box.height * 0.6;
      if (spansX && spansY) { out.covered = true; out.coveredBy = rect.fill; break; }
    }
  }
  return out;
}

// pdfjs reports fill colour per graphics-state operator, not per text item, so
// colour has to be tracked while walking the operator list. Text items carry
// their own transform, from which font size is derived.
async function extractPdf(buffer, { maxPages = 30 } = {}) {
  const pdfjs = await loadPdfjs();

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    // A resume is a document, not an application: disable anything that could
    // execute or fetch. `isEvalSupported: false` blocks pdfjs's JIT font path.
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  }).promise;

  const pageTexts = [];
  const styledRuns = [];
  let colorIndeterminate = false;
  const pageCount = Math.min(doc.numPages, maxPages);

  for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();

    // Colour and backdrop come from the page's paint walk, matched to the text items by content (alignRuns). A page
    // whose operators cannot be matched to its items reports colour unknown for every run on it, never a guessed
    // one: colorIndeterminate says so and the colour half of the hidden-text scan has nothing to compare.
    let walk = null;
    let aligned = null;
    try {
      walk = await paintWalk(page, pdfjs);
      aligned = alignRuns(content.items, walk.shows);
    } catch {
      walk = null;
    }
    const colorsUsable = Boolean(aligned && aligned.usable);
    if (!colorsUsable) colorIndeterminate = true;

    // This walk stays on content.items in ITS OWN original stream order and
    // must not be reordered: alignRuns matches items to operators in that same
    // order (see its own comment).
    const positionedItems = [];
    for (let itemIndex = 0; itemIndex < content.items.length; itemIndex++) {
      const item = content.items[itemIndex];
      if (typeof item.str !== 'string') continue;

      // transform = [a, b, c, d, e, f]; d is the vertical scale, which for
      // unrotated text is the rendered font size in points. e/f are x/y.
      const fontSize = Math.abs(item.transform?.[3] ?? 0);
      const x = item.transform?.[4] ?? 0;
      const y = item.transform?.[5] ?? 0;
      positionedItems.push({ str: item.str, x, y, width: item.width ?? 0, hasEOL: !!item.hasEOL });

      if (item.str.trim()) {
        const owners = colorsUsable ? aligned.itemShows[itemIndex] : null;
        for (const run of runsOfItem(item, { fontSize, x, y, page: pageNo, owners, walk })) styledRuns.push(run);
      }
    }

    // Text OUTPUT, unlike colour, corrects a two-pass paint order -- but only
    // within a detected column, never across one. See findColumnBoundary's own
    // comment for why a page-wide reorder breaks two-column resumes, and
    // buildLines's for why lines (not raw items) are what gets reordered.
    const rows = groupIntoRows(positionedItems);
    const boundary = findColumnBoundary(rows);
    const lines = boundary
      ? linesFromColumns(positionedItems, rows, findColumnSplit(rows, boundary), page.getViewport({ scale: 1 }).width)
      : reorderLines(buildLines(positionedItems));

    pageTexts.push(lines.join('\n'));
    page.cleanup();
  }

  await doc.destroy();

  return {
    text: pageTexts.join('\n\n'),
    pages: pageTexts,
    styledRuns,
    // True when at least one page's fill colours could not be correlated to its
    // text items. The hidden-text check cannot run on such a page, and a caller
    // that refuses files must be able to tell "nothing hidden was found" from
    // "we could not look".
    colorIndeterminate,
    pageCount: doc.numPages,
    truncatedPages: doc.numPages > pageCount ? doc.numPages - pageCount : 0,
  };
}

module.exports = { extractPdf, alignRuns };
