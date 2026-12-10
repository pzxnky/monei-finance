'use strict';
// Read and edit Word (.docx) files in place.
// Only word/document.xml is changed, and only the paragraphs / table cells / rows that are edited.
// Styles, fonts, numbering, headers, images and every other part of the package are kept byte for byte.
const JSZip = require('jszip');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

function kids(el, local) {
  const out = [];
  for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 1 && n.namespaceURI === W && (!local || n.localName === local)) out.push(n);
  return out;
}
function kid(el, local) { return kids(el, local)[0] || null; }
function wattr(el, name) { return el ? (el.getAttributeNS(W, name) || el.getAttribute('w:' + name) || null) : null; }

/** Text of a paragraph (runs, tabs, breaks; also inside hyperlinks, smart tags, inserted text). */
function paragraphText(p) {
  let s = '';
  const walk = (el) => {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 1) continue;
      if (n.namespaceURI === W) {
        if (n.localName === 't') s += n.textContent;
        else if (n.localName === 'tab') s += '\t';
        else if (n.localName === 'br' || n.localName === 'cr') s += '\n';
        else if (n.localName === 'noBreakHyphen') s += '-';
        else if (n.localName === 'delText' || n.localName === 'pPr' || n.localName === 'rPr' || n.localName === 'instrText') continue;
        else walk(n);
      } else walk(n);
    }
  };
  walk(p);
  return s;
}

class Docx {
  constructor(zip, xmlText) {
    this.zip = zip;
    this.originalXml = xmlText;
    this.doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    this.body = this.doc.getElementsByTagNameNS(W, 'body')[0];
    if (!this.body) throw new Error('This file has no document body');
    this.changed = false;
  }

  static async load(buffer) {
    let zip;
    try { zip = await JSZip.loadAsync(buffer); } catch { throw new Error('This is not a valid .docx file'); }
    const f = zip.file('word/document.xml');
    if (!f) throw new Error('This is not a Word document (word/document.xml is missing)');
    return new Docx(zip, await f.async('string'));
  }

  /** Paragraphs and tables in reading order (content controls are looked into). */
  elements() {
    const out = [];
    const visit = (el) => {
      for (const n of kids(el)) {
        if (n.localName === 'p' || n.localName === 'tbl') out.push(n);
        else if (n.localName === 'sdt') { const c = kid(n, 'sdtContent'); if (c) visit(c); }
        else if (n.localName === 'customXml') visit(n);
      }
    };
    visit(this.body);
    return out;
  }
  tables() { return this.elements().filter(e => e.localName === 'tbl'); }
  paragraphs() { return this.elements().filter(e => e.localName === 'p'); }

  rowsOf(tbl) { return kids(tbl, 'tr'); }
  cellsOf(tr) { return kids(tr, 'tc'); }
  cellText(tc) { return kids(tc, 'p').map(paragraphText).join('\n'); }
  tableMatrix(tbl) { return this.rowsOf(tbl).map(tr => this.cellsOf(tr).map(tc => this.cellText(tc))); }

  styleOf(p) { const pPr = kid(p, 'pPr'); return pPr ? wattr(kid(pPr, 'pStyle'), 'val') : null; }
  headingLevel(p) {
    const st = this.styleOf(p) || '';
    const m = /^(?:heading|berschrift|titre)\s*([1-6])$/i.exec(st.replace(/\s+/g, '')) || /^Heading([1-6])$/i.exec(st);
    if (m) return Number(m[1]);
    if (/^title$/i.test(st)) return 1;
    const pPr = kid(p, 'pPr'); const lvl = pPr && kid(pPr, 'outlineLvl');
    return lvl ? Number(wattr(lvl, 'val')) + 1 : null;
  }
  isList(p) { const pPr = kid(p, 'pPr'); return !!(pPr && kid(pPr, 'numPr')) || /list/i.test(this.styleOf(p) || ''); }

