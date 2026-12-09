// Chat command panel: every write shows a confirmation card first, then an Undo button.
import { api, download } from './api.js';
import { h, icon, store, toast, errorToast, changed } from './ui.js';

let panel, log, inputEl, shellEl;
const history = [];
let histPos = -1;

export function mountChat(shell) {
  shellEl = shell;
  inputEl = h('input', { class: 'input', placeholder: 'Ask or tell me something…', 'aria-label': 'Chat command', autocomplete: 'off', maxlength: 500 });
  log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite' });
  const form = h('form', { class: 'chat-input', onsubmit: (e) => { e.preventDefault(); send(inputEl.value); } }, inputEl, h('button', { class: 'btn primary icon-only', type: 'submit', 'aria-label': 'Send' }, icon('send')));
  panel = h('aside', { class: 'chat', 'aria-label': 'Chat commands', hidden: true },
    h('div', { class: 'chat-head' }, h('div', null, h('h2', null, 'Ask Monei'), h('div', { class: 'sub' }, 'Commands run on this computer')),
      h('button', { class: 'btn ghost sm icon-only', style: { marginLeft: 'auto' }, 'aria-label': 'Close chat', onclick: () => toggleChat(false) }, icon('x'))),
    log, form);
  shell.appendChild(panel);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && history.length) { e.preventDefault(); histPos = Math.max(0, (histPos < 0 ? history.length : histPos) - 1); inputEl.value = history[histPos]; }
    if (e.key === 'ArrowDown' && history.length && histPos >= 0) { e.preventDefault(); histPos = Math.min(history.length, histPos + 1); inputEl.value = history[histPos] || ''; }
  });
  bot({ kind: 'help', text: 'Add, ask or change things in plain words. For example:', examples: ['lunch 250 yesterday from GCash', 'how much allowance is left?', 'what did I spend on food this month?', 'set food budget 5000'] });
  // on narrow screens the panel covers the page, so it only opens when asked
  const open = store('chatOpen');
  if (window.innerWidth > 1279 && (open === null ? window.innerWidth >= 1440 : open)) toggleChat(true, false);
}

export function toggleChat(force, focus = true) {
  const open = force ?? panel.hidden;
  panel.hidden = !open;
  shellEl.classList.toggle('chat-open', open);
  if (window.innerWidth > 1279) store('chatOpen', open);
  if (open && focus) setTimeout(() => inputEl.focus(), 30);
}

function me(text) { log.appendChild(h('div', { class: 'msg me' }, text)); scroll(); }
function scroll() { log.scrollTop = log.scrollHeight; }

function bot(r) {
  let el;
  if (r.kind === 'confirm') el = confirmCard(r);
  else {
    el = h('div', { class: 'msg bot' }, h('div', null, r.text));
    if (r.table && r.table.length) el.appendChild(h('table', { class: 'mini' }, h('tbody', null, r.table.map(row => h('tr', null, row.map(c => h('td', null, c)))))));
    if (r.examples) el.appendChild(h('div', { class: 'examples' }, r.examples.map(x => h('button', { class: 'chip', type: 'button', onclick: () => { inputEl.value = x; inputEl.focus(); } }, x))));
    if (r.link) el.appendChild(h('div', { style: { marginTop: '8px' } }, h('a', { href: r.link }, 'Open', ' ', icon('arrow-up-right'))));
    if (r.kind === 'file') el.appendChild(h('div', { style: { marginTop: '8px' } }, h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { const n = await download(r.url); toast('Saved ' + n); } catch (e) { errorToast(e); } } }, icon('download'), 'Download ' + r.filename.split('.').pop().toUpperCase())));
  }
  log.appendChild(el); scroll();
}

function confirmCard(r) {
  const card = h('div', { class: 'confirm-card' });
  const foot = h('footer');
  const confirmBtn = h('button', { class: ['btn sm', r.danger ? 'danger solid' : 'primary'], type: 'button' }, r.danger ? 'Delete' : 'Confirm');
  const cancelBtn = h('button', { class: 'btn sm', type: 'button' }, 'Cancel');
  card.append(h('header', null, icon(r.danger ? 'trash-2' : 'check'), r.title),
    h('dl', null, r.rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
    r.warning ? h('div', { class: 'warnline' }, r.warning) : null, r.link ? h('div', { class: 'warnline neutral' }, h('a', { href: r.link }, 'Open the document to see every change')) : null, foot);
  foot.append(confirmBtn, cancelBtn);
  cancelBtn.onclick = () => { card.classList.add('cancelled'); foot.replaceChildren(h('span', { class: 'hint' }, 'Cancelled')); };
  confirmBtn.onclick = async () => {
    confirmBtn.disabled = true;
    try {
      const res = await api.post('/api/chat/execute', { action: r.action });
      card.classList.add('done');
      foot.replaceChildren(h('span', { class: 'sec', style: { flex: '1' } }, res.text, res.link ? [' ', h('a', { href: res.link }, 'Open')] : null));
      if (res.batch) {
        const undo = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          undo.disabled = true;
          try { await api.post('/api/undo', { batch: res.batch }); foot.replaceChildren(h('span', { class: 'hint' }, 'Undone')); card.classList.remove('done'); changed(); }
          catch (e) { errorToast(e); undo.disabled = false; }
        } }, icon('undo-2'), 'Undo');
        foot.appendChild(undo);
      }
      changed();
    } catch (e) { confirmBtn.disabled = false; errorToast(e); }
  };
  setTimeout(() => confirmBtn.focus(), 30);
  return card;
}

async function send(text) {
  text = text.trim();
  if (!text) return;
  history.push(text); histPos = -1;
  inputEl.value = '';
  me(text);
  try { bot(await api.post('/api/chat', { text })); }
  catch (e) { bot({ kind: 'answer', text: e.message }); }
}
