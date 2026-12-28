const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'orm.token', CONV_KEY = 'orm.convs', CUR_KEY = 'orm.cur', MODEL_KEY = 'orm.model';
let token = localStorage.getItem(TOKEN_KEY) || '', models = [];
let convs = JSON.parse(localStorage.getItem(CONV_KEY) || '[]');
let curId = localStorage.getItem(CUR_KEY), model = localStorage.getItem(MODEL_KEY) || '';
let abort = null, streaming = false, afterToken = null, sheetMode = '';
let streamSeq = 0, activeStream = 0;
const TAURI = !!(window.__TAURI__ && window.__TAURI__.core);
const invoke = TAURI ? window.__TAURI__.core.invoke : null;
const chatEl = $('#chat'), input = $('#input'), sendBtn = $('#send'), sheet = $('#sheet');
const hdr = () => ({ 'X-Access-Token': token });
function save() {
  localStorage.setItem(CONV_KEY, JSON.stringify(convs));
  if (curId) localStorage.setItem(CUR_KEY, curId);
  if (model) localStorage.setItem(MODEL_KEY, model);
}
function cur() {
  let c = convs.find((c) => c.id === curId);
  if (!c) { c = { id: Date.now().toString(36), messages: [] }; convs.unshift(c); curId = c.id; save(); }
  return c;
}

// ---- rendering ----
function bubbleEl(m) {
  const d = document.createElement('div');
  d.className = 'msg ' + m.role;
  if (m.role === 'assistant') {
    const det = document.createElement('details');
    det.className = 'reason';
    det.innerHTML = '<summary>Reasoning</summary><div class="reason-text"></div>';
    const body = div('content'), meta = div('meta');
    d.append(det, body, meta);
  } else {
    d.textContent = m.content;
  }
  paint(d, m);
  return d;
}
function paint(d, m) {
  if (m.role !== 'assistant') { d.textContent = m.content; return; }
  d.querySelector('.reason').hidden = !m.reasoning;
  d.querySelector('.reason-text').textContent = m.reasoning || '';
  d.querySelector('.content').textContent = m.content;
  const u = m.usage || {};
  const parts = [m.model];
  if (u.total_tokens != null) parts.push(u.total_tokens + ' tok');
  if (u.cost != null) parts.push('$' + Number(u.cost).toFixed(4));
  d.querySelector('.meta').textContent = parts.filter(Boolean).join(' · ');
}
function scrollDown() { chatEl.scrollTop = chatEl.scrollHeight; }
function render() {
  chatEl.innerHTML = '';
  for (const m of cur().messages) chatEl.append(bubbleEl(m));
  scrollDown();
}

// ---- header ----
function setModelLabel() {
  const m = models.find((x) => x.id === model);
  $('#modelBtn').textContent = (m ? m.name : model || 'Choose model') + ' ▾';
}
function renderCredit(k) {
  const chip = $('#credit');
  chip.textContent = '$' + Number(k.usage_daily || 0).toFixed(2) + ' today';
  const lim = k.limit != null && k.limit_remaining != null;
  chip.title = lim ? `$${Number(k.limit_remaining).toFixed(2)} left of $${Number(k.limit).toFixed(2)}` : 'no spend limit';
  chip.hidden = false;
}
function isAuthError(e) {
  return /no API key|unauthorized|401|user not found|invalid.*key/i.test(String((e && e.message) || e));
}
async function refreshKey() {
  if (TAURI) {
    try { renderCredit(await invoke('key_info')); } catch {}
    return;
  }
  const r = await fetch('/api/key', { headers: hdr() });
  if (r.ok) renderCredit(await r.json());
}
async function loadMeta() {
  if (TAURI) {
    if (!(await invoke('has_key').catch(() => false))) return showToken(loadMeta);
    try {
      const [ms, k] = await Promise.all([invoke('models'), invoke('key_info')]);
      models = ms || [];
      if (!model || !models.some((m) => m.id === model)) { model = models[0] ? models[0].id : ''; save(); }
      setModelLabel();
      renderCredit(k);
    } catch (e) {
      if (isAuthError(e)) showToken(loadMeta);
    }
    return;
  }
  const [mr, kr] = await Promise.all([fetch('/api/models', { headers: hdr() }), fetch('/api/key', { headers: hdr() })]);
  if (mr.status === 401 || kr.status === 401) return showToken(loadMeta);
  if (!mr.ok) return;
  models = await mr.json();
  if (!model || !models.some((m) => m.id === model)) { model = models[0] ? models[0].id : ''; save(); }
  setModelLabel();
  if (kr.ok) renderCredit(await kr.json());
}

