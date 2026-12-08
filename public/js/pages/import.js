import { api } from '../api.js';
import { h, icon, state, money, fmtDate, empty, field, input, toast, errorToast, changed, accountOptions, categoryOptions, catOf } from '../ui.js';
import { openScreenshotFlow } from '../txform.js';

const FIELDS = [['date', 'Date'], ['description', 'Description / merchant'], ['amount', 'Amount'], ['debit', 'Money out (debit)'], ['credit', 'Money in (credit)'], ['type', 'Type (income/expense)'], ['category', 'Category'], ['account', 'Account'], ['notes', 'Notes'], ['tags', 'Tags']];

export async function render(view) {
  let up = null, preview = null, config = null;
  const include = new Set();
  const overrides = {};
  const body = h('div', { class: 'stack' });

  const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Import'), h('p', null, 'Bring in bank or e-wallet statements and your own spreadsheets. You map the columns once; Monei remembers the layout.')));
  const picker = h('input', { type: 'file', accept: '.csv,.txt,.tsv,.xlsx,.xlsm,.pdf', hidden: true, onchange: (e) => { if (e.target.files[0]) upload(e.target.files[0]); e.target.value = ''; } });
  const drop = h('div', { class: 'drop', tabindex: '0', role: 'button', onclick: () => picker.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') picker.click(); } },
    icon('file-up'), h('strong', null, 'Choose a CSV, Excel (.xlsx) or PDF statement'), h('span', { class: 'hint' }, 'or drop it here · text-based PDFs only; for scanned pages use screenshots'), picker);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (!f) return; if (f.type.startsWith('image/')) openScreenshotFlow(f); else upload(f); });
  const shots = h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Receipts and app screenshots')),
    h('p', { class: 'sec', style: { marginBottom: '12px' } }, 'GCash, Maya, bank app screenshots and photos of receipts are read on this computer. You check the amount, date and merchant before anything is saved.'),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => openScreenshotFlow() }, icon('image'), 'Choose an image'), h('span', { class: 'hint' }, 'Tip: press ', h('kbd', null, 'Ctrl'), ' + ', h('kbd', null, 'V'), ' anywhere to paste a screenshot')));

  view.append(head, h('div', { class: 'stack' }, h('div', { class: 'grid cols-main' }, h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, 'Statements and spreadsheets')), drop), shots), body));

  async function upload(file, sheet = 0) {
    const fd = new FormData(); fd.append('file', file); fd.append('sheet', String(sheet));
    body.replaceChildren(h('div', { class: 'card' }, h('p', { class: 'sec' }, `Reading ${file.name}…`)));
    try { up = await api.upload('/api/import/upload', fd); up.file = file; }
    catch (e) { body.replaceChildren(h('div', { class: 'callout warn' }, icon('circle-alert'), e.message)); return; }
    config = { ...up.config };
    if (!config.default_account_id && state.accounts[0]) config.default_account_id = state.accounts[0].id;
    await refreshPreview(true);
  }

  async function refreshPreview(resetInclude) {
    try { preview = await api.post('/api/import/preview', { upload_id: up.upload_id, config }); }
    catch (e) { errorToast(e); return; }
    if (resetInclude) { include.clear(); for (const r of preview.rows) if (!r.errors.length && !r.duplicate) include.add(r.index); }
    else for (const r of preview.rows) if (r.errors.length) include.delete(r.index);
    draw();
  }

  function colSelect(key) {
    const s = h('select', { class: 'input' }, h('option', { value: '' }, '—'), preview.headers.map((hd, i) => h('option', { value: i, selected: config.columns[key] != null && Number(config.columns[key]) === i }, hd)));
    s.addEventListener('change', () => { config.columns = { ...config.columns, [key]: s.value === '' ? null : Number(s.value) }; refreshPreview(true); });
    return field(FIELDS.find(f => f[0] === key)[1], s);
  }

  function draw() {
    if (!state.accounts.length) { body.replaceChildren(empty({ title: 'Add an account first', text: 'Imported transactions need an account to belong to.', actions: [h('a', { class: 'btn primary', href: '#/accounts' }, 'Add an account')] })); return; }
    const hdrRow = h('select', { class: 'input' }, h('option', { value: -1 }, 'No header row'), up.rows.slice(0, 15).map((r, i) => h('option', { value: i, selected: config.header_row === i }, `Row ${i + 1}: ${r.slice(0, 4).join(' | ').slice(0, 60)}`)));
    hdrRow.addEventListener('change', () => { config.header_row = Number(hdrRow.value); refreshPreview(true); });
    const mode = h('select', { class: 'input' }, [['signed', 'One amount column (+/−)'], ['split', 'Separate money in / money out columns'], ['type_column', 'Amount + a type column']].map(([k, v]) => h('option', { value: k, selected: config.amount_mode === k }, v)));
    mode.addEventListener('change', () => { config.amount_mode = mode.value; draw(); refreshPreview(true); });
    const sign = h('select', { class: 'input' }, [['negative', 'Negative numbers are spending'], ['positive', 'Positive numbers are spending (credit card style)']].map(([k, v]) => h('option', { value: k, selected: (config.expense_sign || 'negative') === k }, v)));
    sign.addEventListener('change', () => { config.expense_sign = sign.value; refreshPreview(true); });
    const dfmt = h('select', { class: 'input' }, [['auto', 'Detect'], ['MM/DD/YYYY', 'MM/DD/YYYY'], ['DD/MM/YYYY', 'DD/MM/YYYY'], ['YYYY-MM-DD', 'YYYY-MM-DD']].map(([k, v]) => h('option', { value: k, selected: (config.date_format || 'auto') === k }, v)));
    dfmt.addEventListener('change', () => { config.date_format = dfmt.value; refreshPreview(true); });
    const dec = h('input', { type: 'checkbox', checked: !!config.decimal_comma, onchange: (e) => { config.decimal_comma = e.target.checked; refreshPreview(true); } });
    const acc = h('select', { class: 'input' }, accountOptions(config.default_account_id));
    acc.addEventListener('change', () => { config.default_account_id = Number(acc.value); refreshPreview(true); });
    const savedSel = up.mappings.length ? h('select', { class: 'input' }, h('option', { value: '' }, 'Apply a saved layout…'), up.mappings.map(m => h('option', { value: m.id }, m.name))) : null;
    if (savedSel) savedSel.addEventListener('change', () => { const m = up.mappings.find(x => x.id === Number(savedSel.value)); if (m) { config = { ...m.config, default_account_id: config.default_account_id }; refreshPreview(true); } });
    const amountFields = config.amount_mode === 'split' ? ['debit', 'credit'] : config.amount_mode === 'type_column' ? ['amount', 'type'] : ['amount'];
    const mapping = h('div', { class: 'card stack' },
      h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, `Map the columns of ${up.filename}`), h('span', { class: 'sub' }, `${up.total_rows} rows · ${up.kind.toUpperCase()}`),
        h('div', { class: 'right' }, up.matched_mapping ? h('span', { class: 'badge pos' }, `Using saved layout "${up.matched_mapping.name}"`) : null, savedSel)),
      up.sheets && up.sheets.length > 1 ? field('Sheet', (() => { const s = h('select', { class: 'input' }, up.sheets.map((n, i) => h('option', { value: i, selected: i === (up.sheet || 0) }, n))); s.addEventListener('change', () => upload(up.file, Number(s.value))); return s; })()) : null,
      h('div', { class: 'mapping-grid' }, field('Header row', hdrRow), field('Amounts', mode), config.amount_mode === 'signed' ? field('Sign', sign) : null, field('Date format', dfmt), field('Account (when no column)', acc),
        h('label', { class: 'check', style: { alignSelf: 'end', height: '36px' } }, dec, 'Decimal comma (1.234,56)')),
      h('div', { class: 'mapping-grid' }, ['date', 'description', ...amountFields, 'category', 'account', 'notes', 'tags'].map(colSelect)));

    const rows = preview.rows;
    const counts = preview.counts;
    const selCount = [...include].length;
    const tbody = h('tbody', null, rows.slice(0, 500).map(r => {
      const cb = h('input', { type: 'checkbox', checked: include.has(r.index), disabled: r.errors.length > 0, 'aria-label': 'Include row', onchange: (e) => { e.target.checked ? include.add(r.index) : include.delete(r.index); updateFoot(); } });
      const cat = r.errors.length ? h('span', { class: 'muted' }, '—') : (() => {
        const s = h('select', { class: 'inline', style: { borderColor: 'var(--line-strong)' } }, categoryOptions(r.type, overrides[r.index]?.category_id ?? r.category_id));
        s.addEventListener('change', () => { overrides[r.index] = { category_id: Number(s.value) }; });
        return s;
      })();
      return h('tr', { class: [r.errors.length ? 'err' : '', r.duplicate ? 'dup' : ''] },
        h('td', null, cb), h('td', { class: 'num muted' }, r.index + 1), h('td', { class: 'num' }, r.date ? fmtDate(r.date, 'long') : '—'),
        h('td', null, h('div', { class: 'desc' }, h('span', { class: 't' }, r.merchant || '—'), r.errors.length ? h('span', { class: 'm', style: { color: 'var(--neg)' } }, r.errors.join('; ')) : r.duplicate ? h('span', { class: 'm', style: { color: 'var(--warn)' } }, r.duplicate_of?.source === 'existing' ? 'Already in Monei' : 'Repeated in this file') : r.warning ? h('span', { class: 'm' }, r.warning) : null)),
        h('td', null, cat),
        h('td', { class: ['r money', r.type === 'income' ? 'pos' : ''] }, r.amount != null ? (r.type === 'income' ? '+' : '−') + money(r.amount) : '—'));
    }));
    const foot = h('div', { class: 'pager' });
    const name = input({ placeholder: 'Name this layout, e.g. "BPI statement"', value: up.matched_mapping?.name || '', style: { width: '260px' } });
    const updateFoot = () => {
      const chosen = rows.filter(r => include.has(r.index));
      const inSum = chosen.filter(r => r.type === 'income').reduce((s, r) => s + r.amount, 0), outSum = chosen.filter(r => r.type === 'expense').reduce((s, r) => s + r.amount, 0);
      foot.replaceChildren(h('span', null, `${chosen.length} of ${rows.length} rows selected · in ${money(inSum)} · out ${money(outSum)}`),
        h('div', { class: 'btn-row' }, name, h('button', { class: 'btn primary', disabled: !chosen.length, onclick: commit }, `Import ${chosen.length} transaction${chosen.length === 1 ? '' : 's'}`)));
    };
    async function commit() {
      try {
        const r = await api.post('/api/import/commit', { upload_id: up.upload_id, config, include: [...include], overrides, save_mapping: name.value.trim() ? { name: name.value.trim() } : null });
        toast(`Imported ${r.created} transaction${r.created === 1 ? '' : 's'}`, { undo: r.batch }); changed();
        body.replaceChildren(h('div', { class: 'card stack' }, h('h2', null, `Imported ${r.created} transaction${r.created === 1 ? '' : 's'}`), h('p', { class: 'sec' }, name.value.trim() ? `The column layout was saved as "${name.value.trim()}" and will be used next time.` : 'You can undo this import from the History page.'),
          h('div', { class: 'btn-row' }, h('a', { class: 'btn primary', href: '#/transactions?all=1' }, 'View transactions'), h('button', { class: 'btn', onclick: () => { body.replaceChildren(); up = null; } }, 'Import another file'))));
      } catch (e) { errorToast(e); }
    }
    updateFoot();
    const previewCard = h('div', { class: 'card flush' }, h('div', { class: 'card-head' }, h('h2', null, 'Preview'),
      h('span', { class: 'sub' }, `${counts.total} rows · ${counts.errors} with problems · ${counts.duplicates} possible duplicates (unticked)`),
      h('div', { class: 'right' }, h('button', { class: 'btn sm ghost', onclick: () => { for (const r of rows) if (!r.errors.length) include.add(r.index); draw(); } }, 'Select all'), h('button', { class: 'btn sm ghost', onclick: () => { include.clear(); draw(); } }, 'Select none'))),
      h('div', { class: 'table-wrap', style: { maxHeight: '560px', marginTop: '12px' } }, h('table', { class: 'table preview-table' }, h('thead', null, h('tr', null, h('th'), h('th', null, 'Row'), h('th', null, 'Date'), h('th', null, 'Description'), h('th', null, 'Category'), h('th', { class: 'r' }, 'Amount'))), tbody)),
      rows.length > 500 ? h('p', { class: 'hint', style: { padding: '8px 20px' } }, `Showing the first 500 of ${rows.length} rows; all selected rows are imported.`) : null, foot);
    body.replaceChildren(mapping, previewCard);
    void selCount; void catOf;
  }
}
