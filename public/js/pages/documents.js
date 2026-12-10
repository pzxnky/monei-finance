import { api, qs, download } from '../api.js';
import { h, icon, state, money, fmtDate, empty, modal, field, input, toast, errorToast, changed, confirmDialog, debounce, store } from '../ui.js';
import { mountReview } from './import.js';

const CLASSES = { statement: 'Statements', receipt: 'Receipts', budget: 'Budget plans', loan: 'Loans & IOUs', allowance: 'Allowance records', notes: 'Notes', other: 'Other' };
const CLASS_ONE = { statement: 'Statement', receipt: 'Receipt', budget: 'Budget plan', loan: 'Loan / IOU', allowance: 'Allowance record', notes: 'Notes', other: 'Other' };
const KIND_ICON = { docx: 'file-text', xlsx: 'file-spreadsheet', csv: 'file-spreadsheet', pdf: 'file-text', txt: 'file-text' };
const ACCEPT = '.docx,.xlsx,.xlsm,.csv,.pdf,.txt';
const periodLabel = (p) => (!p ? 'No date' : p.length === 7 ? fmtDate(p + '-01', 'month') : p);
const kb = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export async function render(view, ctx) {
  if (ctx.params[0]) return detail(view, Number(ctx.params[0]), ctx);
  return list(view);
}

// ---------- upload ----------
async function uploadFiles(files) {
  const list = [...files].filter(f => f && f.size);
  if (!list.length) return [];
  const done = [];
  for (const f of list) {
    try {
      const fd = new FormData(); fd.append('file', f, f.name);
      const r = await api.upload('/api/documents', fd);
      done.push(r.row);
      toast(`${f.name} filed in ${r.row.folder}`, { undo: r.batch });
    } catch (e) { toast(`${f.name}: ${e.message}`, { error: true }); }
  }
  if (done.length) changed();
  return done;
}

function dropZone(onFiles) {
  const picker = h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true, onchange: (e) => { onFiles(e.target.files); e.target.value = ''; } });
  const drop = h('div', { class: 'drop doc-drop', tabindex: '0', role: 'button', 'aria-label': 'Upload documents', onclick: () => picker.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') picker.click(); } },
    icon('upload'), h('strong', null, 'Upload Word documents'), h('span', { class: 'hint' }, 'Drop .docx files here, choose them, or paste with Ctrl+V. Excel, CSV, PDF and text files work too.'), picker);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('over'); onFiles(e.dataTransfer.files); });
  return drop;
}

