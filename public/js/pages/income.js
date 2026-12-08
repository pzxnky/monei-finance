import { api, qs } from '../api.js';
import { h, icon, state, money, fmtDate, relDay, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, accountOptions, categoryOptions, FREQ_LABELS, progressBar, today } from '../ui.js';

const STATUS = { received: ['Received', 'pos'], partial: ['Partly received', 'warn'], missed: ['Not received', 'neg'], due: ['Due today', 'warn'], pending: ['Expected', ''] };

export async function render(view) {
  let alive = true;
  const load = async () => {
    const d = await api.get('/api/income' + qs({ from: state.range.from, to: state.range.to }));
    if (!alive) return;
    draw(d);
  };
  const draw = (d) => {
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Income'), h('p', null, 'Where your money comes from. Set a schedule to track expected vs received.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => sourceForm() }, icon('plus'), 'Add source')));
    const total = d.sources.reduce((s, x) => s + x.receivedTotal, 0);
    const expected = d.sources.reduce((s, x) => s + x.expectedTotal, 0);
    const stats = h('div', { class: 'grid cols-3' },
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Received in period'), h('span', { class: 'figure' }, money(total)), h('span', { class: 'delta' }, `${fmtDate(d.from, 'long')} – ${fmtDate(d.to, 'long')}`)),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Expected in period'), h('span', { class: 'figure' }, money(expected)), h('span', { class: 'delta' }, 'From sources with a schedule')),
      h('div', { class: 'card stat' }, h('span', { class: 'label' }, 'Still to come or missing'), h('span', { class: 'figure' }, money(d.sources.reduce((s, x) => s + Math.max(0, x.expectedTotal - x.receivedTotal), 0))), h('span', { class: 'delta' }, 'Expected minus received')));
    const cards = d.sources.map(sourceCard);
    view.replaceChildren(head, h('div', { class: 'stack' }, stats, cards.length ? h('div', { class: 'grid cols-2' }, cards) : empty({ title: 'No income sources', text: 'Add Allowance, Salary or any other source.' })));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh); window.addEventListener('monei:range', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); window.removeEventListener('monei:range', onRefresh); };
}

function sourceCard(s) {
  const scheduled = s.frequency !== 'none' && s.start_date;
  const c = s.cycle;
  const receive = async (date) => {
    try { const r = await api.post(`/api/income/${s.id}/receive`, date ? { date } : {}); toast(`Recorded ${s.name} of ${money(r.row.amount)}`, { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
  };
  const acc = state.accounts.find(a => a.id === s.account_id);
  return h('div', { class: 'card stack', style: { gap: '16px' } },
    h('div', { class: 'card-head', style: { marginBottom: 0 } }, h('h2', null, s.name),
      h('span', { class: 'sub' }, scheduled ? `${FREQ_LABELS[s.frequency]}${s.frequency === 'custom' ? ` (${s.interval} days)` : ''}${s.expected_amount ? ' · ' + money(s.expected_amount) : ''}` : 'No schedule'),
      h('div', { class: 'right' }, h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${s.name}`, onclick: () => sourceForm(s) }, icon('pencil')))),
    scheduled ? h('div', { class: 'grid cols-2', style: { gap: '12px' } },
      h('div', null, h('div', { class: 'hint' }, 'Received in period'), h('div', { class: 'money', style: { fontSize: '22px', marginTop: '4px' } }, money(s.receivedTotal)), h('div', { class: 'hint' }, `of ${money(s.expectedTotal)} expected`)),
      c ? h('div', null, h('div', { class: 'hint' }, 'Left until next'), h('div', { class: ['money', c.left < 0 ? 'neg' : ''], style: { fontSize: '22px', marginTop: '4px' } }, money(c.left)), h('div', { class: 'hint' }, c.nextDate ? `${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'} · ${money(c.safeDaily)}/day` : '')) : null)
      : h('div', null, h('div', { class: 'hint' }, 'Received in period'), h('div', { class: 'money', style: { fontSize: '22px', marginTop: '4px' } }, money(s.receivedTotal))),
    scheduled && s.expectedTotal ? progressBar(s.receivedTotal / s.expectedTotal, { warnAt: 2 }) : null,
    scheduled && s.occurrences.length ? h('div', { class: 'list' }, s.occurrences.map(o => {
      const [label, cls] = STATUS[o.status];
      return h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, fmtDate(o.date, 'day')), h('div', { class: 'meta' }, o.received ? `Got ${money(o.received)}` : relDay(o.date))),
        h('span', { class: ['badge', cls] }, label),
        (o.status === 'missed' || o.status === 'due' || o.status === 'partial') ? h('button', { class: 'btn sm', onclick: () => receive(o.date) }, 'Mark received') : null);
    })) : null,
    h('div', { class: 'row hint', style: { justifyContent: 'space-between' } }, h('span', null, acc ? `Lands in ${acc.name}` : 'No account set', s.mode === 'auto' ? ' · records automatically' : s.mode === 'remind' && scheduled ? ' · reminds you' : ''),
      h('span', { class: 'btn-row' }, h('a', { href: `#/transactions?all=1`, onclick: (e) => { e.preventDefault(); location.hash = '#/transactions?all=1'; } }, 'History'),
        h('button', { class: 'btn sm', onclick: () => receiveDialog(s) }, icon('plus'), 'Record'))));
}

function receiveDialog(s) {
  const amount = input({ inputmode: 'decimal', money: true, value: s.expected_amount ? centsToInput(s.expected_amount) : '', required: true });
  const date = input({ type: 'date', value: today() });
  const acc = h('select', { class: 'input' }, accountOptions(s.account_id || state.settings.default_account_id));
  const err = h('p', { class: 'form-error' });
  const m = modal({ title: `Record ${s.name}`, body: h('div', { class: 'grid-form' }, field('Amount', amount), field('Date', date), field('Account', acc, null, 'full'), h('div', { class: 'full' }, err)),
    foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      try { const r = await api.post(`/api/income/${s.id}/receive`, { amount: amount.value, date: date.value, account_id: Number(acc.value) }); m.close(); toast(`Recorded ${money(r.row.amount)}`, { undo: r.batch }); changed(); } catch (e) { err.textContent = e.message; }
    } }, 'Save')] });
}

