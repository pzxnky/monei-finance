'use strict';
// RFC 4180 CSV parsing/writing with delimiter detection.

function detectDelimiter(text) {
  const sample = text.split(/\r?\n/).slice(0, 10).join('\n');
  let best = ',', bestScore = -1;
  for (const d of [',', ';', '\t', '|']) {
    const counts = sample.split('\n').filter(Boolean).map(l => countOutsideQuotes(l, d));
    if (!counts.length) continue;
    const min = Math.min(...counts);
    const score = min * 10 + (counts.every(c => c === counts[0]) ? 5 : 0);
    if (min > 0 && score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}
function countOutsideQuotes(line, d) {
  let n = 0, q = false;
  for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) n++; }
  return n;
}

function parseCSV(text, delimiter) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const d = delimiter || detectDelimiter(text);
  const rows = []; let row = []; let field = ''; let q = false; let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { q = true; i++; continue; }
    if (ch === d) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}

function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  // neutralise spreadsheet formula injection for text cells
  const safe = /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d[\d,.]*$/.test(s) ? "'" + s : s;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}
function toCSV(rows) { return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'; }

module.exports = { parseCSV, detectDelimiter, toCSV, csvCell };
