/* global Terminal, FitAddon */
// Chat GUI over the harness adapter (ADR 0008) plus a terminal drawer of plain shells.
// Agent output is untrusted: it only ever goes into textContent, never innerHTML.
const $ = (id) => document.getElementById(id);
const STATE_LABEL = { new: 'new', working: 'working', waiting: 'waiting on you', done: 'done' };
const TOOL_LABEL = { pending: 'preparing', called: 'requested', asking: 'needs approval', running: 'running', done: 'done', failed: 'failed', denied: 'denied' };

let providers = [];
const chats = new Map(); // sessionId -> { info, item, pane, texts: Map, tools: Map, ended }
let active = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// --- unlock + provider/model pickers ---
async function init() {
  const info = await window.fs.info();
  $('root').textContent = `Stick: ${info.root} (${info.platform}-${info.arch})`;
  const creating = !info.hasSecrets;
  if (creating) {
    $('unlock-intro').textContent = 'First run on this stick. Choose a passphrase (8+ characters). It encrypts the API keys you add next, and you type it each time you start FieldStick.';
    $('pass2').classList.remove('hidden');
    $('unlock-btn').textContent = 'Create';
  }
  $('unlock-form').onsubmit = async (e) => {
    e.preventDefault();
    const pass = $('pass').value;
    if (creating && pass !== $('pass2').value) { $('unlock-msg').textContent = 'The passphrases differ.'; return; }
    const r = creating ? await window.fs.keys.create(pass) : await window.fs.unlock(pass);
    $('pass').value = ''; $('pass2').value = '';
    if (!r.ok) { $('unlock-msg').textContent = `${creating ? 'Could not create' : 'Unlock failed'}: ${r.error}`; return; }
    $('unlock').classList.add('hidden');
    $('main').classList.remove('hidden');
    await loadProviders();
    const k = await window.fs.keys.list();
    if (k.ok && k.value.length && !k.value.some((x) => x.set)) await openKeys(); // nothing usable yet
  };
}

// --- API keys panel (ADR 0017). Values go to main once; only "set / not set" ever comes back. ---
async function openKeys() {
  $('keys').classList.remove('hidden');
  $('keys-msg').textContent = '';
  await renderKeys();
}

async function renderKeys() {
  const r = await window.fs.keys.list();
  if (!r.ok) { $('keys-msg').textContent = r.error; return; }
  if (!r.value.length) { $('key-list').replaceChildren(el('p', 'muted', 'No provider in config/providers.json needs a key.')); return; }
  $('key-list').replaceChildren(...r.value.map(keyRow));
}

function keyRow({ keyRef, providers: names, set }) {
  const row = el('div', 'key-row');
  row.dataset.set = String(set);
  row.dataset.ref = keyRef;
  const head = el('div', 'key-head');
  head.append(el('span', 'key-name', names.join(', ')), el('span', 'key-state', set ? 'saved' : 'no key'));
  const form = el('form');
  const input = el('input');
  input.type = 'password';
  input.placeholder = set ? 'Paste a new key to replace it' : 'Paste the API key';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const saveBtn = el('button', null, set ? 'Replace' : 'Save');
  saveBtn.type = 'submit';
  form.append(input, saveBtn);
  if (set) {
    const rm = el('button', null, 'Remove');
    rm.type = 'button';
    rm.onclick = () => change(window.fs.keys.remove(keyRef), `Removed the key for ${names.join(', ')}.`, keyRef);
    form.append(rm);
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const value = input.value;
    input.value = '';
    change(window.fs.keys.set(keyRef, value), `Saved the key for ${names.join(', ')}. New chats use it.`, keyRef);
  };
  row.append(head, form);
  return row;
}

async function change(pending, okText, keyRef) {
  const r = await pending;
  $('keys-msg').textContent = r.ok ? okText : `Not saved: ${r.error}`;
  if (r.ok) {
    // Open chats keep the key they started with; say so where it matters.
    for (const c of chats.values()) {
      if (c.ended || providers.find((p) => p.id === c.info.providerId)?.keyRef !== keyRef) continue;
      append(c, el('div', 'msg notice', 'The API key for this provider changed. This chat still uses the old key: start a New chat to use the new one.'));
    }
  }
  await renderKeys();
  // Refresh the "(no key)" labels without losing the user's provider and model choice.
  const keep = $('provider').value, model = $('model').value;
  await loadProviders();
  if (providers.some((p) => p.id === keep)) { $('provider').value = keep; onProvider(); $('model').value = model; }
}

$('keys-btn').onclick = openKeys;
$('keys-close').onclick = () => $('keys').classList.add('hidden');

async function loadProviders() {
  providers = await window.fs.providers();
  const sel = $('provider');
  sel.replaceChildren(...providers.map((p) => { const o = el('option', null, `${p.name}${p.hasKey ? '' : ' (no key)'}`); o.value = p.id; return o; }));
  sel.onchange = onProvider;
  onProvider();
  if (!providers.length) $('status').textContent = 'No providers in config/providers.json.';
}

const current = () => providers.find((p) => p.id === $('provider').value);