  /** Editor model: [{type:'p', id, text, style, heading, list} | {type:'table', id, table, rows, style}] */
  blocks() {
    let t = 0;
    return this.elements().map((el, id) => {
      if (el.localName === 'p') return { type: 'p', id, text: paragraphText(el), style: this.styleOf(el), heading: this.headingLevel(el), list: this.isList(el) };
      const tblPr = kid(el, 'tblPr');
      return { type: 'table', id, table: t++, rows: this.tableMatrix(el), style: tblPr ? wattr(kid(tblPr, 'tblStyle'), 'val') : null };
    });
  }
  text() {
    return this.blocks().map(b => (b.type === 'p' ? b.text : b.rows.map(r => r.join('\t')).join('\n'))).join('\n');
  }

  // ---------- edits ----------

  /** Replace a paragraph's text, keeping its paragraph properties and the first run's formatting. */
  setParagraphText(p, text) {
    if (paragraphText(p) === text) return;
    const runs = kids(p, 'r');
    const withText = runs.find(r => kid(r, 't')) || runs[0];
    let rPr = withText ? kid(withText, 'rPr') : null;
    if (!rPr) { const pPr = kid(p, 'pPr'); const markRPr = pPr && kid(pPr, 'rPr'); if (markRPr) rPr = markRPr; }
    // remove all content after pPr (runs, hyperlinks, fields, bookmarks stay only if they are not text)
    for (const n of [...kids(p)]) if (n.localName !== 'pPr' && n.localName !== 'bookmarkStart' && n.localName !== 'bookmarkEnd') p.removeChild(n);
    const r = this.doc.createElementNS(W, 'w:r');
    if (rPr) {
      const copy = rPr.cloneNode(true);
      // a paragraph-mark rPr can carry change tracking marks that are invalid inside a run
      for (const n of [...kids(copy)]) if (['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].includes(n.localName)) copy.removeChild(n);
      r.appendChild(copy);
    }
    String(text).split('\n').forEach((line, i) => {
      if (i > 0) r.appendChild(this.doc.createElementNS(W, 'w:br'));
      line.split('\t').forEach((part, j) => {
        if (j > 0) r.appendChild(this.doc.createElementNS(W, 'w:tab'));
        if (part === '') return;
        const t = this.doc.createElementNS(W, 'w:t');
        t.setAttributeNS(XML_NS, 'xml:space', 'preserve');
        t.appendChild(this.doc.createTextNode(part));
        r.appendChild(t);
      });
    });
    p.appendChild(r);
    this.changed = true;
  }

  setCellText(tc, text) {
    if (this.cellText(tc) === text) return;
    const ps = kids(tc, 'p');
    let first = ps[0];
    if (!first) { first = this.doc.createElementNS(W, 'w:p'); tc.appendChild(first); }
    for (const p of ps.slice(1)) tc.removeChild(p);
    this.setParagraphText(first, text);
  }

  setBold(tr, on = true) {
    for (const r of tr.getElementsByTagNameNS(W, 'r')) {
      let rPr = kid(r, 'rPr');
      if (!rPr) { rPr = this.doc.createElementNS(W, 'w:rPr'); r.insertBefore(rPr, r.firstChild); }
      const b = kid(rPr, 'b');
      if (on && !b) rPr.insertBefore(this.doc.createElementNS(W, 'w:b'), rPr.firstChild);
      if (!on && b) rPr.removeChild(b);
    }
  }

  /** Set the texts of one row (cells beyond the row's cell count are ignored). */
  setRowTexts(tr, values) {
    const cells = this.cellsOf(tr);
    cells.forEach((tc, i) => this.setCellText(tc, values[i] == null ? '' : String(values[i])));
  }

  /**
   * Rebuild the rows of a table from a plan: [{from: rowIndex|null, template: rowIndex, values: [...], bold}]
   * `from` keeps an existing row element (moved, texts updated); otherwise `template` is cloned.
   */
  rebuildTable(tbl, plan) {
    const rows = this.rowsOf(tbl);
    const used = new Set();
    const built = plan.map(item => {
      let tr;
      if (item.from != null && rows[item.from] && !used.has(item.from)) { tr = rows[item.from]; used.add(item.from); }
      else {
        const tpl = rows[item.template ?? item.from ?? rows.length - 1];
        tr = tpl.cloneNode(true);
        // a cloned row must not carry revision ids / paragraph ids that would clash
        for (const el of [tr, ...Array.from(tr.getElementsByTagNameNS(W, 'p'))]) for (const a of ['w14:paraId', 'w14:textId']) if (el.removeAttribute) el.removeAttribute(a);
      }
      if (item.values) this.setRowTexts(tr, item.values);
      if (item.bold != null) this.setBold(tr, item.bold);
      return tr;
    });
    for (const tr of rows) tbl.removeChild(tr);
    for (const tr of built) tbl.appendChild(tr);
    this.changed = true;
  }

  /** Apply editor operations. ops: [{op:'paragraph', id, text} | {op:'cell', table, row, col, text} | {op:'addRow', table, after, values} | {op:'deleteRow', table, row}] */
  applyOps(ops) {
    const els = this.elements();
    const tables = els.filter(e => e.localName === 'tbl');
    // row deletions/additions are applied per table from the highest index down so indexes stay valid
    const sorted = [...ops].sort((a, b) => (a.op === 'deleteRow' && b.op === 'deleteRow' ? b.row - a.row : 0));
    for (const o of sorted) {
      if (o.op === 'paragraph') {
        const el = els[o.id];
        if (!el || el.localName !== 'p') throw new Error(`Paragraph ${o.id} not found`);
        this.setParagraphText(el, String(o.text ?? ''));
      } else if (o.op === 'cell') {
        const tr = this.rowsOf(tables[o.table] || this.body)[o.row];
        const tc = tr && this.cellsOf(tr)[o.col];
        if (!tc) throw new Error(`Cell ${o.row + 1},${o.col + 1} of table ${o.table + 1} not found`);
        this.setCellText(tc, String(o.text ?? ''));
      } else if (o.op === 'table') {
        // full new row list for one table: [{from: originalRowIndex | null, values: [...], bold?}]
        const tbl = tables[o.table]; if (!tbl) throw new Error(`Table ${o.table + 1} not found`);
        const n = this.rowsOf(tbl).length;
        if (!Array.isArray(o.rows) || !o.rows.length) throw new Error('A table needs at least one row');
        let lastFrom = Math.min(1, n - 1);
        this.rebuildTable(tbl, o.rows.map(r => {
          const from = Number.isInteger(r.from) && r.from >= 0 && r.from < n ? r.from : null;
          if (from != null) lastFrom = from;
          return { from, template: Number.isInteger(r.template) && r.template < n ? r.template : lastFrom, values: r.values, bold: r.bold };
        }));
      } else if (o.op === 'addRow') {
        const tbl = tables[o.table]; if (!tbl) throw new Error(`Table ${o.table + 1} not found`);
        const rows = this.rowsOf(tbl);
        const after = Math.min(Math.max(o.after ?? rows.length - 1, 0), rows.length - 1);
        const tr = rows[after].cloneNode(true);
        this.setRowTexts(tr, o.values || []);
        if (o.values == null) this.setRowTexts(tr, []);
        tbl.insertBefore(tr, rows[after].nextSibling);
        this.changed = true;
      } else if (o.op === 'deleteRow') {
        const tbl = tables[o.table]; if (!tbl) throw new Error(`Table ${o.table + 1} not found`);
        const rows = this.rowsOf(tbl);
        if (rows.length <= 1) throw new Error('A table needs at least one row');
        if (!rows[o.row]) throw new Error(`Row ${o.row + 1} not found`);
        tbl.removeChild(rows[o.row]);
        this.changed = true;
      } else throw new Error('Unknown edit ' + o.op);
    }
  }

  /** Replace the body with new paragraphs, each cloned from one of the document's own paragraphs (keeps its style and font). */
  replaceBody(lines) {
    const clones = lines.map(l => { const p = l.template.cloneNode(true); if (p.removeAttribute) { p.removeAttribute('w14:paraId'); p.removeAttribute('w14:textId'); } return { p, text: l.text }; });
    const sectPr = kid(this.body, 'sectPr');
    for (const n of [...kids(this.body)]) if (n !== sectPr) this.body.removeChild(n);
    for (const { p, text } of clones) { this.body.insertBefore(p, sectPr); this.setParagraphText(p, text); }
    this.changed = true;
  }

  xml() { return new XMLSerializer().serializeToString(this.doc); }

  async save() {
    const out = this.changed ? this.xml() : this.originalXml;
    this.zip.file('word/document.xml', out);
    return this.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }
}

module.exports = { Docx, paragraphText, W };