// ---------- list ----------
async function list(view) {
  const saved = store('docFilters') || {};
  const f = { q: '', class: saved.class || '', period: '', tag: '', folder: '' };
  let alive = true;
  const listBox = h('div', { class: 'stack doc-list' });
  const tree = h('nav', { class: 'card doc-tree', 'aria-label': 'Folders' });
  const q = input({ type: 'search', placeholder: 'Search text in all documents', 'aria-label': 'Search documents' });
  const classSel = h('select', { class: 'input', 'aria-label': 'Type' }, h('option', { value: '' }, 'All types'), Object.entries(CLASS_ONE).map(([k, v]) => h('option', { value: k, selected: f.class === k }, v)));
  const periodSel = h('select', { class: 'input', 'aria-label': 'Period' }, h('option', { value: '' }, 'Any period'));
  const tagSel = h('select', { class: 'input', 'aria-label': 'Tag' }, h('option', { value: '' }, 'Any tag'));
  const apply = () => { Object.assign(f, { q: q.value.trim(), class: classSel.value, period: periodSel.value, tag: tagSel.value }); store('docFilters', { class: f.class }); load(); };
  q.addEventListener('input', debounce(apply, 250));
  for (const s of [classSel, periodSel, tagSel]) s.addEventListener('change', apply);

  const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Documents'), h('p', null, 'Your Word files and statements, filed by type and month. Monei reads the money in them and can tidy them up for you.')),
    h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: fileAll }, icon('folder'), 'File all'), h('label', { class: 'btn primary' }, icon('upload'), 'Upload', h('input', { type: 'file', accept: ACCEPT, multiple: true, hidden: true, onchange: async (e) => { await uploadFiles(e.target.files); e.target.value = ''; } }))));
  const filters = h('div', { class: 'card doc-filters' }, h('label', { class: 'field grow' }, h('span', null, 'Search'), q), field('Type', classSel), field('Period', periodSel), field('Tag', tagSel));
  view.append(head, h('div', { class: 'doc-layout' }, tree, h('div', { class: 'stack' }, dropZone(uploadFiles), filters, listBox)));

  async function fileAll() {
    try {
      const r = await api.post('/api/documents/file', { dryRun: true });
      if (!r.moves.length) { toast('Everything is already filed'); return; }
      const m = modal({ title: `File ${r.moves.length} document${r.moves.length === 1 ? '' : 's'}`, size: 'wide',
        body: h('div', { class: 'stack' }, h('p', { class: 'sec' }, 'Documents are filed by type and month. Ones you filed by hand stay where you put them.'),
          h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', null, h('tr', null, h('th', null, 'Document'), h('th', null, 'From'), h('th', null, 'To'))),
            h('tbody', null, r.moves.map(x => h('tr', null, h('td', null, x.title), h('td', { class: 'sec' }, x.from || '—'), h('td', null, x.to))))))),
        foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => { try { const x = await api.post('/api/documents/file', {}); m.close(); toast(`Filed ${x.moves.length} document${x.moves.length === 1 ? '' : 's'}`, { undo: x.batch }); changed(); } catch (e) { errorToast(e); } } }, 'File them')] });
    } catch (e) { errorToast(e); }
  }

  async function load() {
    const [docs, meta] = await Promise.all([api.get('/api/documents' + qs(f)), api.get('/api/documents/meta')]);
    if (!alive) return;
    // filters
    const keepP = periodSel.value, keepT = tagSel.value;
    periodSel.replaceChildren(h('option', { value: '' }, 'Any period'), ...meta.periods.map(p => h('option', { value: p.period, selected: p.period === keepP }, `${periodLabel(p.period)} (${p.n})`)));
    tagSel.replaceChildren(h('option', { value: '' }, 'Any tag'), ...meta.tags.map(t => h('option', { value: t.tag, selected: t.tag === keepT }, `${t.tag} (${t.n})`)));
    // folder tree: type -> period
    const byTop = new Map();
    for (const x of meta.folders) { const [top, ...rest] = String(x.folder || 'Unfiled').split('/'); if (!byTop.has(top)) byTop.set(top, []); byTop.get(top).push({ sub: rest.join('/') || '', folder: x.folder, n: x.n }); }
    const total = meta.folders.reduce((s, x) => s + x.n, 0);
    tree.replaceChildren(h('div', { class: 'tree-head' }, 'Folders'),
      h('a', { href: '#', class: ['tree-row', !f.folder ? 'on' : ''], onclick: (e) => { e.preventDefault(); f.folder = ''; load(); } }, icon('folder'), h('span', null, 'All documents'), h('span', { class: 'count' }, total)),
      ...[...byTop.entries()].map(([top, subs]) => h('div', { class: 'tree-group' },
        h('a', { href: '#', class: ['tree-row', f.folder === top ? 'on' : ''], onclick: (e) => { e.preventDefault(); f.folder = top; load(); } }, icon('folder'), h('span', null, top), h('span', { class: 'count' }, subs.reduce((s, x) => s + x.n, 0))),
        ...subs.filter(s => s.sub).map(s => h('a', { href: '#', class: ['tree-row sub', f.folder === s.folder ? 'on' : ''], onclick: (e) => { e.preventDefault(); f.folder = s.folder; load(); } }, h('span', null, /^\d{4}-\d{2}$/.test(s.sub) ? fmtDate(s.sub + '-01', 'month') : s.sub), h('span', { class: 'count' }, s.n))))));
    // documents
    if (!docs.length) {
      listBox.replaceChildren(total ? empty({ compact: true, title: 'No documents match', text: 'Change the search or filters.' })
        : empty({ title: 'No documents yet', text: 'Upload a Word document with your expenses, allowance or budget. Monei files it by type and month, reads the amounts in it, and can sort tables and fix totals for you. Your files stay on this computer.' }));
      return;
    }
    listBox.replaceChildren(h('div', { class: 'card flush' }, h('div', { class: 'list doc-rows' }, docs.map(d => h('a', { class: 'list-row doc-row', href: `#/documents/${d.id}` },
      h('span', { class: 'cat-icon' }, icon(KIND_ICON[d.kind] || 'file-text')),
      h('div', { class: 'grow' }, h('div', { class: 'title' }, d.title), h('div', { class: 'meta' }, [d.original_name, kb(d.size), `${d.versions} version${d.versions === 1 ? '' : 's'}`, d.transactions ? `${d.transactions} transaction${d.transactions === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')),
        d.snippet ? h('div', { class: 'meta snippet' }, '…' + d.snippet + '…') : null),
      h('div', { class: 'doc-badges' }, h('span', { class: 'badge' }, CLASS_ONE[d.class] || d.class), h('span', { class: 'badge' }, periodLabel(d.period)),
        (d.tags || '').split(',').filter(t => t && t !== d.class && t !== String(d.period || '').slice(0, 4)).slice(0, 3).map(t => h('span', { class: 'tag' }, t))))))));
  }

  await load();
  const onRefresh = () => load().catch(errorToast);
  const onPaste = (e) => {
    const files = [...(e.clipboardData?.files || [])].filter(x => !x.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault(); e.stopImmediatePropagation(); uploadFiles(files);
  };
  document.addEventListener('paste', onPaste, true);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; document.removeEventListener('paste', onPaste, true); window.removeEventListener('monei:refresh', onRefresh); };
}

// ---------- detail ----------
async function detail(view, id, ctx) {
  let alive = true;
  let d = null;
  let tab = ctx.query.import ? 'money' : 'content';
  let dirty = false;

  const load = async () => {
    try { d = await api.get(`/api/documents/${id}`); } catch (e) { view.replaceChildren(empty({ title: 'Document not found', text: e.message, actions: [h('a', { class: 'btn', href: '#/documents' }, 'Back to documents')] })); return; }
    if (!alive) return;
    ctx.setTitle(d.title);
    draw();
  };

  function draw() {
    const typeSel = h('select', { class: 'input', 'aria-label': 'Document type' }, Object.entries(CLASS_ONE).map(([k, v]) => h('option', { value: k, selected: d.class === k }, v)));
    const periodI = input({ value: d.period || '', placeholder: 'YYYY-MM', 'aria-label': 'Period', maxlength: 7 });
    const folderI = input({ value: d.folder || '', 'aria-label': 'Folder' });
    const tagsI = input({ value: (d.tags || '').split(',').filter(Boolean).join(', '), placeholder: 'comma separated', 'aria-label': 'Tags' });
    const saveDetails = async () => {
      const body = {};
      if (typeSel.value !== d.class) body.class = typeSel.value;
      if ((periodI.value.trim() || null) !== (d.period || null)) body.period = periodI.value.trim() || null;
      if (folderI.value.trim() !== (d.folder || '')) body.folder = folderI.value.trim();
      if (tagsI.value !== (d.tags || '').split(',').filter(Boolean).join(', ')) body.tags = tagsI.value;
      if (!Object.keys(body).length) return;
      try { const r = await api.put(`/api/documents/${id}`, body); toast(body.class ? `Saved. Monei will file similar documents as ${CLASS_ONE[body.class]}.` : 'Saved', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    };
    for (const el of [typeSel, periodI, folderI, tagsI]) el.addEventListener('change', saveDetails);
    const src = d.class_source === 'owner' ? 'set by you' : d.class_source === 'rule' ? 'learned from your choices' : `detected${d.confidence ? ` (${Math.round(d.confidence * 100)}% sure)` : ''}`;

    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('a', { href: '#/documents', class: 'hint' }, icon('chevron-left'), 'Documents'), h('h2', { style: { marginTop: '8px' } }, d.title),
      h('p', null, `${d.original_name} · version ${d.versions[0]?.version_no || 1} · ${kb(d.size)}`)),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: async () => { try { toast('Saved ' + await download(`/api/documents/${id}/download`)); } catch (e) { errorToast(e); } } }, icon('download'), 'Download'),
        d.content.editable ? actionsMenu() : null,
        h('button', { class: 'btn ghost danger', 'aria-label': 'Delete document', onclick: async () => {
          if (!(await confirmDialog(`Move ${d.title} to the Trash? Transactions imported from it stay.`, { confirm: 'Delete', danger: true }))) return;
          try { const r = await api.del(`/api/documents/${id}`); toast('Moved to Trash', { undo: r.batch }); changed(); location.hash = '#/documents'; } catch (e) { errorToast(e); }
        } }, icon('trash-2'))));
    const meta = h('div', { class: 'card doc-meta' }, field('Type', typeSel, src), field('Period', periodI, periodLabel(d.period)), field('Folder', folderI, d.folder_source === 'owner' ? 'set by you' : 'filed automatically'), field('Tags', tagsI));
    const tabs = h('nav', { class: 'tabs' }, [['content', 'Content'], ['money', `Money${d.sources.length ? ` (${d.sources.reduce((s, x) => s + x.rows, 0)})` : ''}`], ['versions', `Versions (${d.versions.length})`], ['transactions', `Transactions (${d.transactions.length})`]]
      .map(([k, l]) => h('a', { href: '#', class: k === tab ? 'on' : '', onclick: (e) => { e.preventDefault(); if (dirty && k !== 'content' && !confirm('Leave without saving your edits?')) return; tab = k; dirty = false; draw(); } }, l)));
    const body = h('div');
    view.replaceChildren(head, h('div', { class: 'stack' }, meta, h('div', null, tabs, body)));
    if (tab === 'content') renderContent(body);
    else if (tab === 'money') renderMoney(body);
    else if (tab === 'versions') renderVersions(body);
    else renderTransactions(body);
  }

  function actionsMenu() {
    const items = [
      ['sort', 'Sort a table by date', { by: 'date' }], ['sort', 'Sort a table by amount', { by: 'amount', dir: 'desc' }], ['sort', 'Sort a table by category', { by: 'category' }],
      ['totals', 'Recalculate totals', {}], ['group', 'Group by month with subtotals', { by: 'month' }], ['group', 'Group by category with subtotals', { by: 'category' }],
      ['format', 'Fix dates and money format', {}], ['update', 'Update from my records…', {}], ['clean', 'Make a cleaned, organized copy', {}],
    ];
    const menu = h('div', { class: 'menu', role: 'menu', hidden: true });
    for (const [action, label, opts] of items) menu.appendChild(h('button', { class: 'menu-item', role: 'menuitem', type: 'button', onclick: () => { menu.hidden = true; if (action === 'update') updateDialog(); else previewAction(action, opts); } }, label));
    const btn = h('button', { class: 'btn primary', 'aria-haspopup': 'menu', onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } }, icon('pencil'), 'Edit it for me', icon('chevron-down'));
    return h('div', { class: 'menu-wrap' }, btn, menu);
  }

  function updateDialog(table) {
    const t = new Date(); const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const from = input({ type: 'date', value: d.period && d.period.length === 7 ? d.period + '-01' : iso(new Date(t.getFullYear(), t.getMonth(), 1)) });
    const to = input({ type: 'date', value: d.period && d.period.length === 7 ? monthEndOf(d.period) : iso(new Date(t.getFullYear(), t.getMonth() + 1, 0)) });
    const mode = h('select', { class: 'input' }, h('option', { value: 'append' }, 'Add transactions that are not in the table yet'), h('option', { value: 'replace' }, 'Replace the rows with my records'));
    const type = h('select', { class: 'input' }, h('option', { value: '' }, 'Detect from the table'), h('option', { value: 'expense' }, 'Spending only'), h('option', { value: 'income' }, 'Income only'));
    const m = modal({ title: 'Update from my records', body: h('div', { class: 'stack' }, h('p', { class: 'sec' }, 'Fills the table with your transactions, written in the table\'s own columns and style. You see the result before anything is saved.'),
      h('div', { class: 'grid-form' }, field('From', from), field('To', to), field('Rows', mode, null, 'full'), field('Which transactions', type, null, 'full'))),
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => { m.close(); previewAction('update', { from: from.value, to: to.value, mode: mode.value, type: type.value || undefined, table }); } }, 'Preview')] });
  }

  async function previewAction(action, opts = {}) {
    let p;
    try { p = await api.post(`/api/documents/${id}/actions/preview`, { action, ...opts }); } catch (e) { errorToast(e); return; }
    const body = h('div', { class: 'stack' }, h('div', { class: 'callout' }, icon('info'), p.changed ? p.summary + '.' : `Nothing to change: ${p.summary}.`));
    for (const t of p.tables) body.appendChild(diffTable(t));
    if (p.paragraphs.length) body.appendChild(h('div', { class: 'stack' }, h('strong', null, 'Text'), ...p.paragraphs.slice(0, 20).map(x => h('div', { class: 'diff-p' }, h('del', null, x.before), h('ins', null, x.after)))));
    body.appendChild(h('p', { class: 'hint' }, 'Saving creates a new version; the current one stays in Versions and you can undo.'));
    const m = modal({ title: 'Check the changes', size: 'xwide', body,
      foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', disabled: !p.changed, onclick: async () => {
        try { const r = await api.post(`/api/documents/${id}/actions/apply`, { action, ...opts, base_version: p.base_version }); m.close(); toast(`Saved as version ${r.version.version_no}`, { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
      } }, icon('check'), 'Save as new version')] });
  }

  function renderContent(body) {
    const c = d.content;
    if (!c.editable) {
      body.replaceChildren(h('div', { class: 'card stack doc-view' },
        h('div', { class: 'callout' }, icon('info'), `${d.kind.toUpperCase()} files are shown read-only. Their amounts can still be imported under Money.`),
        ...(c.tables || []).map((rows, ti) => h('div', { class: 'table-wrap' }, h('table', { class: 'table doc-table' }, h('caption', { class: 'hint' }, c.sheets ? c.sheets[ti] : `Table ${ti + 1}`), h('tbody', null, rows.slice(0, 300).map(r => h('tr', null, r.map(x => h('td', null, x)))))))),
        ...(c.paragraphs || []).slice(0, 500).map(p => h('p', null, p.text))));
      return;
    }
    // working copy of the blocks
    const blocks = c.blocks.map(b => (b.type === 'table' ? { ...b, rows: b.rows.map((r, i) => ({ from: i, values: [...r] })) } : { ...b, orig: b.text }));
    const saveBar = h('div', { class: 'save-bar', hidden: true },
      h('span', null, 'You have unsaved edits'),
      h('button', { class: 'btn', onclick: () => { dirty = false; draw(); } }, 'Discard'),
      h('button', { class: 'btn primary', onclick: saveEdits }, icon('check'), 'Save as new version'));
    const mark = () => { dirty = true; saveBar.hidden = false; };
    const editor = h('div', { class: 'card doc-editor' });
    const drawBlocks = () => editor.replaceChildren(...blocks.map(b => (b.type === 'p' ? paraEl(b) : tableEl(b))));
    const paraEl = (b) => {
      const ta = h('textarea', { class: ['doc-p', b.heading ? `h${Math.min(b.heading, 3)}` : '', b.list ? 'list' : ''], rows: 1, 'aria-label': b.heading ? 'Heading' : 'Paragraph', spellcheck: 'true' }, b.text);
      const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
      ta.addEventListener('input', () => { b.text = ta.value; fit(); mark(); });
      requestAnimationFrame(fit);
      return ta;
    };
    const tableEl = (b) => {
      const tb = h('tbody');
      const width = Math.max(...b.rows.map(r => r.values.length));
      b.rows.forEach((r, ri) => {
        const tr = h('tr');
        for (let ci = 0; ci < width; ci++) {
          const inp = h('input', { class: 'cell', value: r.values[ci] ?? '', 'aria-label': `Row ${ri + 1}, column ${ci + 1}`, disabled: ci >= r.values.length });
          inp.addEventListener('input', () => { r.values[ci] = inp.value; mark(); });
          tr.appendChild(h('td', null, inp));
        }
        tr.appendChild(h('td', { class: 'row-tools' },
          h('button', { class: 'btn ghost sm icon-only', type: 'button', title: 'Add a row below', 'aria-label': `Add a row below row ${ri + 1}`, onclick: () => { b.rows.splice(ri + 1, 0, { from: null, template: r.from ?? undefined, values: Array(r.values.length).fill('') }); mark(); drawBlocks(); } }, icon('plus')),
          h('button', { class: 'btn ghost sm icon-only', type: 'button', title: 'Delete row', 'aria-label': `Delete row ${ri + 1}`, disabled: b.rows.length <= 1, onclick: () => { b.rows.splice(ri, 1); mark(); drawBlocks(); } }, icon('x'))));
        tb.appendChild(tr);
      });
      const tools = h('div', { class: 'table-tools' }, h('span', { class: 'hint' }, `Table ${b.table + 1}${b.style ? ' · ' + b.style : ''}`),
        h('button', { class: 'btn sm', type: 'button', onclick: () => guard(() => previewAction('sort', { table: b.table, by: 'date' })) }, 'Sort by date'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => guard(() => previewAction('sort', { table: b.table, by: 'amount', dir: 'desc' })) }, 'Sort by amount'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => guard(() => previewAction('totals', { table: b.table })) }, 'Recalculate totals'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => guard(() => previewAction('group', { table: b.table, by: 'month' })) }, 'Group by month'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => guard(() => updateDialog(b.table)) }, 'Update from records'));
      return h('div', { class: 'doc-table-wrap' }, tools, h('div', { class: 'table-wrap' }, h('table', { class: 'table doc-table' }, tb)));
    };
    const guard = (fn) => { if (dirty) { toast('Save or discard your edits first'); return; } fn(); };
    async function saveEdits() {
      const ops = [];
      for (const b of blocks) {
        if (b.type === 'p' && b.text !== b.orig) ops.push({ op: 'paragraph', id: b.id, text: b.text });
        if (b.type === 'table') {
          const orig = c.blocks.find(x => x.id === b.id).rows;
          const same = b.rows.length === orig.length && b.rows.every((r, i) => r.from === i && r.values.every((v, j) => v === (orig[i][j] ?? '')));
          if (!same) ops.push({ op: 'table', table: b.table, rows: b.rows.map(r => ({ from: r.from, template: r.template, values: r.values })) });
        }
      }
      if (!ops.length) { dirty = false; saveBar.hidden = true; return; }
      try { const r = await api.put(`/api/documents/${id}/content`, { base_version: d.current_version, ops }); dirty = false; toast(`Saved as version ${r.version.version_no}`, { undo: r.batch }); changed(); }
      catch (e) { errorToast(e); }
    }
    drawBlocks();
    body.replaceChildren(h('div', { class: 'stack' }, h('p', { class: 'hint' }, 'Edit text and table cells directly. Saving keeps the document\'s fonts, styles and table design and adds a new version.'), editor, saveBar));
  }

  async function renderMoney(body) {
    if (d.billsLike) {
      body.replaceChildren(h('div', { class: 'card stack' }, h('h2', { style: { fontSize: '15px' } }, 'This is a bills plan'),
        h('p', { class: 'sec' }, 'It lists loan and pay-later bills by month, week and date. Import it into the Bills plan to track what is due each week, mark bills paid and see if you are short. Importing an updated version later only changes what changed.'),
        h('div', { class: 'btn-row' }, h('a', { class: 'btn primary', href: `#/bills?import=${id}` }, icon('receipt'), 'Review and import bills'),
          d.kind === 'docx' ? h('button', { class: 'btn', onclick: async () => { try { const r = await api.post('/api/bills/docx', { document_id: id }); toast(`Saved a cleaned copy as version ${r.version.version_no}`, { undo: r.batch }); changed(); } catch (e) { errorToast(e); } } }, icon('file-text'), 'Make a cleaned, sorted copy from my Bills plan') : null)));
      return;
    }
    if (!d.sources.length) { body.replaceChildren(empty({ title: 'No amounts found', text: 'This document has no dates and amounts Monei can read. Tables with dates and amounts, or lines like "Nov 3 – lunch ₱250", work best.' })); return; }
    const box = h('div', { class: 'stack' });
    body.replaceChildren(box);
    const open = async (sourceId) => {
      box.replaceChildren(h('p', { class: 'sec' }, 'Reading…'));
      try {
        const up = await api.post(`/api/documents/${id}/extract`, { source: sourceId });
        await mountReview(box, up, {
          title: `Amounts in ${d.title}`, typeFilter: ctx.query.type || null, onSource: (s) => open(s),
          // show the new transactions, each linked to its row in this document
          onDone: () => { tab = 'transactions'; load(); },
        });
      } catch (e) { box.replaceChildren(h('div', { class: 'callout warn' }, icon('circle-alert'), e.message)); }
    };
    open(ctx.query.import || d.sources[0].id);
  }

  function renderVersions(body) {
    body.replaceChildren(h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', null, 'Version'), h('th', null, 'What changed'), h('th', null, 'When'), h('th', { class: 'r' }, 'Size'), h('th'))),
      h('tbody', null, d.versions.map((v, i) => h('tr', null, h('td', null, `v${v.version_no}`, i === 0 ? h('span', { class: 'badge pos', style: { marginLeft: '8px' } }, 'Current') : null), h('td', null, v.note || ''), h('td', { class: 'sec' }, new Date(v.created_at).toLocaleString()), h('td', { class: 'r num sec' }, kb(v.size)),
        h('td', { class: 'r', style: { whiteSpace: 'nowrap' } },
          h('button', { class: 'btn sm ghost', onclick: async () => { try { toast('Saved ' + await download(`/api/documents/${id}/versions/${v.id}/download`)); } catch (e) { errorToast(e); } } }, icon('download'), 'Download'),
          i > 0 ? h('button', { class: 'btn sm', onclick: async () => { try { const r = await api.post(`/api/documents/${id}/versions/${v.id}/restore`, {}); toast(`Restored as version ${r.version.version_no}`, { undo: r.batch }); changed(); } catch (e) { errorToast(e); } } }, icon('rotate-ccw'), 'Restore') : null))))))),
    h('p', { class: 'hint', style: { marginTop: '12px' } }, 'The original upload is never changed. Restoring makes a copy of an older version the current one.'));
  }

  function renderTransactions(body) {
    if (!d.transactions.length) { body.replaceChildren(empty({ compact: true, title: 'No transactions from this document yet', text: 'Import its amounts under Money; each transaction keeps a link to its row here.', actions: d.sources.length ? [h('button', { class: 'btn sm', onclick: () => { tab = 'money'; draw(); } }, 'Import amounts')] : null })); return; }
    body.replaceChildren(h('div', { class: 'card flush' }, h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Description'), h('th', null, 'From'), h('th', { class: 'hide-sm' }, 'Category'), h('th', { class: 'r' }, 'Amount'))),
      h('tbody', null, d.transactions.map(t => h('tr', null, h('td', { class: 'num' }, fmtDate(t.date, 'long')), h('td', null, t.merchant || ''), h('td', { class: 'sec' }, t.document_ref || ''), h('td', { class: 'hide-sm sec' }, t.category_name || ''), h('td', { class: ['r money', t.type === 'income' ? 'pos' : ''] }, (t.type === 'expense' ? '−' : '+') + money(t.amount)))))))));
  }

  await load();
  const onRefresh = () => { if (!dirty) load().catch(errorToast); };
  window.addEventListener('monei:refresh', onRefresh);
  const beforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); window.removeEventListener('beforeunload', beforeUnload); };
}