function setModels(list, preferred) {
  $('models').replaceChildren(...list.map((m) => { const o = el('option'); o.value = m; return o; }));
  $('model').value = preferred ?? list[0] ?? '';
}

function onProvider() {
  const p = current();
  if (!p) return;
  setModels(p.models, p.defaultModel);
  $('refresh').disabled = !p.listModels; // some endpoints (Kimi Code) publish no model list
  $('refresh').title = p.listModels ? 'Fetch the model list from the endpoint' : `${p.name} has no model list; pick one below or type its ID`;
  $('status').textContent = `${p.format} · ${p.baseUrl}`;
}

$('refresh').onclick = async () => {
  const p = current(); if (!p) return;
  $('status').textContent = 'Fetching models…';
  const r = await window.fs.fetchModels(p.id);
  if (!r.ok) { $('status').textContent = `Model list failed: ${r.error}`; return; }
  setModels([...new Set([...r.models, ...p.models])], $('model').value || p.defaultModel);
  $('status').textContent = `${r.models.length} models from ${p.baseUrl}`;
};

// --- chat sessions ---
$('new-chat').onclick = async () => {
  const p = current(); if (!p) return;
  $('new-chat').disabled = true;
  $('status').textContent = 'Starting opencode…';
  const r = await window.fs.chat.start({ providerId: p.id, model: $('model').value.trim() });
  $('new-chat').disabled = false;
  if (!r.ok) { $('status').textContent = `Could not start: ${r.error}`; return; }
  $('status').textContent = `${p.format} · ${p.baseUrl}`;
  addChat(r.value);
  select(r.value.id);
  $('prompt').focus();
};

function addChat(info) {
  const item = el('div', 'session');
  item.dataset.id = info.id;
  const x = el('button', 'close', '×');
  x.title = 'Close chat (stops it and deletes its history)';
  x.onclick = (e) => { e.stopPropagation(); closeChat(info.id); };
  item.append(el('span', 'title', info.title), el('span', 'state'), x);
  item.onclick = () => select(info.id);
  $('sessions').prepend(item);
  const pane = el('div', 'pane hidden');
  $('messages').append(pane);
  chats.set(info.id, { info, item, pane, texts: new Map(), tools: new Map(), ended: false });
  setState(info.id, info.state);
}

async function closeChat(id) {
  const c = chats.get(id); if (!c) return;
  const busy = !c.ended && (c.info.state === 'working' || c.info.state === 'waiting');
  if (busy && !confirm('This chat is still running. Stop it and delete its history?')) return;
  const r = await window.fs.chat.close(id);
  if (!r.ok) { append(c, el('div', 'msg error', `Could not close: ${r.error}`)); return; }
  chats.delete(id);
  c.item.remove();
  c.pane.remove();
  if (active === id) {
    active = null;
    const next = [...chats.keys()].pop(); // the newest remaining chat (top of the sidebar)
    if (next) select(next); else { $('empty').classList.remove('hidden'); updateComposer(); }
  }
}

function select(id) {
  active = id;
  $('empty').classList.add('hidden');
  for (const [cid, c] of chats) { c.pane.classList.toggle('hidden', cid !== id); c.item.classList.toggle('active', cid === id); }
  updateComposer();
}

function setState(id, state) {
  const c = chats.get(id); if (!c) return;
  c.info.state = state;
  c.item.dataset.state = state;
  c.item.querySelector('.state').textContent = STATE_LABEL[state] ?? state;
  if (id === active) updateComposer();
}

function updateComposer() {
  const c = chats.get(active);
  const live = Boolean(c && !c.ended);
  $('prompt').disabled = !live;
  $('send').disabled = !live || c.info.state === 'working' || c.info.state === 'waiting';
  $('stop').disabled = !live || !(c.info.state === 'working' || c.info.state === 'waiting');
}

function append(c, node) {
  c.pane.append(node);
  if (c.pane === document.querySelector('.pane:not(.hidden)')) $('messages').scrollTop = $('messages').scrollHeight;
}

$('composer').onsubmit = async (e) => {
  e.preventDefault();
  const c = chats.get(active);
  const text = $('prompt').value.trim();
  if (!c || !text) return;
  $('prompt').value = '';
  append(c, el('div', 'msg user', text));
  setState(active, 'working');
  const r = await window.fs.chat.prompt(active, text);
  if (!r.ok) { append(c, el('div', 'msg error', r.error)); setState(active, 'done'); }
};
$('prompt').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); } };
$('stop').onclick = () => { if (active) window.fs.chat.abort(active); };

function toolCard(c, ev) {
  let card = c.tools.get(ev.toolId);
  if (!card) {
    card = el('div', 'tool-card');
    card.dataset.toolId = ev.toolId;
    const head = el('div', 'tool-head');
    head.append(el('span', 'tool-name'), el('span', 'tool-status'));
    const actions = el('div', 'tool-actions');
    const approve = el('button', 'approve', 'Approve');
    const deny = el('button', 'deny', 'Deny');
    approve.onclick = () => decide(c, card, 'approve');
    deny.onclick = () => decide(c, card, 'deny');
    actions.append(approve, deny);
    card.append(head, el('pre', 'tool-args'), actions, el('pre', 'tool-output'));
    c.tools.set(ev.toolId, card);
    append(c, card);
  }
  return card;
}

