/* global Terminal, FitAddon */
const $ = (id) => document.getElementById(id);
const tabs = new Map(); // id -> { term, fit, el, tab }
let providers = [];
let active = null;

async function init() {
  const info = await window.fs.info();
  $('root').textContent = `Stick: ${info.root} (${info.platform}-${info.arch})`;
  if (!info.hasSecrets) $('unlock-msg').textContent = 'No secrets/keys.age on this stick. Unlock with an empty passphrase to use shell only.';
  $('unlock-form').onsubmit = async (e) => {
    e.preventDefault();
    const r = await window.fs.unlock($('pass').value);
    $('pass').value = '';
    if (!r.ok) { $('unlock-msg').textContent = `Unlock failed: ${r.error}`; return; }
    $('unlock').classList.add('hidden');
    $('main').classList.remove('hidden');
    await loadProviders();
  };
}

async function loadProviders() {
  providers = await window.fs.providers();
  const sel = $('provider');
  sel.innerHTML = providers.map((p) => `<option value="${p.id}">${p.name}${p.hasKey ? '' : ' (no key)'}</option>`).join('');
  sel.onchange = onProvider;
  onProvider();
  if (!providers.length) setHarness(['shell']);
}

function current() { return providers.find((p) => p.id === $('provider').value); }

function setModels(list, preferred) {
  $('models').innerHTML = list.map((m) => `<option value="${m}">`).join('');
  $('model').value = preferred ?? list[0] ?? '';
}

function setHarness(list) {
  $('harness').innerHTML = [...list, 'shell'].filter((v, i, a) => a.indexOf(v) === i)
    .map((h) => `<option value="${h}">${{ claude: 'Claude Code', opencode: 'opencode', shell: 'Shell only' }[h]}</option>`).join('');
}

function onProvider() {
  const p = current();
  if (!p) return;
  setModels(p.models, p.defaultModel);
  setHarness(p.harnesses);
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

$('new').onclick = async () => {
  const p = current();
  const harness = $('harness').value;
  const term = new Terminal({ fontFamily: '"FieldStick Mono", Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true,
    theme: { background: '#14161a', foreground: '#e6e6e6' } });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const el = document.createElement('div');
  el.className = 'term';
  $('terms').appendChild(el);
  term.open(el);
  fit.fit();
  const r = await window.fs.start({ providerId: p?.id, model: $('model').value, harness, cols: term.cols, rows: term.rows });
  if (!r.ok) { el.remove(); term.dispose(); $('status').textContent = r.error; return; }
  const tab = document.createElement('div');
  tab.className = 'tab';
  tab.innerHTML = `<span>${harness === 'shell' ? 'shell' : `${p.name} · ${$('model').value}`}</span><span class="x">×</span>`;
  tab.onclick = () => activate(r.id);
  tab.querySelector('.x').onclick = (e) => { e.stopPropagation(); close(r.id); };
  $('tabs').appendChild(tab);
  term.onData((d) => window.fs.write(r.id, d));
  term.onResize(({ cols, rows }) => window.fs.resize(r.id, cols, rows));
  tabs.set(r.id, { term, fit, el, tab });
  activate(r.id);
};

function activate(id) {
  active = id;
  for (const [tid, t] of tabs) { const on = tid === id; t.el.classList.toggle('hidden', !on); t.tab.classList.toggle('active', on); }
  const t = tabs.get(id); if (t) { t.fit.fit(); t.term.focus(); }
}

function close(id) {
  const t = tabs.get(id); if (!t) return;
  window.fs.kill(id); t.term.dispose(); t.el.remove(); t.tab.remove(); tabs.delete(id);
  const next = [...tabs.keys()].pop(); if (next) activate(next);
}

window.fs.onData((id, d) => tabs.get(id)?.term.write(d));
window.fs.onExit((id) => tabs.get(id)?.tab.classList.add('exited'));
window.addEventListener('resize', () => { if (active) tabs.get(active)?.fit.fit(); });

init();