// one listener closes any open menu
document.addEventListener('click', () => document.querySelectorAll('.menu').forEach(m => { m.hidden = true; }));

function monthEndOf(key) { const [y, m] = key.split('-').map(Number); return `${key}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; }

/** "After" table with changed cells, added rows and removed rows marked. */
function diffTable(t) {
  const changedSet = new Set(t.changedCells.map(([r, c]) => `${r}:${c}`));
  const added = new Set(t.added);
  const moved = new Set(t.movedRows || []);
  const width = Math.max(...t.after.map(r => r.length), ...t.before.map(r => r.length));
  const showBefore = h('details', null, h('summary', { class: 'hint' }, 'Show the table before'), h('div', { class: 'table-wrap' }, h('table', { class: 'table doc-table diff' }, h('tbody', null, t.before.map((r, i) => h('tr', { class: t.removed.includes(i) ? 'removed' : '' }, Array.from({ length: width }, (_, c) => h('td', null, r[c] ?? ''))))))));
  return h('div', { class: 'stack', style: { gap: '8px' } },
    h('div', { class: 'row' }, h('strong', null, `Table ${t.table + 1}`), h('span', { class: 'hint' }, t.summary)),
    t.changes && t.changes.length ? h('ul', { class: 'change-list' }, t.changes.map(ch => h('li', null, h('span', null, ch.label || `Row ${ch.row + 1}`), ': ', ch.added ? h('ins', null, `added ${ch.after}`) : [h('del', null, ch.before || '(empty)'), ' → ', h('ins', null, ch.after)]))) : null,
    h('div', { class: 'table-wrap' }, h('table', { class: 'table doc-table diff' }, h('tbody', null, t.after.map((r, i) => h('tr', { class: [added.has(i) ? 'added' : '', moved.has(i) ? 'moved' : '', t.afterKinds[i] === 'subtotal' || t.afterKinds[i] === 'total' ? 'total-row' : ''] },
      Array.from({ length: width }, (_, c) => h('td', { class: changedSet.has(`${i}:${c}`) ? 'chg' : '' }, r[c] ?? ''))))))),
    t.removed.length ? h('p', { class: 'hint' }, `${t.removed.length} empty or replaced row${t.removed.length === 1 ? '' : 's'} removed.`) : null,
    showBefore);
}