export function sourceForm(s = {}) {
  const editing = !!s.id;
  const name = input({ value: s.name || '', required: true, maxlength: 60 });
  const amount = input({ inputmode: 'decimal', money: true, value: s.expected_amount != null ? centsToInput(s.expected_amount) : '', placeholder: 'Optional' });
  const freq = h('select', { class: 'input' }, Object.entries(FREQ_LABELS).map(([k, v]) => h('option', { value: k, selected: (s.frequency || 'none') === k }, v)));
  const interval = input({ type: 'number', min: 1, max: 365, value: s.interval || 1 });
  const start = input({ type: 'date', value: s.start_date || '' });
  const acc = h('select', { class: 'input' }, accountOptions(s.account_id, { blank: 'Choose…' }));
  const cat = h('select', { class: 'input' }, categoryOptions('income', s.category_id, { blank: 'Choose…' }));
  const mode = h('select', { class: 'input' }, [['remind', 'Remind me (I confirm each one)'], ['auto', 'Record automatically on the date'], ['off', 'Off']].map(([k, v]) => h('option', { value: k, selected: (s.mode || 'remind') === k }, v)));
  const intervalRow = field('Every how many days', interval);
  const sync = () => { intervalRow.hidden = freq.value !== 'custom'; for (const el of [start, mode]) el.closest('.field').hidden = freq.value === 'none'; };
  freq.addEventListener('change', sync);
  const err = h('p', { class: 'form-error' });
  const save = async () => {
    const body = { name: name.value, expected_amount: amount.value || null, frequency: freq.value, interval: Number(interval.value) || 1, start_date: start.value || null, account_id: acc.value || null, category_id: cat.value || null, mode: mode.value };
    if (start.value) body.anchor_day = Number(start.value.slice(8, 10));
    try { const r = editing ? await api.put(`/api/income/${s.id}`, body) : await api.post('/api/income', body); m.close(); toast('Income source saved', { undo: r.batch }); changed(); }
    catch (e) { err.textContent = e.message; }
  };
  const m = modal({
    title: editing ? `Edit ${s.name}` : 'Add income source',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Name', name), field('Expected amount', amount), field('How often', freq), intervalRow,
      field('A date it arrives', start, 'Your last or next payday; the schedule repeats from this date'), field('Lands in account', acc), field('Category', cat), field('Reminders', mode)), err),
    foot: [editing ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Delete ${s.name}? Past income stays; it just loses its source link in reports.`, { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/income/${s.id}`); m.close(); toast('Moved to Trash', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: save }, 'Save')],
  });
  sync();
}
