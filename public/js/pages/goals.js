import { api } from '../api.js';
import { h, icon, state, money, fmtDate, empty, modal, field, input, toast, errorToast, changed, confirmDialog, centsToInput, accountOptions, progressBar, pct, today } from '../ui.js';

export async function render(view) {
  let alive = true;
  const load = async () => {
    const goals = await api.get('/api/goals');
    if (!alive) return;
    const head = h('div', { class: 'page-head' }, h('div', { class: 'title' }, h('h2', null, 'Goals'), h('p', null, 'Save toward something specific. Track it with contributions, or link a savings account.')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => goalForm() }, icon('plus'), 'Add goal')));
    if (!goals.length) { view.replaceChildren(head, empty({ title: 'No goals yet', text: 'A new phone, tuition, an emergency fund. Set a target and an optional date, and Monei shows how much to set aside each month.', actions: [h('button', { class: 'btn primary', onclick: () => goalForm() }, 'Add a goal')] })); return; }
    view.replaceChildren(head, h('div', { class: 'grid cols-3' }, goals.map(g => h('div', { class: 'card stack', style: { gap: '12px' } },
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } }, h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { style: { fontWeight: 500 } }, g.name), h('div', { class: 'hint' }, g.target_date ? `By ${fmtDate(g.target_date, 'long')}` : 'No deadline', g.linked_account_name ? ` · tracks ${g.linked_account_name}` : '')),
        g.pct >= 1 ? h('span', { class: 'badge pos' }, 'Reached') : null, h('button', { class: 'btn ghost sm icon-only', 'aria-label': `Edit ${g.name}`, onclick: () => goalForm(g) }, icon('pencil'))),
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'flex-end' } }, h('span', { class: 'money', style: { fontSize: '24px' } }, money(g.saved)), h('span', { class: 'money sec' }, 'of ' + money(g.target))),
      progressBar(g.pct, { warnAt: 2 }),
      h('div', { class: 'row hint', style: { justifyContent: 'space-between' } }, h('span', null, `${pct(g.pct)} · ${money(g.remaining)} to go`, g.monthly_needed ? ` · ${money(g.monthly_needed)}/month` : ''),
        g.account_id ? null : h('button', { class: 'btn sm', onclick: () => contribForm(g) }, icon('plus'), 'Add money'))))));
  };
  await load();
  const onRefresh = () => load().catch(errorToast);
  window.addEventListener('monei:refresh', onRefresh);
  return () => { alive = false; window.removeEventListener('monei:refresh', onRefresh); };
}

function goalForm(g = {}) {
  const editing = !!g.id;
  const name = input({ value: g.name || '', maxlength: 80, placeholder: 'e.g. Emergency fund' });
  const target = input({ inputmode: 'decimal', money: true, value: g.target ? centsToInput(g.target) : '' });
  const date = input({ type: 'date', value: g.target_date || '' });
  const acc = h('select', { class: 'input' }, accountOptions(g.account_id, { blank: 'No, I will add contributions' }));
  const err = h('p', { class: 'form-error' });
  const m = modal({ title: editing ? `Edit ${g.name}` : 'Add goal',
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Name', name), field('Target amount', target), field('Target date', date), field('Track an account balance', acc, 'Progress follows that account\'s balance')), err),
    foot: [editing ? h('button', { class: 'btn danger left', onclick: async () => {
      if (!(await confirmDialog(`Delete ${g.name}?`, { confirm: 'Delete', danger: true }))) return;
      try { const r = await api.del(`/api/goals/${g.id}`); m.close(); toast('Goal moved to Trash', { undo: r.batch }); changed(); } catch (e) { errorToast(e); }
    } }, icon('trash-2'), 'Delete') : null, h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      const b = { name: name.value, target: target.value, target_date: date.value || null, account_id: acc.value || null };
      try { const r = editing ? await api.put(`/api/goals/${g.id}`, b) : await api.post('/api/goals', b); m.close(); toast('Goal saved', { undo: r.batch }); changed(); } catch (e) { err.textContent = e.message; }
    } }, 'Save')] });
}

async function contribForm(g) {
  const amount = input({ inputmode: 'decimal', money: true });
  const date = input({ type: 'date', value: today() });
  const notes = input({});
  const withdraw = h('input', { type: 'checkbox' });
  const err = h('p', { class: 'form-error' });
  const list = h('div', { class: 'list' });
  try {
    const cs = await api.get(`/api/goals/${g.id}/contributions`);
    list.replaceChildren(...cs.slice(0, 8).map(c => h('div', { class: 'list-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, fmtDate(c.date, 'long')), c.notes ? h('div', { class: 'meta' }, c.notes) : null),
      h('span', { class: ['amount', c.amount < 0 ? 'neg' : ''] }, money(c.amount, { sign: true })),
      h('button', { class: 'btn ghost sm icon-only', 'aria-label': 'Delete contribution', onclick: async () => { try { const r = await api.del(`/api/goal-contributions/${c.id}`); m.close(); toast('Removed', { undo: r.batch }); changed(); } catch (e) { errorToast(e); } } }, icon('x')))));
  } catch { /* ignore */ }
  const m = modal({ title: `Add money to ${g.name}`,
    body: h('div', { class: 'stack' }, h('div', { class: 'grid-form' }, field('Amount', amount), field('Date', date), field('Note', notes, null, 'full')), h('label', { class: 'check' }, withdraw, 'This is a withdrawal'), err,
      list.children.length ? h('div', null, h('h3', { class: 'section-title' }, 'Recent'), list) : null),
    foot: [h('button', { class: 'btn', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn primary', onclick: async () => {
      let a = amount.value.trim(); if (withdraw.checked && a && !a.startsWith('-')) a = '-' + a;
      try { const r = await api.post(`/api/goals/${g.id}/contributions`, { amount: a, date: date.value, notes: notes.value }); m.close(); toast('Saved', { undo: r.batch }); changed(); } catch (e) { err.textContent = e.message; }
    } }, 'Save')] });
}