async function decide(c, card, verdict) {
  const permissionId = card.dataset.permissionId;
  if (!permissionId) return;
  for (const b of card.querySelectorAll('.tool-actions button')) b.disabled = true;
  const r = await window.fs.chat[verdict](c.info.id, permissionId);
  if (!r.ok) { for (const b of card.querySelectorAll('.tool-actions button')) b.disabled = false; append(c, el('div', 'msg error', r.error)); }
}

function renderTool(c, ev) {
  const card = toolCard(c, ev);
  card.dataset.status = ev.status;
  // While asking, show what the approval covers (the permission's action and resources), not only the
  // tool's input: one tool call can ask for a different action than its name suggests.
  const asking = ev.status === 'asking' && ev.action;
  const name = ev.name ?? 'tool';
  card.querySelector('.tool-name').textContent = !asking ? name : ev.action === name ? name : `${ev.action} (${name})`;
  card.querySelector('.tool-status').textContent = TOOL_LABEL[ev.status] ?? ev.status;
  const args = asking ? { action: ev.action, resources: ev.resources ?? [], ...(ev.input ? { input: ev.input } : {}) }
    : ev.input ?? (ev.resources ? { [ev.action ?? 'resources']: ev.resources } : undefined);
  if (args) card.querySelector('.tool-args').textContent = JSON.stringify(args, null, 2);
  if (ev.status === 'asking' && ev.permissionId) {
    card.dataset.permissionId = ev.permissionId;
    for (const b of card.querySelectorAll('.tool-actions button')) b.disabled = false;
  } else {
    delete card.dataset.permissionId;
  }
  const out = ev.output ?? ev.error;
  if (out) card.querySelector('.tool-output').textContent = out;
}

window.fs.chat.onEvent((ev) => {
  const c = chats.get(ev.sessionId); if (!c) return;
  switch (ev.kind) {
    case 'state': setState(ev.sessionId, ev.state); break;
    case 'title': c.info.title = ev.title; c.item.querySelector('.title').textContent = ev.title; break;
    case 'text':
    case 'text-end': {
      let m = c.texts.get(ev.messageId);
      if (!m) { m = el('div', 'msg assistant'); c.texts.set(ev.messageId, m); append(c, m); }
      if (ev.kind === 'text') m.textContent += ev.delta; else m.textContent = ev.text;
      break;
    }
    case 'tool': renderTool(c, ev); break;
    case 'error': append(c, el('div', 'msg error', ev.message)); break;
    case 'exit': c.ended = true; append(c, el('div', 'msg error', ev.message)); updateComposer(); break;
    default: break;
  }
});

// --- terminal drawer: plain shells (the existing PTY IPC) ---
const shells = new Map(); // id -> { term, fit, el, tab }
let activeShell = null;

$('term-toggle').onclick = () => {
  const open = $('drawer').classList.toggle('hidden') === false;
  if (open && !shells.size) newShell(); else if (open) fitShell();
};
$('new-shell').onclick = () => newShell();

async function newShell() {
  const term = new Terminal({ fontFamily: '"FieldStick Mono", Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true,
    theme: { background: '#14161a', foreground: '#e6e6e6' } });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const box = el('div', 'term');
  $('terms').append(box);
  term.open(box);
  fit.fit();
  const r = await window.fs.pty.start({ cols: term.cols, rows: term.rows });
  if (!r.ok) { box.remove(); term.dispose(); return; }
  const tab = el('div', 'tab');
  const x = el('span', 'x', '×');
  tab.append(el('span', null, 'shell'), x);
  tab.onclick = () => activateShell(r.id);
  x.onclick = (e) => { e.stopPropagation(); closeShell(r.id); };
  $('tabs').insertBefore(tab, $('new-shell'));
  term.onData((d) => window.fs.pty.write(r.id, d));
  term.onResize(({ cols, rows }) => window.fs.pty.resize(r.id, cols, rows));
  shells.set(r.id, { term, fit, el: box, tab });
  activateShell(r.id);
}

function activateShell(id) {
  activeShell = id;
  for (const [sid, s] of shells) { const on = sid === id; s.el.classList.toggle('hidden', !on); s.tab.classList.toggle('active', on); }
  fitShell();
}

function fitShell() { const s = shells.get(activeShell); if (s) { s.fit.fit(); s.term.focus(); } }

function closeShell(id) {
  const s = shells.get(id); if (!s) return;
  window.fs.pty.kill(id); s.term.dispose(); s.el.remove(); s.tab.remove(); shells.delete(id);
  const next = [...shells.keys()].pop(); if (next) activateShell(next);
}

window.fs.pty.onData((id, d) => shells.get(id)?.term.write(d));
window.fs.pty.onExit((id) => shells.get(id)?.tab.classList.add('exited'));
window.addEventListener('resize', () => { if (!$('drawer').classList.contains('hidden')) fitShell(); });

init();