// ---- token screen ----
function applyMode() {
  if (!TAURI) return;
  $('#tokenTitle').textContent = 'OpenRouter API key';
  $('#tokenHint').textContent = 'Stored on this device. Create a key at openrouter.ai/keys.';
  $('#tokenInput').placeholder = 'sk-or-…';
}
function showToken(retry) {
  if (retry) afterToken = retry;
  $('#tokenScreen').hidden = false;
  $('#tokenInput').value = '';
  $('#tokenInput').focus();
}
$('#tokenForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('#tokenInput').value.trim();
  if (!t) return;
  if (TAURI) {
    try { await invoke('save_key', { key: t }); }
    catch (err) { $('#tokenHint').textContent = String(err); return; }
  } else {
    token = t;
    localStorage.setItem(TOKEN_KEY, t);
  }
  $('#tokenScreen').hidden = true;
  $('#tokenInput').value = '';
  const retry = afterToken;
  afterToken = null;
  if (retry) retry();
});

// ---- model + conversation sheets ----
function ctxLabel(n) { return n ? (n >= 1000 ? Math.round(n / 1000) + 'k' : String(n)) : ''; }
function priceLabel(m) {
  if (!m.prompt && !m.completion) return 'free';
  const p = '$' + (m.prompt * 1e6).toFixed(2), c = '$' + (m.completion * 1e6).toFixed(2);
  return p + ' in / ' + c + ' out per 1M';
}
function div(cls, text) {
  const d = document.createElement('div');
  d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}
function openSheet(title, mode) {
  sheetMode = mode;
  $('#sheetTitle').textContent = title;
  $('#search').hidden = mode !== 'models';
  $('#search').value = '';
  fillSheet();
  if (!sheet.open) sheet.showModal();
}
function fillSheet() {
  const body = $('#sheetBody');
  body.innerHTML = '';
  if (sheetMode === 'models') {
    const q = $('#search').value.toLowerCase();
    for (const m of models) {
      if (q && !((m.name || '') + ' ' + m.id).toLowerCase().includes(q)) continue;
      const b = document.createElement('button');
      b.className = 'row' + (m.id === model ? ' selected' : '');
      const top = document.createElement('div');
      top.className = 'row-top';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = m.name || m.id;
      const ctx = document.createElement('span');
      ctx.className = 'ctx';
      ctx.textContent = ctxLabel(m.context_length);
      top.append(name, ctx);
      const badges = document.createElement('div');
      badges.className = 'badges';
      for (const md of m.input_modalities || []) {
        const s = document.createElement('span');
        s.className = 'badge';
        s.textContent = md;
        badges.append(s);
      }
      b.append(top, div('row-sub', m.id), div('row-sub', priceLabel(m)), badges);
      b.onclick = () => { model = m.id; save(); setModelLabel(); sheet.close(); };
      body.append(b);
    }
  } else {
    const n = document.createElement('button');
    n.className = 'row';
    n.textContent = '+ New chat';
    n.onclick = newChat;
    body.append(n);
    if (TAURI) {
      const k = document.createElement('button');
      k.className = 'row';
      k.textContent = 'Change API key';
      k.onclick = () => { sheet.close(); showToken(loadMeta); };
      body.append(k);
    }
    for (const c of convs) {
      const b = document.createElement('button');
      b.className = 'row' + (c.id === curId ? ' selected' : '');
      const first = c.messages.find((m) => m.role === 'user');
      const title = ((first && first.content) || '').slice(0, 60) || 'Empty chat';
      b.append(div('name', title), div('row-sub', c.messages.length + ' messages'));
      b.onclick = () => { curId = c.id; save(); render(); sheet.close(); };
      body.append(b);
    }
  }
}
function newChat() {
  const c = { id: Date.now().toString(36), messages: [] };
  convs.unshift(c);
  curId = c.id;
  save();
  render();
  sheet.close();
}
$('#sheetClose').onclick = () => sheet.close();
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
$('#search').addEventListener('input', fillSheet);
$('#modelBtn').onclick = () => openSheet('Models', 'models');
$('#chatsBtn').onclick = () => openSheet('Chats', 'chats');

// ---- chat ----
async function errorText(res) {
  try {
    const j = await res.json();
    return (j && j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || 'HTTP ' + res.status;
  } catch {
    return 'HTTP ' + res.status;
  }
}
function applyDelta(msg, node, content, reasoning) {
  if (reasoning) { msg.reasoning += reasoning; paint(node, msg); }
  if (content) { msg.content += content; paint(node, msg); }
  scrollDown();
}
function applyFinish(msg, node, usage) {
  if (usage) { msg.usage = usage; paint(node, msg); }
}
function setStreaming(on) {
  streaming = on;
  sendBtn.textContent = on ? 'Stop' : 'Send';
  sendBtn.classList.toggle('stop', on);
}
async function send() {
  if (streaming) return;
  const text = input.value.trim();
  if (!text) return;
  if (!model) { openSheet('Models', 'models'); return; }
  input.value = '';
  autoGrow();
  const c = cur();
  c.messages.push({ role: 'user', content: text });
  const payload = c.messages
    .filter((m) => m.role !== 'error')
    .map((m) => ({ role: m.role, content: m.content }));
  const msg = { role: 'assistant', content: '', reasoning: '', model };
  c.messages.push(msg);
  const node = bubbleEl(msg);
  chatEl.append(node);
  scrollDown();
  save();
  abort = TAURI ? null : new AbortController();
  setStreaming(true);
  let failed = false;
  try {
    if (TAURI) {
      activeStream = ++streamSeq;
      let streamErr = null;
      const ch = new window.__TAURI__.core.Channel();
      ch.onmessage = (ev) => {
        if (ev.type === 'delta') applyDelta(msg, node, ev.content, ev.reasoning);
        else if (ev.type === 'finish') applyFinish(msg, node, ev.usage);
        else if (ev.type === 'error') streamErr = streamErr || new Error(ev.message || 'stream error');
      };
      await invoke('chat', { model, messages: payload, streamId: activeStream, onEvent: ch });
      if (streamErr) throw streamErr;
    } else {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...hdr() },
        body: JSON.stringify({ model, messages: payload }),
        signal: abort.signal,
      });
      if (res.status === 401) { const err = new Error('unauthorized'); err.unauthorized = true; throw err; }
      if (!res.ok) throw new Error(await errorText(res));
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const p = line.slice(5).trim();
          if (!p || p === '[DONE]') continue;
          let ev;
          try { ev = JSON.parse(p); } catch { continue; }
          if (ev.error) throw new Error(ev.error.message || 'stream error');
          const d = (ev.choices && ev.choices[0] && ev.choices[0].delta) || {};
          applyDelta(msg, node, d.content, d.reasoning);
          if (ev.usage) applyFinish(msg, node, ev.usage);
        }
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      // user pressed Stop: keep the partial answer
    } else if (e.unauthorized || (TAURI && isAuthError(e))) {
      failed = true;
      c.messages.pop();
      c.messages.pop();
      save();
      render();
      input.value = text;
      showToken(send);
    } else {
      failed = true;
      c.messages.pop();
      c.messages.push({ role: 'error', content: (e && e.message) || String(e) || 'request failed' });
      save();
      render();
    }
  } finally {
    abort = null;
    setStreaming(false);
    if (!failed) {
      if (!msg.content && !msg.reasoning) msg.content = '(no content)';
      save();
      render();
      refreshKey();
    }
    input.focus();
  }
}
function autoGrow() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
sendBtn.onclick = () => {
  if (!streaming) return send();
  if (TAURI) invoke('cancel_chat', { streamId: activeStream });
  else if (abort) abort.abort();
};
input.addEventListener('input', autoGrow);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches) {
    e.preventDefault();
    send();
  }
});

// ---- init ----
render();
setModelLabel();
applyMode();
if (TAURI) {
  invoke('has_key').then((has) => { if (has) loadMeta(); else showToken(loadMeta); }, () => showToken(loadMeta));
} else if (token) loadMeta(); else showToken(loadMeta);
