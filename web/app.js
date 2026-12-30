const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'orm.token', CONV_KEY = 'orm.convs', CUR_KEY = 'orm.cur', MODEL_KEY = 'orm.model', LOG_KEY = 'orm.logs', FAVS_KEY = 'orm.favs', WEB_KEY = 'orm.websearch', CMP_KEY = 'orm.compareSecond';
const BUDGET_KEY = 'orm.budget', BUDGET_LEVEL_KEY = 'orm.budgetLevel', FREEQ_KEY = 'orm.freeq';
const SYS_KEY = 'orm.sys', PROMPTS_KEY = 'orm.prompts';
const MODELS_CACHE_KEY = 'orm.cache.models', KEY_CACHE_KEY = 'orm.cache.key';
const CREDITS_CACHE_KEY = 'orm.cache.credits', ACTIVITY_CACHE_KEY = 'orm.cache.activity';
const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_CACHE_TTL_MS = 5 * 60 * 1000;
const CREDITS_CACHE_TTL_MS = 5 * 60 * 1000;
// Built-in parameter presets applied to the current chat's c.params.
const PARAM_PRESETS = [
  { name: 'Reset', params: null },
  { name: 'Precise', params: { temperature: '0.2', top_p: '0.9' } },
  { name: 'Creative', params: { temperature: '1', top_p: '0.95' } },
  { name: 'Deep reasoning', params: { reasoning_effort: 'high' } },
];
const PARAM_FIELDS = [
  { key: 'temperature', label: 'Temperature', type: 'number', min: '0', max: '2', step: '0.1', placeholder: 'default' },
  { key: 'top_p', label: 'Top P', type: 'number', min: '0', max: '1', step: '0.05', placeholder: 'default' },
  { key: 'max_completion_tokens', label: 'Max completion tokens', type: 'number', min: '1', step: '1', placeholder: 'default' },
  { key: 'seed', label: 'Seed', type: 'number', step: '1', placeholder: 'random' },
];

let token = localStorage.getItem(TOKEN_KEY) || '', models = [];
let convs = StorageLib.safeParseArray(localStorage.getItem(CONV_KEY));
let logs = StorageLib.safeParseArray(localStorage.getItem(LOG_KEY));
let favs = StorageLib.safeParseArray(localStorage.getItem(FAVS_KEY));
let freeQuotaEvents = StorageLib.safeParseArray(localStorage.getItem(FREEQ_KEY)).map(Number).filter(Number.isFinite);
let sysProfiles = StorageLib.safeParseArray(localStorage.getItem(SYS_KEY));
let snippets = StorageLib.safeParseArray(localStorage.getItem(PROMPTS_KEY));
let editingSysId = null, snippetQuery = '', snippetDraft = null;
let pendingImages = [], pendingFiles = [], pendingGen = 0, imageInflight = 0, textFileInflight = 0;
let modelFilter = 'all', modelSort = 'name', chatSort = 'recent';
let curId = localStorage.getItem(CUR_KEY), model = localStorage.getItem(MODEL_KEY) || '';
let webSearch = localStorage.getItem(WEB_KEY) === '1';
let compareModel = localStorage.getItem(CMP_KEY) || '';
let mode = 'chat';
const CREATE_MODEL_KEYS = { image: 'orm.model.image', video: 'orm.model.video', audio: 'orm.model.audio' };
let createModels = { image: [], video: [], audio: [] };
let createSelected = {
  image: localStorage.getItem(CREATE_MODEL_KEYS.image) || '',
  video: localStorage.getItem(CREATE_MODEL_KEYS.video) || '',
  audio: localStorage.getItem(CREATE_MODEL_KEYS.audio) || '',
};
let createLoaded = { image: false, video: false, audio: true };
let createLoading = { image: false, video: false, audio: false };
let createError = { image: null, video: null, audio: null };
let createResults = [], createCardSeq = 0;
let createSeq = 0, createPollTimer = null, createRunning = false;
let streaming = false, afterToken = null, sheetMode = '';
let keyStored = !!token, backGuard = false, ignorePop = false;
let streamSeq = 0, activeStreamIds = [], abortControllers = [], cancelStream = null, activeLog = null;
let endpointModel = null;
const endpointCache = new Map();
let keyFetchedAt = 0, keyRetryAt = 0, keyAttempt = 0, keyInFlight = null;
const KEY_TTL_MS = 30000;
let activityDays = 30, activityModel = '', lastActivityRows = null, activityFetchedAt = null;
let activitySeq = 0, activityError = null, activityCachedAt = 0;
let modelsCachedAt = 0, keyCachedAt = 0;
const ACTIVITY_TTL_MS = 5 * 60 * 1000;
let orPresets = null, orPresetsLoading = false, orPresetsError = null;
let keysRows = null, keysSeq = 0;
let feedbackBusy = '';
{
  const cached = CacheLib.cacheGet(localStorage, ACTIVITY_CACHE_KEY, Date.now(), ACTIVITY_TTL_MS);
  if (cached && Array.isArray(cached.data)) {
    lastActivityRows = cached.data;
    activityFetchedAt = new Date(cached.fetchedAt);
  }
}
let meta = MetaLib.initialMeta(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
const TAURI = !!(window.__TAURI__ && window.__TAURI__.core);
const invoke = TAURI ? window.__TAURI__.core.invoke : null;
const chatEl = $('#chat'), input = $('#input'), sendBtn = $('#send'), sheet = $('#sheet'), webBtn = $('#webBtn');
const hdr = () => ({ 'X-Access-Token': token });
// Renderer-created links are https-only; always route them through the safe opener
// (Tauri opener plugin or window.open with noopener) instead of navigating in-app.
document.addEventListener('click', (e) => {
  const t = e.target;
  const a = t && typeof t.closest === 'function' ? t.closest('a[href]') : null;
  if (!a) return;
  e.preventDefault();
  const url = a.getAttribute('href');
  if (MDLib.safeUrl(url)) MDLib.openExternal(url);
});
let noticeTimer = null, noticeAction = null;
function hideNotice() {
  const el = $('#notice');
  clearTimeout(noticeTimer);
  noticeTimer = null;
  noticeAction = null;
  if (el) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('info');
  }
}
function notice(msg, action, kind) {
  const el = $('#notice');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('info', kind === 'info');
  noticeAction = action || null;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'notice-action';
    btn.textContent = action.label || 'Undo';
    btn.onclick = () => {
      const fn = action.onAction;
      hideNotice();
      if (typeof fn === 'function') fn();
    };
    el.append(' ', btn);
  }
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(hideNotice, 5000);
}
const QUOTA_MSG = 'Device storage is full — some data could not be saved.';
let liveTimer = null;
function announce(kind) {
  const el = $('#live');
  if (!el) return;
  const msg = A11yLib.liveMessage(kind);
  if (!msg) return;
  clearTimeout(liveTimer);
  el.textContent = '';
  liveTimer = setTimeout(() => { el.textContent = msg; }, 30);
}
function activateOnKey(el, fn) {
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    if (A11yLib.isActivationKey(e.key)) {
      e.preventDefault();
      fn(e);
    }
  });
}
function errNote(text) {
  const d = div('sheet-note err', text);
  d.setAttribute('role', 'alert');
  return d;
}
function save() {
  let quota = false;
  const onQuota = () => { quota = true; };
  let ok = StorageLib.write(localStorage, CONV_KEY, JSON.stringify(convs), onQuota);
  if (!ok && quota) {
    // Retry without older image attachments so the text of the chat survives.
    const compact = StorageLib.stripImageData(convs, { keepLatest: true });
    ok = StorageLib.write(localStorage, CONV_KEY, JSON.stringify(compact), onQuota);
  }
  if (!ok && quota) {
    const bare = StorageLib.stripImageData(convs, { keepLatest: false });
    ok = StorageLib.write(localStorage, CONV_KEY, JSON.stringify(bare), onQuota);
  }
  if (quota) notice(QUOTA_MSG);
  if (curId) StorageLib.write(localStorage, CUR_KEY, curId, () => {});
  if (model) StorageLib.write(localStorage, MODEL_KEY, model, () => {});
}
function cur() {
  let c = convs.find((c) => c.id === curId);
  if (!c) {
    c = { id: Date.now().toString(36), title: '', pinned: false, updatedAt: Date.now(), messages: [] };
    convs.unshift(c);
    curId = c.id;
    save();
  }
  return c;
}
function isEmptyChat(c) {
  return !c || !Array.isArray(c.messages) || c.messages.length === 0;
}

// ---- rendering ----
function imageUrlsOf(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((p) => p && p.type === 'image_url' && p.image_url && p.image_url.url)
    .map((p) => p.image_url.url);
}
function bubbleEl(m) {
  const d = document.createElement('div');
  d.className = 'msg ' + m.role + (m.compare ? ' compare' : '');
  if (m.role === 'assistant') {
    const det = document.createElement('details');
    det.className = 'reason';
    det.innerHTML = '<summary>Reasoning</summary><div class="reason-text"></div>';
    const body = div('content'), sources = div('sources'), meta = div('meta');
    sources.hidden = true;
    const speak = document.createElement('button');
    speak.type = 'button';
    speak.className = 'msg-speak pill icon';
    speak.textContent = '🔊';
    speak.setAttribute('aria-label', 'Read aloud');
    speak.title = 'Read aloud';
    speak.onclick = () => toggleSpeak(m.content, speak);
    d.append(det, body, sources, speak, meta);
    paint(d, m);
  } else if (m.role === 'user') {
    for (const url of imageUrlsOf(m.content)) {
      const img = document.createElement('img');
      img.className = 'msg-img';
      img.src = url;
      img.alt = 'Attached image';
      d.append(img);
    }
    const text = ModelLib.contentText(m.content);
    if (text) d.append(div('msg-text', text));
  } else {
    d.textContent = ModelLib.contentText(m.content);
    if (m.role === 'error') d.setAttribute('role', 'alert');
  }
  return d;
}
function paint(d, m) {
  if (m.role !== 'assistant') return;
  d.querySelector('.reason').hidden = !m.reasoning;
  d.querySelector('.reason-text').textContent = m.reasoning || '';
  const body = d.querySelector('.content');
  if (m.streaming) body.textContent = m.content;
  else MDLib.render(body, m.content);
  const sourcesEl = d.querySelector('.sources');
  if (sourcesEl) {
    const sources = ChatLib.extractSources(m.annotations || []);
    sourcesEl.textContent = '';
    sourcesEl.hidden = sources.length === 0;
    if (sources.length) {
      const title = div('sources-title', 'Sources');
      sourcesEl.append(title);
      for (const s of sources) {
        const a = document.createElement('a');
        a.href = s.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = s.title || s.url;
        sourcesEl.append(a);
      }
    }
  }
  const u = m.usage || {};
  const n = UsageLib.numbers(m.usage);
  const parts = [m.model];
  if (u.total_tokens != null) parts.push(u.total_tokens + ' tok');
  if (n.cached != null && n.cached > 0) parts.push(n.cached + ' cached');
  if (n.reasoning != null && n.reasoning > 0) parts.push(n.reasoning + ' reasoning');
  const hit = UsageLib.cacheHitRate(m.usage);
  if (hit != null && n.cached > 0) parts.push(Math.round(hit * 100) + '% cache hit');
  if (u.cost != null) parts.push('$' + Number(u.cost).toFixed(4));
  if (m.ms != null) {
    const tps = UsageLib.tokensPerSec(m.usage, m.ms);
    if (tps != null) parts.push(tps.toFixed(1) + ' tok/s');
    parts.push(m.ms >= 1000 ? (m.ms / 1000).toFixed(1) + 's' : m.ms + ' ms');
  }
  const toolCost = ChatLib.toolCost(u);
  if (toolCost != null) parts.push('tools $' + toolCost.toFixed(4));
  d.querySelector('.meta').textContent = parts.filter(Boolean).join(' · ');
  const speak = d.querySelector('.msg-speak');
  if (speak) speak.disabled = !m.content || !!m.streaming || speakLoading;
}
function scrollDown() { chatEl.scrollTop = chatEl.scrollHeight; stick = true; }
// Track whether the user is near the bottom; auto-scroll only while they are.
let stick = true;
chatEl.addEventListener('scroll', () => {
  stick = UtilLib.nearBottom(chatEl.scrollTop, chatEl.clientHeight, chatEl.scrollHeight, 60);
}, { passive: true });

// Coalesce streamed deltas into at most one paint (and scroll) per frame.
let paintRaf = 0, paintMsg = null, paintNode = null;
function cancelPaint() {
  if (paintRaf) cancelAnimationFrame(paintRaf);
  paintRaf = 0;
  paintMsg = null;
  paintNode = null;
}
function flushPaint() {
  if (paintRaf) cancelAnimationFrame(paintRaf);
  paintRaf = 0;
  const m = paintMsg, n = paintNode;
  paintMsg = paintNode = null;
  if (m && n) {
    paint(n, m);
    if (stick) scrollDown();
  }
}
function schedulePaint(msg, node) {
  paintMsg = msg;
  paintNode = node;
  if (paintRaf) return;
  paintRaf = requestAnimationFrame(flushPaint);
}
function render() {
  chatEl.innerHTML = '';
  for (const m of cur().messages) chatEl.append(bubbleEl(m));
  for (const card of createResults) paintCreateCard(card);
  scrollDown();
}

// ---- header ----
function webEnabledFor(modelId) {
  const m = models.find((x) => x.id === modelId);
  return webSearch && ChatLib.modelSupportsTools(m);
}
function webEnabled() {
  return webEnabledFor(model);
}
function syncWebToggle() {
  if (!webBtn) return;
  const m = models.find((x) => x.id === model);
  const supported = ChatLib.modelSupportsTools(m);
  webBtn.disabled = !supported;
  webBtn.setAttribute('aria-pressed', webEnabled() ? 'true' : 'false');
  webBtn.title = supported ? 'Web search' : 'Web search is not supported by this model';
}
function setModelLabel() {
  const btn = $('#modelBtn');
  if (!btn) return;
  syncWebToggle();
  const modeBtnEl = $('#modeBtn');
  if (modeBtnEl) modeBtnEl.textContent = CreateLib.label(mode) + ' ▾';
  if (mode !== 'chat') {
    const list = activeModelList(mode);
    const sel = activeModelId(mode);
    const cm = list.find((x) => x.id === sel);
    if (createLoading[mode] && !list.length) {
      btn.textContent = 'Loading models…';
      btn.title = '';
      return;
    }
    btn.textContent = (cm ? (cm.name || cm.id) : sel || 'Choose model') + ' ▾';
    btn.title = '';
    return;
  }
  if (meta.modelsStatus === 'error' && meta.modelsError) {
    if (modelsCachedAt && models.length) {
      const cm = models.find((x) => x.id === model);
      btn.textContent = (cm ? cm.name : model || 'Choose model') + ' (cached) ▾';
      btn.title = 'offline — cached ' + CacheLib.formatCachedTime(modelsCachedAt);
      return;
    }
    const offline = meta.modelsError.kind === 'offline';
    btn.textContent = (offline ? 'Offline' : 'Models failed') + ' — retry ▾';
    btn.title = meta.modelsError.message || '';
    return;
  }
  if (meta.modelsStatus === 'loading' && !models.length) {
    btn.textContent = 'Loading models…';
    btn.title = '';
    return;
  }
  const m = models.find((x) => x.id === model);
  const second = CompareLib.active(model, compareModel)
    ? models.find((x) => x.id === compareModel)
    : null;
  btn.textContent = (m ? m.name : model || 'Choose model') +
    (second ? ' vs ' + (second.name || second.id) : '') + ' ▾';
  btn.title = second ? 'Compare mode: each message goes to both models' : '';
}
// ---- generation modes (chat / image / video / audio) ----
function activeModelList(modeId) {
  if (modeId === 'chat') return models;
  if (modeId === 'audio') return CreateLib.audioModels(models);
  return createModels[modeId] || [];
}
function activeModelId(modeId) {
  if (modeId === 'chat') return model;
  return createSelected[modeId] || '';
}
function setActiveModel(modeId, id) {
  if (modeId === 'chat') {
    model = id;
    save();
  } else {
    createSelected[modeId] = id;
    StorageLib.write(localStorage, CREATE_MODEL_KEYS[modeId], id, () => notice(QUOTA_MSG));
  }
  setModelLabel();
}
function ensureModeSelection(modeId) {
  if (!modeId || modeId === 'chat') return model;
  const list = activeModelList(modeId);
  if (modeId === 'audio') createModels.audio = list;
  const eff = CreateLib.effectiveModel(list, createSelected[modeId]);
  if (eff && eff !== createSelected[modeId]) {
    createSelected[modeId] = eff;
    StorageLib.write(localStorage, CREATE_MODEL_KEYS[modeId], eff, () => notice(QUOTA_MSG));
  }
  return eff;
}
async function loadCreateModels(modeId) {
  if (modeId !== 'image' && modeId !== 'video') return;
  if (createLoaded[modeId] || createLoading[modeId]) return;
  createLoading[modeId] = true;
  createError[modeId] = null;
  setModelLabel();
  if (sheet.open && sheetMode === 'models' && mode === modeId) fillSheet();
  try {
    let list;
    if (TAURI) list = await invoke(modeId === 'image' ? 'image_models' : 'video_models');
    else list = await fetchJson(modeId === 'image' ? '/api/images/models' : '/api/videos/models');
    createModels[modeId] = Array.isArray(list) ? list : [];
    createLoaded[modeId] = true;
  } catch (e) {
    createError[modeId] = e;
    if (e && (e.status === 401 || isAuthError(e))) showToken(loadMeta);
  } finally {
    createLoading[modeId] = false;
    ensureModeSelection(modeId);
    if (sheet.open && sheetMode === 'models' && mode === modeId) fillSheet();
    setModelLabel();
  }
}
function fillCreateModelSheet(body) {
  if (mode === 'image' || mode === 'video') loadCreateModels(mode);
  const list = activeModelList(mode);
  const err = createError[mode];
  if (createLoading[mode] && !list.length) {
    body.append(div('sheet-note', 'Loading models…'));
    return;
  }
  if (err && !list.length) {
    body.append(errNote('Could not load models. ' + ((err && err.message) || err)));
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'row retry-btn';
    retry.textContent = 'Retry';
    retry.onclick = () => {
      createError[mode] = null;
      createLoaded[mode] = false;
      loadCreateModels(mode);
    };
    body.append(retry);
    return;
  }
  const rows = CreateLib.filterModels(list, $('#search').value);
  for (const m of rows) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'row' + (m.id === activeModelId(mode) ? ' selected' : '');
    if (m.id === activeModelId(mode)) b.setAttribute('aria-current', 'true');
    const top = document.createElement('div');
    top.className = 'row-top';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = m.name || m.id;
    top.append(name);
    b.append(top, div('row-sub', m.id));
    if (m.description) b.append(div('row-sub', m.description));
    const choose = () => {
      if (!chatMutable()) return;
      setActiveModel(mode, m.id);
      sheet.close();
    };
    b.onclick = choose;
    activateOnKey(b, choose);
    body.append(b);
  }
  if (!rows.length) body.append(div('sheet-note', 'No matching models.'));
}
function syncCreateModeUi() {
  const isChat = CreateLib.isChat(mode);
  const web = $('#webBtn');
  if (web) web.hidden = !isChat;
  const attach = $('#attachBtn');
  if (attach) attach.hidden = !(isChat || mode === 'image');
  const mic = $('#micBtn');
  if (mic) mic.hidden = !isChat || !micSupported();
  input.placeholder = CreateLib.placeholder(mode);
  const modeBtnEl = $('#modeBtn');
  if (modeBtnEl) modeBtnEl.textContent = CreateLib.label(mode) + ' ▾';
  setModelLabel();
}
function cancelCreate() {
  createSeq++;
  if (createPollTimer) {
    clearTimeout(createPollTimer);
    createPollTimer = null;
  }
  const wasRunning = createRunning;
  createRunning = false;
  if (wasRunning && streaming) setStreaming(false);
}
function selectMode(next) {
  const target = CreateLib.mode(next).id;
  if (target === mode) {
    sheet.close();
    return;
  }
  if (createRunning || createPollTimer) cancelCreate();
  mode = target;
  ensureModeSelection(mode);
  if (mode === 'image' || mode === 'video') loadCreateModels(mode);
  syncCreateModeUi();
  if (sheet.open && sheetMode === 'models') fillSheet();
  sheet.close();
}
function finishCreate() {
  createRunning = false;
  if (streaming) setStreaming(false);
}
function applyVideoStatus(card, payload) {
  const p = payload || {};
  const st = String(p.status || card.status || '').trim().toLowerCase();
  card.status = st || 'unknown';
  if (typeof p.video_url === 'string' && p.video_url.trim()) card.videoUrl = p.video_url.trim();
  if (p.error) card.error = String(p.error);
  if (!card.error && (card.status === 'failed' || card.status === 'cancelled' || card.status === 'expired')) {
    card.error = 'Video generation ' + card.status;
  }
}
function paintCreateCard(card) {
  let node = chatEl.querySelector('[data-create-card="' + card.id + '"]');
  if (!node) {
    node = document.createElement('div');
    node.className = 'msg assistant create-card';
    node.dataset.createCard = card.id;
    chatEl.append(node);
  }
  node.innerHTML = '';
  node.append(div('msg-text', card.prompt));
  if (card.mode === 'image') {
    if (card.images && card.images.length) {
      for (const url of card.images) {
        const img = document.createElement('img');
        img.className = 'msg-img create-img';
        img.src = url;
        img.alt = card.prompt || 'Generated image';
        node.append(img);
      }
    } else if (card.status) {
      node.append(div('create-status sheet-note', card.status));
    }
  } else if (card.mode === 'video') {
    if (card.videoUrl) {
      const video = document.createElement('video');
      video.className = 'create-video';
      video.controls = true;
      video.src = card.videoUrl;
      video.setAttribute('playsinline', '');
      node.append(video);
    } else if (card.status) {
      node.append(div('create-status sheet-note', 'Status: ' + card.status));
    }
  } else if (card.mode === 'audio') {
    if (card.audioUrl) {
      const audio = document.createElement('audio');
      audio.className = 'create-audio';
      audio.controls = true;
      audio.src = card.audioUrl;
      node.append(audio);
    } else if (card.status) {
      node.append(div('create-status sheet-note', card.status));
    }
  }
  if (card.error) node.append(div('create-status sheet-note err', card.error));
}
function isUnauthorizedErr(e) {
  return !!e && (e.unauthorized || e.status === 401 || (TAURI && isAuthError(e)));
}
async function generateImageRequest(modelId, prompt, references) {
  const refs = CreateLib.imageReferences(references);
  if (TAURI) return invoke('generate_image', { model: modelId, prompt, references: refs });
  return postJson('/api/images', { model: modelId, prompt, references: refs });
}
async function generateVideoRequest(modelId, prompt) {
  if (TAURI) return invoke('generate_video', { model: modelId, prompt });
  return postJson('/api/videos', { model: modelId, prompt });
}
async function videoStatusRequest(id) {
  if (TAURI) return invoke('video_status', { id });
  return fetchJson('/api/videos/' + encodeURIComponent(id));
}
async function speechAudioRequest(text, modelId) {
  if (TAURI) return invoke('speak', { input: text, ...(modelId ? { model: modelId } : {}) });
  return postJson('/api/speech', { input: text, ...(modelId ? { model: modelId } : {}) });
}
function scheduleVideoPoll(card, id, seq) {
  createPollTimer = setTimeout(async () => {
    createPollTimer = null;
    if (seq !== createSeq) return;
    try {
      const st = await videoStatusRequest(id);
      if (seq !== createSeq) return;
      applyVideoStatus(card, st);
      if (card.status === 'completed' && !card.videoUrl) card.error = 'No video URL returned';
      paintCreateCard(card);
      if (stick) scrollDown();
      if (CreateLib.isTerminalVideoStatus(card.status)) {
        finishCreate();
        if (card.status !== 'completed' || card.error) {
          notice('Video ' + card.status + (card.error ? ': ' + card.error : ''));
        }
      } else {
        scheduleVideoPoll(card, id, seq);
      }
    } catch (e) {
      if (seq !== createSeq) return;
      card.status = 'failed';
      card.error = (e && e.message) || String(e);
      paintCreateCard(card);
      finishCreate();
      if (isUnauthorizedErr(e)) showToken(loadMeta);
      else notice('Video failed: ' + card.error);
    }
  }, 5000);
}
async function sendCreate() {
  const text = input.value.trim();
  if (!text) return;
  const modeNow = mode;
  const modelId = activeModelId(modeNow);
  if (!modelId) {
    openSheet('Models', 'models');
    return;
  }
  input.value = '';
  autoGrow();
  if (createPollTimer) {
    clearTimeout(createPollTimer);
    createPollTimer = null;
  }
  createSeq++;
  const seq = createSeq;
  const references = modeNow === 'image' ? pendingImages.slice() : [];
  if (modeNow === 'image') {
    pendingImages = [];
    pendingGen++;
    renderPending();
  }
  const card = {
    id: 'c' + (++createCardSeq),
    mode: modeNow,
    prompt: text,
    status: modeNow === 'image' ? 'Generating image…' : modeNow === 'video' ? 'Submitting video…' : 'Generating audio…',
    images: [],
    videoUrl: '',
    audioUrl: '',
    error: '',
  };
  createResults.push(card);
  paintCreateCard(card);
  scrollDown();
  createRunning = true;
  setStreaming(true);
  let keepBusy = false;
  try {
    if (modeNow === 'image') {
      const payload = await generateImageRequest(modelId, text, references);
      if (seq !== createSeq) return;
      const urls = CreateLib.imageUrls(payload);
      if (!urls.length) throw new Error('no image returned');
      card.images = urls;
      card.status = '';
      paintCreateCard(card);
      if (stick) scrollDown();
    } else if (modeNow === 'video') {
      const payload = await generateVideoRequest(modelId, text);
      if (seq !== createSeq) return;
      applyVideoStatus(card, payload);
      if (!payload || !payload.id) throw new Error('no video id returned');
      const vid = String(payload.id);
      if (CreateLib.isTerminalVideoStatus(card.status)) {
        if (card.status === 'completed' && !card.videoUrl) card.error = 'No video URL returned';
        paintCreateCard(card);
        if (card.status !== 'completed' || card.error) {
          notice('Video ' + card.status + (card.error ? ': ' + card.error : ''));
        }
      } else {
        paintCreateCard(card);
        keepBusy = true;
        scheduleVideoPoll(card, vid, seq);
      }
    } else if (modeNow === 'audio') {
      const payload = await speechAudioRequest(text, modelId);
      if (seq !== createSeq) return;
      const url = AudioLib.audioDataUrl(payload && payload.audio_base64, payload && payload.content_type);
      if (!url) throw new Error('no audio returned');
      card.audioUrl = url;
      card.status = '';
      paintCreateCard(card);
      if (stick) scrollDown();
    }
  } catch (e) {
    if (seq !== createSeq) return;
    card.status = '';
    card.error = (e && e.message) || String(e);
    paintCreateCard(card);
    if (isUnauthorizedErr(e)) showToken(loadMeta);
    else notice(CreateLib.label(modeNow) + ' generation failed: ' + card.error);
  } finally {
    if (!keepBusy && seq === createSeq) finishCreate();
  }
}

function renderCredit(k) {
  const chip = $('#credit');
  chip.textContent = '$' + Number(k.usage_daily || 0).toFixed(2) + ' today';
  const lim = k.limit != null && k.limit_remaining != null;
  chip.title = lim ? `$${Number(k.limit_remaining).toFixed(2)} left of $${Number(k.limit).toFixed(2)}` : 'no spend limit';
  if (keyCachedAt) chip.title = 'offline — cached ' + CacheLib.formatCachedTime(keyCachedAt) + ' · ' + chip.title;
  chip.onclick = null;
  chip.hidden = false;
}
function setCreditChip() {
  const chip = $('#credit');
  if (meta.keyStatus === 'ready' && meta.key) { renderCredit(meta.key); return; }
  if (meta.keyStatus === 'error' && meta.keyError) {
    const err = meta.keyError;
    const rateLimited = err.kind === 'rate_limit' || Number(err.status) === 429;
    let label = '—';
    if (err.kind === 'offline') label = '— offline';
    else if (rateLimited) {
      const wait = err.retryAfterMs != null ? Math.max(1, Math.ceil(Number(err.retryAfterMs) / 1000)) : null;
      label = wait ? '— retry ' + wait + 's' : '— rate limited';
    }
    chip.textContent = label;
    chip.title = (err.message || 'Key info unavailable') + ' — tap to retry';
    chip.onclick = () => { refreshKey({ force: true }); };
    chip.hidden = false;
    return;
  }
  chip.hidden = true;
}
function syncOfflineBanner() {
  const el = $('#offlineBanner');
  if (!el) return;
  const ts = Math.max(modelsCachedAt || 0, keyCachedAt || 0);
  if (!ts) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.textContent = 'offline — cached ' + CacheLib.formatCachedTime(ts);
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'offline-retry';
  retry.textContent = 'Retry';
  retry.onclick = () => {
    loadMeta();
    if (sheet.open && sheetMode === 'credits') renderCredits($('#sheetBody'));
    else if (sheet.open && sheetMode === 'activity') renderActivity($('#sheetBody'), true);
  };
  el.append(' ', retry);
  el.hidden = false;
}
function syncHeader() {
  setModelLabel();
  setCreditChip();
  syncOfflineBanner();
}
function syncModelsUi() {
  if (mode === 'audio') ensureModeSelection('audio');
  syncHeader();
  if (sheet.open && sheetMode === 'models') fillSheet();
}
function isAuthError(e) {
  return MetaLib.isAuthError(e);
}
async function refreshKey(opts) {
  const force = !!(opts && opts.force);
  const now = Date.now();
  if (keyInFlight) return keyInFlight;
  // Throttle: reuse a fresh key response (e.g. after every chat) and stay quiet
  // during an active rate-limit backoff window unless the user taps retry.
  if (!force && meta.keyStatus === 'ready' && RateLib.isFresh(keyFetchedAt, now, KEY_TTL_MS)) return;
  if (!force && RateLib.isCoolingDown(keyRetryAt, now)) return;
  if (force) keyRetryAt = 0;
  keyInFlight = (async () => {
    let k;
    try {
      if (TAURI) k = await invoke('key_info');
      else k = await fetchJson('/api/key');
    } catch (e) {
      let err = MetaLib.classifyError(e, meta.online);
      if (err.kind === 'offline') {
        const cached = CacheLib.cacheGet(localStorage, KEY_CACHE_KEY, Date.now(), KEY_CACHE_TTL_MS);
        if (cached && cached.data) {
          keyCachedAt = cached.fetchedAt;
          meta = MetaLib.reduceMeta(meta, { type: 'key-ok', key: cached.data });
          syncHeader();
          checkBudgetFromKey();
          return;
        }
      }
      if (err.kind === 'rate_limit') {
        const ra = err.retryAfterMs != null
          ? err.retryAfterMs
          : RateLib.parseRetryAfterMessage(err.message || '');
        const delay = RateLib.retryDelayMs(keyAttempt, ra);
        keyRetryAt = Date.now() + delay;
        keyAttempt += 1;
        err = { ...err, retryAfterMs: delay };
      } else if (err.kind !== 'auth') {
        keyRetryAt = Date.now() + RateLib.backoffDelay(keyAttempt, { baseMs: 2000, maxMs: 30000 });
        keyAttempt += 1;
      }
      meta = MetaLib.reduceMeta(meta, { type: 'key-error', error: err });
      syncHeader();
      if (err.kind === 'auth') showToken(loadMeta);
      return;
    }
    keyFetchedAt = Date.now();
    keyAttempt = 0;
    keyRetryAt = 0;
    keyCachedAt = 0;
    CacheLib.cacheSet(localStorage, KEY_CACHE_KEY, CacheLib.sanitizeKeyInfo(k), keyFetchedAt);
    meta = MetaLib.reduceMeta(meta, { type: 'key-ok', key: k });
    syncHeader();
    checkBudgetFromKey();
    pushTileSnapshot(k);
  })();
  try {
    return await keyInFlight;
  } finally {
    keyInFlight = null;
  }
}
async function loadMeta() {
  meta = MetaLib.reduceMeta(meta, { type: 'models-start' });
  meta = MetaLib.reduceMeta(meta, { type: 'key-start' });
  syncModelsUi();
  if (TAURI && !(await invoke('has_key').catch(() => false))) {
    meta = MetaLib.initialMeta(meta.online);
    syncModelsUi();
    showToken(loadMeta);
    return;
  }
  const [mr, kr] = TAURI
    ? await Promise.allSettled([invoke('models'), invoke('key_info')])
    : await Promise.allSettled([fetchJson('/api/models'), fetchJson('/api/key')]);
  let auth = false;
  if (mr.status === 'fulfilled') {
    models = Array.isArray(mr.value) ? mr.value : [];
    if (!model || (!model.startsWith('@preset/') && !models.some((m) => m.id === model))) { model = models[0] ? models[0].id : ''; save(); }
    modelsCachedAt = 0;
    CacheLib.cacheSet(localStorage, MODELS_CACHE_KEY, models, Date.now());
    meta = MetaLib.reduceMeta(meta, { type: 'models-ok', models });
  } else {
    const err = MetaLib.classifyError(mr.reason, meta.online);
    if (err.kind === 'offline') {
      const cached = CacheLib.cacheGet(localStorage, MODELS_CACHE_KEY, Date.now(), MODELS_CACHE_TTL_MS);
      if (cached && Array.isArray(cached.data) && cached.data.length) {
        models = cached.data;
        if (!model || !models.some((m) => m.id === model)) { model = models[0] ? models[0].id : ''; save(); }
        modelsCachedAt = cached.fetchedAt;
      }
    }
    meta = MetaLib.reduceMeta(meta, { type: 'models-error', error: err });
    if (err.kind === 'auth') auth = true;
  }
  if (kr.status === 'fulfilled') {
    keyCachedAt = 0;
    CacheLib.cacheSet(localStorage, KEY_CACHE_KEY, CacheLib.sanitizeKeyInfo(kr.value), Date.now());
    meta = MetaLib.reduceMeta(meta, { type: 'key-ok', key: kr.value });
    pushTileSnapshot(kr.value);
  } else {
    const err = MetaLib.classifyError(kr.reason, meta.online);
    let usedCache = false;
    if (err.kind === 'offline') {
      const cached = CacheLib.cacheGet(localStorage, KEY_CACHE_KEY, Date.now(), KEY_CACHE_TTL_MS);
      if (cached && cached.data) {
        keyCachedAt = cached.fetchedAt;
        meta = MetaLib.reduceMeta(meta, { type: 'key-ok', key: cached.data });
        usedCache = true;
      }
    }
    if (!usedCache) {
      meta = MetaLib.reduceMeta(meta, { type: 'key-error', error: err });
      if (err.kind === 'auth') auth = true;
    }
  }
  syncModelsUi();
  checkBudgetFromKey();
  if (auth) showToken(loadMeta);
}

// ---- token screen ----
function applyMode() {
  if (!TAURI) return;
  $('#tokenTitle').textContent = 'OpenRouter API key';
  $('#tokenHint').textContent = 'Stored on this device. Create a key at openrouter.ai/keys.';
  $('#tokenInput').placeholder = 'sk-or-…';
}
function setAppInert(on) {
  for (const sel of ['#appHeader', '#offlineBanner', '#chat', '#pending', '#notice', '#appFooter']) {
    const el = $(sel);
    if (el) el.inert = on;
  }
}
function showToken(retry) {
  if (retry) afterToken = retry;
  if (sheet.open) sheet.close();
  setAppInert(true);
  $('#tokenScreen').hidden = false;
  $('#tokenInput').value = '';
  $('#tokenInput').focus();
  syncBackGuard();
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
  keyStored = true;
  $('#tokenScreen').hidden = true;
  setAppInert(false);
  $('#tokenInput').value = '';
  const retry = afterToken;
  afterToken = null;
  syncBackGuard();
  if (retry) retry();
  checkPendingShortcut();
});

// ---- model + conversation sheets ----
function ctxLabel(n) { return FormatLib.ctxLabel(n); }
function priceLabel(m) { return ModelLib.priceLabel(m); }
function div(cls, text) {
  const d = document.createElement('div');
  d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}
function toggleFav(id) {
  const i = favs.indexOf(id);
  if (i >= 0) favs.splice(i, 1); else favs.push(id);
  StorageLib.write(localStorage, FAVS_KEY, JSON.stringify(favs), () => notice(QUOTA_MSG));
}
let sheetOpener = null, renamingId = null;
function openSheet(title, mode) {
  if (!sheet.open) sheetOpener = document.activeElement;
  sheetMode = mode;
  activeLog = null;
  renamingId = null;
  if (mode !== 'endpoints') endpointModel = null;
  $('#sheetTitle').textContent = title;
  const search = $('#search');
  const searchable = mode === 'models' || mode === 'logs' || mode === 'chats';
  search.hidden = !searchable;
  search.placeholder = mode === 'logs' ? 'Search logs…' : mode === 'chats' ? 'Search chats…' : 'Search models…';
  search.setAttribute('aria-label', mode === 'logs' ? 'Search logs' : mode === 'chats' ? 'Search chats' : 'Search models');
  search.value = '';
  debouncedSearch.cancel();
  if (mode === 'options') { editingSysId = null; snippetDraft = null; snippetQuery = ''; orPresets = null; orPresetsError = null; }
  if (mode === 'keys') { keysRows = null; }
  fillSheet();
  if (!sheet.open) sheet.showModal();
  const titleEl = $('#sheetTitle');
  titleEl.tabIndex = -1;
  (search.hidden ? titleEl : search).focus();
  syncBackGuard();
}
function renderChatBudget(body) {
  const c = convs.find((x) => x.id === curId);
  if (!c) return;
  const stats = ChatCostLib.convCost(c);
  const spent = stats.cost;
  const lim = Number(c.budget);
  const has = Number.isFinite(lim) && lim > 0;
  const card = div('account-card chat-budget-card');
  card.append(div('section-title', 'Chat budget'));
  card.append(div('kv-line', `${money(spent, 4)} · ${stats.tokens} tokens · ${stats.answers} answers`));
  card.append(div(
    'kv-line',
    has
      ? `spent ${money(spent, 2)} of ${money(lim, 2)} (${Math.round((spent / lim) * 100)}%)`
      : `spent ${money(spent, 2)} · no soft limit`
  ));
  if (has) card.append(barEl((spent / lim) * 100));
  const form = document.createElement('form');
  form.className = 'mgmt-form';
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.min = '0';
  inp.step = '0.01';
  inp.placeholder = 'Chat soft limit (USD)';
  inp.setAttribute('aria-label', 'Chat soft budget in USD');
  inp.autocomplete = 'off';
  inp.value = has ? String(lim) : '';
  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.textContent = has ? 'Update' : 'Set';
  form.onsubmit = (e) => {
    e.preventDefault();
    const v = Number(inp.value);
    if (Number.isFinite(v) && v > 0) c.budget = v;
    else delete c.budget;
    save();
    notice(Number.isFinite(v) && v > 0 ? 'Chat budget saved.' : 'Chat budget cleared.');
    fillSheet();
  };
  form.append(inp, btn);
  card.append(form, div('sheet-note', 'Soft limit uses local message cost estimates; shown in this options sheet.'));
  body.append(card);
}

function fillSheet() {
  const body = $('#sheetBody');
  body.innerHTML = '';
  if (sheetMode === 'mode') {
    for (const m of CreateLib.MODES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'row' + (m.id === mode ? ' selected' : '');
      if (m.id === mode) b.setAttribute('aria-current', 'true');
      const top = document.createElement('div');
      top.className = 'row-top';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = m.label;
      top.append(name);
      b.append(top, div('row-sub', m.description));
      b.onclick = () => selectMode(m.id);
      body.append(b);
    }
    return;
  }
  if (sheetMode === 'models' && mode !== 'chat') {
    fillCreateModelSheet(body);
    return;
  }
  if (sheetMode === 'models') {
    if ((meta.modelsStatus === 'loading' || meta.modelsStatus === 'idle') && !models.length) {
      body.append(div('sheet-note', 'Loading models…'));
      return;
    }
    if (meta.modelsStatus === 'error' && meta.modelsError) {
      const err = meta.modelsError;
      if (modelsCachedAt && models.length) {
        body.append(div('sheet-note cached-note', 'offline — cached ' + CacheLib.formatCachedTime(modelsCachedAt)));
      } else {
        const prefix = err.kind === 'offline' ? 'You appear to be offline. ' : '';
        body.append(errNote((prefix + 'Could not load models. ' + (err.message || '')).trim()));
      }
      const retry = document.createElement('button');
      retry.className = 'row retry-btn';
      retry.textContent = 'Retry';
      retry.onclick = () => { loadMeta(); fillSheet(); };
      body.append(retry);
      if (!models.length) return;
    }
    if (meta.modelsStatus === 'ready' && !models.length) {
      body.append(div('sheet-note', 'No models available.'));
      const retry = document.createElement('button');
      retry.className = 'row retry-btn';
      retry.textContent = 'Retry';
      retry.onclick = () => { loadMeta(); fillSheet(); };
      body.append(retry);
      return;
    }
    const toolbar = div('model-filters');
    for (const [label, id] of [['All', 'all'], ['★ Favs', 'fav'], ['Free', 'free'], ['Vision', 'vision']]) {
      const chip = document.createElement('button');
      chip.type = 'button';
      const pressed = A11yLib.chipPressed(modelFilter, id);
      chip.className = 'chip' + (pressed ? ' active' : '');
      chip.textContent = label;
      chip.setAttribute('aria-pressed', String(pressed));
      chip.onclick = () => { modelFilter = id; fillSheet(); };
      toolbar.append(chip);
    }
    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    sortBtn.className = 'chip sort-toggle';
    sortBtn.textContent = 'Sort: ' + (modelSort === 'price' ? 'Price' : 'Name');
    sortBtn.setAttribute('aria-pressed', String(modelSort === 'price'));
    sortBtn.onclick = () => { modelSort = modelSort === 'name' ? 'price' : 'name'; fillSheet(); };
    toolbar.append(sortBtn);
    body.append(toolbar);
    const list = ModelLib.filterModels(models, { q: $('#search').value, favs, filter: modelFilter, sort: modelSort });
    for (const m of list) {
      const b = document.createElement('div');
      b.className = 'row' + (m.id === model ? ' selected' : '');
      b.setAttribute('role', 'button');
      b.tabIndex = 0;
      if (m.id === model) b.setAttribute('aria-current', 'true');
      const top = document.createElement('div');
      top.className = 'row-top';
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = m.name || m.id;
      const ctx = document.createElement('span');
      ctx.className = 'ctx';
      ctx.textContent = ctxLabel(m.context_length);
      const star = document.createElement('button');
      star.type = 'button';
      const isFav = favs.includes(m.id);
      star.className = 'star' + (isFav ? ' on' : '');
      star.textContent = isFav ? '★' : '☆';
      star.setAttribute('aria-label', A11yLib.starLabel(m.name || m.id, isFav));
      star.setAttribute('aria-pressed', String(isFav));
      star.onclick = (e) => {
        e.stopPropagation();
        toggleFav(m.id);
        const on = favs.includes(m.id);
        star.className = 'star' + (on ? ' on' : '');
        star.textContent = on ? '★' : '☆';
        star.setAttribute('aria-label', A11yLib.starLabel(m.name || m.id, on));
        star.setAttribute('aria-pressed', String(on));
        if (modelFilter === 'fav' && !on) b.remove();
      };
      const info = document.createElement('button');
      info.type = 'button';
      info.className = 'star info';
      info.textContent = 'ⓘ';
      info.setAttribute('aria-label', 'Provider endpoints for ' + (m.name || m.id));
      info.onclick = (e) => {
        e.stopPropagation();
        endpointModel = m;
        openSheet('Provider endpoints', 'endpoints');
      };
      const actions = document.createElement('div');
      actions.className = 'row-actions';
      actions.append(ctx, info, star);
      top.append(name, actions);
      const badges = document.createElement('div');
      badges.className = 'badges';
      for (const md of m.input_modalities || []) {
        const s = document.createElement('span');
        s.className = 'badge';
        s.textContent = md;
        badges.append(s);
      }
      b.append(top, div('row-sub', m.id), div('row-sub', priceLabel(m)), badges);
      const choose = () => {
        if (!chatMutable()) return;
        setActiveModel(mode, m.id);
        sheet.close();
      };
      b.onclick = choose;
      activateOnKey(b, choose);
      body.append(b);
    }
    if (!list.length) body.append(div('sheet-note', 'No matching models.'));
  } else if (sheetMode === 'endpoints') {
    renderEndpoints(body);
  } else if (sheetMode === 'credits') {
    renderCredits(body);
  } else if (sheetMode === 'activity') {
    renderActivity(body);
  } else if (sheetMode === 'logs') {
    renderLogs(body);
  } else if (sheetMode === 'keys') {
    renderKeys(body);
  } else if (sheetMode === 'options') {
    renderOptions(body);
  } else {
    for (const [title, mode] of [['Credits', 'credits'], ['Activity', 'activity'], ['Logs', 'logs'], ['API keys', 'keys']]) {
      const b = document.createElement('button');
      b.className = 'row';
      b.textContent = title;
      b.onclick = () => openSheet(title, mode);
      body.append(b);
    }
    const n = document.createElement('button');
    n.className = 'row';
    n.textContent = '+ New chat';
    n.onclick = newChat;
    body.append(n);
    const opt = document.createElement('button');
    opt.className = 'row';
    opt.textContent = 'Chat options';
    opt.onclick = () => openSheet('Chat options', 'options');
    body.append(opt);
    if (TAURI) {
      const k = document.createElement('button');
      k.className = 'row';
      k.textContent = 'Change API key';
      k.onclick = () => { sheet.close(); showToken(loadMeta); };
      body.append(k);
    }
    renderChatBudget(body);
    renderChats(body);
  }
}

function renderRenameForm(body, c) {
  const form = document.createElement('form');
  form.className = 'rename-form';
  const field = document.createElement('input');
  field.type = 'text';
  field.value = typeof c.title === 'string' ? c.title : '';
  field.placeholder = ChatLib.chatTitle(c);
  field.maxLength = 80;
  field.autocomplete = 'off';
  field.setAttribute('aria-label', 'Chat title');
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.textContent = 'Save';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.onclick = () => { renamingId = null; fillSheet(); };
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); renamingId = null; fillSheet(); }
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!chatMutable()) return;
    if (!convs.some((x) => x && x.id === c.id)) { renamingId = null; fillSheet(); return; }
    c.title = field.value.trim().slice(0, 80);
    renamingId = null;
    save();
    fillSheet();
  };
  form.append(field, saveBtn, cancelBtn);
  body.append(form);
  field.focus();
}

function renderChats(body) {
  if (renamingId && !convs.some((c) => c && c.id === renamingId)) renamingId = null;
  if (renamingId) renderRenameForm(body, convs.find((c) => c.id === renamingId));
  if (!convs.length) {
    body.append(div('sheet-note', 'No chats yet.'));
    return;
  }
  const q = $('#search').value;
  const filtered = ChatLib.filterChats(convs, q);
  if (!filtered.length) {
    body.append(div('sheet-note', 'No matching chats.'));
    return;
  }
  const toolbar = div('model-filters');
  const sortBtn = document.createElement('button');
  sortBtn.type = 'button';
  sortBtn.className = 'chip sort-toggle';
  sortBtn.textContent = 'Sort: ' + (chatSort === 'cost' ? 'Cost' : 'Recent');
  sortBtn.setAttribute('aria-pressed', String(chatSort === 'cost'));
  sortBtn.onclick = () => {
    chatSort = chatSort === 'cost' ? 'recent' : 'cost';
    fillSheet();
  };
  toolbar.append(sortBtn);
  body.append(toolbar);
  const list = chatSort === 'cost'
    ? ChatCostLib.sortByCost(filtered)
    : ChatLib.sortChats(filtered);
  for (const c of list) {
    const title = ChatLib.chatTitle(c);
    const count = Array.isArray(c.messages) ? c.messages.length : 0;
    const stats = ChatCostLib.convCost(c);
    const row = div('row chat-row' + (c.id === curId ? ' selected' : ''));
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    if (c.id === curId) row.setAttribute('aria-current', 'true');
    const main = div('chat-main');
    const sub = count + ' messages · ' + money(stats.cost, 4) + ' · ' + stats.tokens + ' tokens · ' + stats.answers + ' answers';
    main.append(div('name', title), div('row-sub', sub));
    const actions = div('chat-actions');
    const pin = document.createElement('button');
    pin.type = 'button';
    const pinned = !!c.pinned;
    pin.className = 'chat-act' + (pinned ? ' on' : '');
    pin.textContent = pinned ? '★' : '☆';
    pin.setAttribute('aria-label', A11yLib.chatPinLabel(title, pinned));
    pin.setAttribute('aria-pressed', String(pinned));
    pin.onclick = (ev) => {
      ev.stopPropagation();
      if (!chatMutable()) return;
      c.pinned = !pinned;
      save();
      fillSheet();
    };
    const mdBtn = document.createElement('button');
    mdBtn.type = 'button';
    mdBtn.className = 'chat-act';
    mdBtn.textContent = 'MD';
    mdBtn.setAttribute('aria-label', 'Export Markdown ' + title);
    mdBtn.onclick = (ev) => {
      ev.stopPropagation();
      const md = ExportLib.convToMarkdown(c);
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'chat';
      downloadFile('orbit-' + slug + '.md', md, 'text/markdown;charset=utf-8');
      copyToClipboard(md).then((ok) => notice(ok ? 'Markdown downloaded and copied.' : 'Markdown downloaded.', null, 'info'));
    };
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'chat-act';
    rename.textContent = '✎';
    rename.setAttribute('aria-label', 'Rename chat ' + title);
    rename.onclick = (ev) => {
      ev.stopPropagation();
      if (!chatMutable()) return;
      renamingId = c.id;
      fillSheet();
    };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chat-act del';
    del.textContent = '✕';
    del.setAttribute('aria-label', 'Delete chat ' + title);
    del.onclick = (ev) => {
      ev.stopPropagation();
      deleteChat(c.id);
    };
    actions.append(pin, mdBtn, rename, del);
    row.append(main, actions);
    const open = () => selectChat(c.id);
    row.onclick = open;
    activateOnKey(row, open);
    body.append(row);
  }
}

function selectChat(id) {
  if (!chatMutable()) return;
  const target = convs.find((c) => c && c.id === id);
  if (!target) return;
  if (id !== curId) {
    const leaving = convs.find((c) => c && c.id === curId);
    if (leaving && isEmptyChat(leaving)) convs = ChatLib.removeConv(convs, leaving.id);
    curId = id;
    save();
    render();
  }
  sheet.close();
}

function deleteChat(id) {
  if (!chatMutable()) return;
  const idx = convs.findIndex((c) => c && c.id === id);
  if (idx < 0) return;
  const removed = convs[idx];
  if (!confirm('Delete this chat?')) return;
  const wasCurrent = curId === id;
  convs = ChatLib.removeConv(convs, id);
  if (wasCurrent) curId = convs.length ? convs[0].id : '';
  if (renamingId === id) renamingId = null;
  save();
  if (wasCurrent) render();
  if (sheet.open && sheetMode === 'chats') fillSheet();
  notice('Chat deleted.', {
    label: 'Undo',
    onAction: () => {
      if (convs.some((c) => c && c.id === removed.id)) return;
      if (wasCurrent) {
        const curC = convs.find((c) => c && c.id === curId);
        if (curC && curC.id !== removed.id && isEmptyChat(curC)) convs = ChatLib.removeConv(convs, curC.id);
      }
      const at = Math.min(idx, convs.length);
      convs.splice(at, 0, removed);
      if (wasCurrent) curId = removed.id;
      save();
      render();
      if (sheet.open && sheetMode === 'chats') fillSheet();
    },
  }, 'info');
}
// ---- observability: credits / activity / logs ----
async function fetchJson(path) {
  const r = await fetch(path, { headers: hdr() });
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try {
      const j = await r.json();
      msg = (j && j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || msg;
    } catch {}
    const err = new Error(msg);
    err.status = r.status;
    const ra = r.headers && r.headers.get ? r.headers.get('Retry-After') : null;
    const retryAfterMs = RateLib.parseRetryAfter(ra, Date.now());
    if (retryAfterMs != null) err.retryAfterMs = retryAfterMs;
    throw err;
  }
  return r.json();
}
async function postJson(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...hdr() },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try {
      const j = await r.json();
      msg = (j && j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || msg;
    } catch {}
    const err = new Error(msg);
    err.status = r.status;
    const ra = r.headers && r.headers.get ? r.headers.get('Retry-After') : null;
    const retryAfterMs = RateLib.parseRetryAfter(ra, Date.now());
    if (retryAfterMs != null) err.retryAfterMs = retryAfterMs;
    throw err;
  }
  return r.json();
}
async function hasMgmtKey() {
  if (TAURI) return !!(await invoke('has_mgmt_key').catch(() => false));
  const r = await fetch('/api/keys', { headers: hdr() }).catch(() => null);
  return !!(r && r.ok);
}
function money(v, digits) { return FormatLib.money(v, digits); }
function compactNum(v) { return FormatLib.compactNum(v); }
function dash(v) { return v == null || v === '' ? '—' : String(v); }
function barEl(pct) {
  const bar = div('bar');
  const fill = div('bar-fill');
  fill.style.width = Math.max(0, Math.min(100, Number(pct || 0))).toFixed(1) + '%';
  bar.append(fill);
  return bar;
}

function monthlyBudget() {
  const n = Number(localStorage.getItem(BUDGET_KEY));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function setMonthlyBudget(v) {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) StorageLib.write(localStorage, BUDGET_KEY, String(n), () => {});
  else localStorage.removeItem(BUDGET_KEY);
  localStorage.removeItem(BUDGET_LEVEL_KEY);
}
function applyBudgetAlert(spent, limit) {
  if (!(limit > 0)) return;
  const st = BudgetLib.budgetStatus(spent, limit);
  const current = st.pct >= 100 ? 100 : st.pct >= 80 ? 80 : st.pct >= 50 ? 50 : 0;
  const rawPrev = localStorage.getItem(BUDGET_LEVEL_KEY);
  const prev = rawPrev == null || !Number.isFinite(Number(rawPrev)) ? current : Number(rawPrev);
  const hit = BudgetLib.crossed(prev, st.pct);
  if (hit) {
    notice(`Monthly budget ${hit}%: ${money(st.spent, 2)} of ${money(st.limit, 2)} (${Math.round(st.pct)}%).`);
  }
  if (String(current) !== rawPrev) StorageLib.write(localStorage, BUDGET_LEVEL_KEY, String(current), () => {});
}
function checkBudgetFromKey() {
  const limit = monthlyBudget();
  if (!(limit > 0) || !meta.key) return;
  const spent = Number(meta.key.usage_monthly);
  if (Number.isFinite(spent) && spent >= 0) applyBudgetAlert(spent, limit);
}
function freeQuotaStatus(now) {
  return FreeQuotaLib.status(freeQuotaEvents, now == null ? Date.now() : now);
}
function recordFreeRequest(reqModel) {
  if (!String(reqModel || '').endsWith(':free')) return;
  const now = Date.now();
  freeQuotaEvents = FreeQuotaLib.record(freeQuotaEvents, now);
  StorageLib.write(localStorage, FREEQ_KEY, JSON.stringify(freeQuotaEvents), () => notice(QUOTA_MSG));
  const st = FreeQuotaLib.status(freeQuotaEvents, now);
  if (st.dayWarning) {
    notice(`Free-tier quota: ${st.day}/${st.perDay} requests today${st.minuteWarning ? ' · ' + st.minute + '/' + st.perMinute + ' this minute' : ''} (local estimate).`);
  } else if (st.minuteWarning) {
    notice(`Free-tier quota: ${st.minute}/${st.perMinute} requests this minute (local estimate).`);
  }
}
async function fetchBudgetActivity() {
  if (lastActivityRows !== null) return lastActivityRows;
  try {
    if (TAURI) {
      if (!(await invoke('has_mgmt_key'))) return null;
      const rows = await invoke('activity');
      lastActivityRows = Array.isArray(rows) ? rows : [];
      activityFetchedAt = new Date();
      return lastActivityRows;
    }
    const r = await fetch('/api/activity', { headers: hdr() });
    if (!r.ok) return null;
    const rows = await r.json();
    lastActivityRows = Array.isArray(rows) ? rows : [];
    activityFetchedAt = new Date();
    return lastActivityRows;
  } catch {
    return null;
  }
}
function signedMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return (n >= 0 ? '+' : '−') + money(Math.abs(n), 2);
}
async function renderBudgetCard(body) {
  const rows = await fetchBudgetActivity();
  const now = new Date();
  const y = now.getUTCFullYear(), mo = now.getUTCMonth() + 1, day = now.getUTCDate();
  const p2 = (n) => String(n).padStart(2, '0');
  const month = y + '-' + p2(mo);
  const today = month + '-' + p2(day);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const activitySpend = rows ? BudgetLib.monthSpend(rows, month) : 0;
  const keyMonth = meta.key ? Number(meta.key.usage_monthly) : NaN;
  const spent = Math.max(Number.isFinite(keyMonth) && keyMonth >= 0 ? keyMonth : 0, activitySpend);
  const limit = monthlyBudget();
  const st = BudgetLib.budgetStatus(spent, limit);
  const projected = BudgetLib.projectMonth(spent, day, daysInMonth);
  const tr = BudgetLib.trend(rows || [], today);
  const trendText = tr.pct == null
    ? `7d ${money(tr.current, 2)} vs ${money(tr.previous, 2)}`
    : `7d ${money(tr.current, 2)} vs ${money(tr.previous, 2)} (${signedMoney(tr.delta)} · ${tr.pct >= 0 ? '+' : ''}${tr.pct.toFixed(0)}%)`;

  const card = div('account-card budget-card');
  card.append(div('section-title', 'Monthly budget'));
  if (limit > 0) {
    card.append(div(
      'kv-line',
      `spent ${money(spent, 2)} of ${money(limit, 2)} · ${Math.round(st.pct)}%${st.level === 'ok' ? '' : ' · ' + st.level}`
    ));
    card.append(barEl(st.pct));
  } else {
    card.append(div('kv-line', `spent ${money(spent, 2)} this month · no budget set`));
  }
  card.append(div('kv-line', `projected month-end ${money(projected, 2)} (day ${day}/${daysInMonth})`));
  card.append(div('kv-line', trendText));
  card.append(div('sheet-note', 'Spend from /key usage_monthly and UTC activity days (today may lag).'));

  const form = document.createElement('form');
  form.className = 'mgmt-form';
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.min = '0';
  inp.step = '0.01';
  inp.placeholder = 'Monthly budget (USD)';
  inp.setAttribute('aria-label', 'Monthly budget in USD');
  inp.autocomplete = 'off';
  inp.value = limit > 0 ? String(limit) : '';
  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.textContent = limit > 0 ? 'Update budget' : 'Set budget';
  form.onsubmit = (e) => {
    e.preventDefault();
    setMonthlyBudget(inp.value);
    notice(Number(inp.value) > 0 ? 'Monthly budget saved.' : 'Monthly budget cleared.');
    fillSheet();
  };
  form.append(inp, btn);
  card.append(form);

  const fq = freeQuotaStatus(Date.now());
  card.append(div(
    'kv-line' + (fq.warning ? ' err' : ''),
    `free-tier local quota: ${fq.day}/${fq.perDay} today · ${fq.minute}/${fq.perMinute} this minute` +
      (fq.warning ? ' · limit reached (local estimate)' : '')
  ));
  body.append(card);
  if (limit > 0) applyBudgetAlert(spent, limit);
}
async function renderEndpoints(body) {
  const m = endpointModel;
  if (!m) return;
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'row';
  back.textContent = '← Models';
  back.onclick = () => { endpointModel = null; openSheet('Models', 'models'); };
  body.append(back);
  const key = EndpointLib.modelKey(m.id);
  body.append(div('sheet-note', (m.name || m.id) + ' — ' + m.id));
  if (!endpointCache.has(key)) {
    const loading = div('sheet-note', 'Loading provider endpoints…');
    body.append(loading);
    try {
      const data = TAURI
        ? await invoke('endpoints', { model: m.id })
        : await fetchJson('/api/endpoints?model=' + encodeURIComponent(m.id));
      endpointCache.set(key, data);
    } catch (e) {
      if (endpointModel !== m) return;
      loading.remove();
      body.append(errNote('Could not load endpoints. ' + String((e && e.message) || e)));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'row retry-btn';
      retry.textContent = 'Retry';
      retry.onclick = () => { if (endpointModel === m) fillSheet(); };
      body.append(retry);
      return;
    }
    if (endpointModel !== m) return;
    loading.remove();
  }
  const sum = EndpointLib.summarize(endpointCache.get(key));
  if (!sum.count) {
    body.append(div('sheet-note', 'No provider endpoints reported for this model.'));
    return;
  }
  for (const ep of sum.endpoints) {
    const card = div('row endpoint-card');
    const top = div('row-top');
    top.append(div('name', ep.name), div('ctx', 'uptime ' + ep.uptime30mLabel));
    card.append(top);
    card.append(div('row-sub', 'Uptime 5m ' + ep.uptime5mLabel + ' · 30m ' + ep.uptime30mLabel + ' · 1d ' + ep.uptime1dLabel));
    card.append(div('row-sub', 'Latency ' + ep.latencyLabel + ' · ' + ep.throughputLabel));
    card.append(div('row-sub', 'Quant ' + ep.quantizationLabel + ' · Context ' + ep.contextLabel + ' · Max out ' + ep.maxTokensLabel));
    card.append(div('row-sub', ep.priceLabel));
    if (ep.supportedParameters.length) card.append(div('row-sub', 'Params: ' + ep.supportedParameters.join(', ')));
    body.append(card);
  }
}

async function paintCredits(body, c, k, cachedAt) {
  const total = Number(c.total_credits || 0), used = Number(c.total_usage || 0);
  if (cachedAt) {
    body.append(div('sheet-note cached-note', 'offline — cached ' + CacheLib.formatCachedTime(cachedAt)));
    const retry = document.createElement('button');
    retry.className = 'row retry-btn';
    retry.textContent = 'Retry';
    retry.onclick = () => renderCredits(body);
    body.append(retry);
  }
  body.append(div('credits-big', '$' + (total - used).toFixed(2)));
  body.append(div('sheet-note', 'remaining'));
  body.append(barEl(total > 0 ? ((total - used) / total) * 100 : 0));
  body.append(div('kv-line', 'used ' + money(used, 2) + ' / total ' + money(total, 2)));
  body.append(div(
    'kv-line',
    'today ' + money(k.usage_daily, 2) + ' · week ' + money(k.usage_weekly, 2) + ' · month ' + money(k.usage_monthly, 2)
  ));
  const limitLine = k.limit != null
    ? 'key limit ' + money(k.limit, 2) + (k.limit_remaining != null ? ' · ' + money(k.limit_remaining, 2) + ' left' : '')
    : 'key limit: none';
  body.append(div('kv-line', limitLine));
  const keyType = k.is_provisioning_key ? 'provisioning' : k.is_management_key ? 'management' : 'inference';
  const tier = k.is_free_tier === true ? 'free' : k.is_free_tier === false ? 'paid' : '—';
  const byok = k.include_byok_in_limit === true ? 'yes' : k.include_byok_in_limit === false ? 'no' : '—';
  const card = div('account-card');
  card.append(
    div('kv-line', 'key: ' + dash(k.label)),
    div('kv-line', 'type: ' + keyType + ' · tier: ' + tier),
    div('kv-line', 'limit reset: ' + dash(k.limit_reset) + ' · expires: ' + dash(k.expires_at)),
    div('kv-line', 'BYOK in limit: ' + byok)
  );
  if (k.byok_usage_daily != null || k.byok_usage_weekly != null || k.byok_usage_monthly != null) {
    card.append(div(
      'kv-line',
      'BYOK usage: today ' + money(k.byok_usage_daily, 2) + ' · week ' + money(k.byok_usage_weekly, 2) +
        ' · month ' + money(k.byok_usage_monthly, 2)
    ));
  }
  body.append(card);
  await renderBudgetCard(body);
}

async function renderCredits(body) {
  body.append(div('sheet-note', 'Loading…'));
  try {
    let c, k;
    if (TAURI) {
      [c, k] = await Promise.all([invoke('credits'), invoke('key_info')]);
    } else {
      [c, k] = await Promise.all([fetchJson('/api/credits'), fetchJson('/api/key')]);
    }
    pushTileSnapshot(k);
    if (sheetMode !== 'credits') return;
    CacheLib.cacheSet(localStorage, CREDITS_CACHE_KEY, {
      credits: c,
      key: CacheLib.sanitizeKeyInfo(k),
    }, Date.now());
    body.innerHTML = '';
    await paintCredits(body, c, k, 0);
  } catch (e) {
    if (sheetMode !== 'credits') return;
    body.innerHTML = '';
    const offline = MetaLib.classifyError(e, meta.online).kind === 'offline';
    if (offline) {
      const cached = CacheLib.cacheGet(localStorage, CREDITS_CACHE_KEY, Date.now(), CREDITS_CACHE_TTL_MS);
      if (cached && cached.data && cached.data.credits && cached.data.key) {
        await paintCredits(body, cached.data.credits, cached.data.key, cached.fetchedAt);
        return;
      }
    }
    const status = Number(e && e.status);
    const msg = status === 403 ? 'credits require admin/management key' : String((e && e.message) || e);
    body.append(errNote(msg));
    await renderBudgetCard(body);
  }
}

function renderMgmtForm(body, nextTitle, nextMode) {
  body.append(div(
    'sheet-note',
    'This needs an OpenRouter management key (openrouter.ai → Settings → Management Keys). It is stored separately from the API key.'
  ));
  if (!TAURI) body.append(div('sheet-note', 'Preview server: set OPENROUTER_MANAGEMENT_KEY in the server environment and restart it.'));
  const form = document.createElement('form');
  form.className = 'mgmt-form';
  const input = document.createElement('input');
  input.type = 'password';
  input.placeholder = 'Management key';
  input.setAttribute('aria-label', 'Management key');
  input.autocomplete = 'off';
  input.required = true;
  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.textContent = 'Save';
  const note = div('sheet-note');
  form.append(input, btn);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const key = input.value.trim();
    if (!key) return;
    if (!TAURI) {
      note.textContent = 'Set OPENROUTER_MANAGEMENT_KEY on the preview server and restart it.';
      return;
    }
    btn.disabled = true;
    try {
      await invoke('save_mgmt_key', { key });
      openSheet(nextTitle || 'Activity', nextMode || 'activity');
    } catch (err) {
      note.textContent = String((err && err.message) || err);
      btn.disabled = false;
    }
  };
  body.append(form, note);
}

// ---- read-only API key list (management key) ----
async function renderKeys(body, force) {
  if (keysRows === null || force) {
    if (force) keysRows = null;
    body.innerHTML = '';
    body.append(div('sheet-note', keysRows === null ? 'Loading…' : 'Refreshing…'));
    const seq = ++keysSeq;
    try {
      if (TAURI && !(await invoke('has_mgmt_key').catch(() => false))) {
        if (seq !== keysSeq || sheetMode !== 'keys') return;
        body.innerHTML = '';
        renderMgmtForm(body, 'API keys', 'keys');
        return;
      }
      let rows;
      if (TAURI) {
        rows = await invoke('keys');
      } else {
        const r = await fetch('/api/keys', { headers: hdr() });
        if (!r.ok) {
          let j = {};
          try { j = await r.json(); } catch {}
          if (r.status === 400 && j.error === 'no management key') {
            if (seq !== keysSeq || sheetMode !== 'keys') return;
            body.innerHTML = '';
            renderMgmtForm(body, 'API keys', 'keys');
            return;
          }
          throw new Error((j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || ('HTTP ' + r.status));
        }
        rows = await r.json();
      }
      if (seq !== keysSeq || sheetMode !== 'keys') return;
      keysRows = Array.isArray(rows) ? rows : [];
    } catch (err) {
      if (seq !== keysSeq || sheetMode !== 'keys') return;
      body.innerHTML = '';
      body.append(errNote('Could not load API keys. ' + String((err && err.message) || err)));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'row retry-btn';
      retry.textContent = 'Retry';
      retry.onclick = () => { renderKeys(body, true); };
      body.append(retry);
      return;
    }
  }
  body.innerHTML = '';
  const sum = OptionsLib.summarizeKeys(keysRows || []);
  const head = div('opt-actions');
  head.append(div('sheet-note', sum.total + ' key' + (sum.total === 1 ? '' : 's') + (sum.disabled ? ' · ' + sum.disabled + ' disabled' : '')));
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'chip';
  refresh.textContent = 'Refresh';
  refresh.onclick = () => { renderKeys(body, true); };
  head.append(refresh);
  body.append(head);
  if (!sum.keys.length) {
    body.append(div('sheet-note', 'No API keys reported.'));
    return;
  }
  for (const k of sum.keys) {
    const card = div('account-card');
    const label = div('kv-line', k.label + (k.disabled ? ' · disabled' : ''));
    if (k.disabled) label.classList.add('err');
    card.append(label);
    const limitText = k.limit == null
      ? 'no limit'
      : money(k.limit, 2) + (k.limit_remaining == null ? '' : ' · ' + money(k.limit_remaining, 2) + ' remaining');
    card.append(div('kv-line', 'usage ' + money(k.usage, 2) + ' · limit ' + limitText));
    card.append(div('kv-line', 'expires ' + dash(k.expires) + (k.hash ? ' · hash ' + String(k.hash).slice(0, 8) + '…' : '')));
    body.append(card);
  }
  body.append(div('sheet-note', 'Read-only: creating, editing or deleting keys is not available here.'));
}

async function renderActivity(body, force) {
  const hasCache = lastActivityRows !== null;
  const stale = ActivityLib.needsRefresh(
    activityFetchedAt ? activityFetchedAt.getTime() : null,
    Date.now(),
    ACTIVITY_TTL_MS
  );
  if (hasCache && !force && !stale) {
    paintActivity(body);
    return;
  }
  if (hasCache) {
    // Keep showing the cached data while refreshing in the background.
    paintActivity(body);
  } else {
    body.innerHTML = '';
    body.append(div('sheet-note', 'Loading…'));
  }
  const seq = ++activitySeq;
  try {
    if (TAURI && !(await invoke('has_mgmt_key'))) {
      if (seq !== activitySeq || sheetMode !== 'activity') return;
      if (hasCache) return;
      body.innerHTML = '';
      renderMgmtForm(body);
      return;
    }
    let rows;
    if (TAURI) {
      rows = await invoke('activity');
    } else {
      const r = await fetch('/api/activity', { headers: hdr() });
      if (!r.ok) {
        let j = {};
        try { j = await r.json(); } catch {}
        if (r.status === 400 && j.error === 'no management key') {
          if (seq !== activitySeq || sheetMode !== 'activity') return;
          if (hasCache) return;
          body.innerHTML = '';
          renderMgmtForm(body);
          return;
        }
        throw new Error((j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || ('HTTP ' + r.status));
      }
      rows = await r.json();
    }
    if (seq !== activitySeq || sheetMode !== 'activity') return;
    lastActivityRows = Array.isArray(rows) ? rows : [];
    activityFetchedAt = new Date();
    activityCachedAt = 0;
    activityError = null;
    CacheLib.cacheSet(localStorage, ACTIVITY_CACHE_KEY, lastActivityRows, activityFetchedAt.getTime());
    paintActivity(body);
  } catch (e) {
    if (seq !== activitySeq || sheetMode !== 'activity') return;
    const msg = String((e && e.message) || e);
    if (lastActivityRows !== null) {
      // Refresh failed: keep the previously loaded rows instead of an empty view.
      const offline = MetaLib.classifyError(e, meta.online).kind === 'offline';
      if (offline) {
        activityCachedAt = activityFetchedAt ? activityFetchedAt.getTime() : Date.now();
        activityError = null;
      } else {
        activityCachedAt = 0;
        activityError = msg;
      }
      paintActivity(body);
    } else {
      activityError = msg;
      body.innerHTML = '';
      body.append(div('sheet-note err', msg));
    }
  }
}

function paintActivity(body) {
  body.innerHTML = '';
  const toolbar = div('model-filters activity-filters');
  const list = div('activity-list');
  const chips = [];
  for (const n of [7, 14, 30]) {
    const chip = document.createElement('button');
    chip.type = 'button';
    const pressed = A11yLib.chipPressed(activityDays, n);
    chip.className = 'chip' + (pressed ? ' active' : '');
    chip.textContent = n + 'd';
    chip.setAttribute('aria-pressed', String(pressed));
    chip.onclick = () => {
      activityDays = n;
      for (const [d, c] of chips) {
        const on = A11yLib.chipPressed(n, d);
        c.classList.toggle('active', on);
        c.setAttribute('aria-pressed', String(on));
      }
      paintActivityList(list);
    };
    chips.push([n, chip]);
    toolbar.append(chip);
  }
  const refresh = document.createElement('button');
  refresh.className = 'chip refresh-btn';
  refresh.textContent = 'Refresh';
  refresh.onclick = () => { renderActivity(body, true); };
  toolbar.append(refresh);
  const csvBtn = document.createElement('button');
  csvBtn.className = 'chip export-csv';
  csvBtn.textContent = 'Export CSV';
  csvBtn.onclick = () => {
    const agg = ActivityLib.aggregate(lastActivityRows || [], { days: activityDays, model: activityModel });
    const rows = [];
    for (const d of agg.days) {
      for (const r of d.models) {
        rows.push({
          date: d.date,
          model: r.model || '',
          requests: Number(r.requests || 0),
          prompt_tokens: Number(r.prompt_tokens || 0),
          completion_tokens: Number(r.completion_tokens || 0),
          reasoning_tokens: Number(r.reasoning_tokens || 0),
          cached_tokens: Number(r.cached_tokens || 0),
          usage_usd: Number(r.usage || 0),
        });
      }
    }
    const csv = ExportLib.toCsv(rows, {
      columns: ['date', 'model', 'requests', 'prompt_tokens', 'completion_tokens', 'reasoning_tokens', 'cached_tokens', 'usage_usd'],
      headers: ['Date (UTC)', 'Model', 'Requests', 'Prompt tokens', 'Completion tokens', 'Reasoning tokens', 'Cached tokens', 'Cost USD'],
    });
    downloadFile('orbit-activity-' + exportStamp() + '.csv', csv, 'text/csv;charset=utf-8');
    notice('Activity CSV exported (' + rows.length + ' rows).', null, 'info');
  };
  toolbar.append(csvBtn);
  const modelInput = document.createElement('input');
  modelInput.type = 'search';
  modelInput.className = 'activity-model';
  modelInput.placeholder = 'Filter model…';
  modelInput.setAttribute('aria-label', 'Filter model');
  modelInput.autocomplete = 'off';
  modelInput.value = activityModel;
  modelInput.addEventListener('input', () => { activityModel = modelInput.value; paintActivityList(list); });
  body.append(toolbar);
  if (activityFetchedAt) {
    const p = (n) => String(n).padStart(2, '0');
    body.append(div(
      'activity-updated',
      'Updated ' + p(activityFetchedAt.getUTCHours()) + ':' + p(activityFetchedAt.getUTCMinutes()) + ' UTC'
    ));
  }
  const staleNow = activityFetchedAt
    ? ActivityLib.needsRefresh(activityFetchedAt.getTime(), Date.now(), ACTIVITY_TTL_MS)
    : false;
  if (activityCachedAt) {
    body.append(div('sheet-note cached-note', 'offline — cached ' + CacheLib.formatCachedTime(activityCachedAt)));
  } else if (staleNow) {
    body.append(div('sheet-note cached-note', 'cached — updating…'));
  }
  if (activityError) body.append(div('sheet-note err', activityError));
  body.append(div('sheet-note', 'Activity covers completed UTC days — today (UTC) may still be missing.'));
  body.append(modelInput, list);
  paintActivityList(list);
}

function paintActivityList(list) {
  list.innerHTML = '';
  const agg = ActivityLib.aggregate(lastActivityRows || [], { days: activityDays, model: activityModel });
  list.append(div('activity-sum', activityDays + 'd · ' + agg.total.requests + ' req · ' + agg.total.tokens + ' tok · ' + money(agg.total.usage)));
  const grid = div('stat-grid');
  const cards = [
    ['Cost', money(agg.total.usage)],
    ['Requests', String(agg.total.requests)],
    ['Tokens', compactNum(agg.total.tokens)],
    ['Prompt', compactNum(agg.total.prompt_tokens)],
    ['Completion', compactNum(agg.total.completion_tokens)],
    ['Reasoning', compactNum(agg.total.reasoning_tokens)],
    ['Cached', compactNum(agg.total.cached_tokens)],
    ['Avg / req', money(agg.total.avg)],
  ];
  const cacheRate = agg.total.cached_tokens > 0
    ? UsageLib.cacheHitRate({ prompt_tokens: agg.total.prompt_tokens, cached_tokens: agg.total.cached_tokens })
    : null;
  if (cacheRate != null) cards.push(['Cache hit', Math.round(cacheRate * 100) + '%']);
  const reasonShare = agg.total.reasoning_tokens > 0
    ? UsageLib.reasoningShare({ completion_tokens: agg.total.completion_tokens, reasoning_tokens: agg.total.reasoning_tokens })
    : null;
  if (reasonShare != null) cards.push(['Reasoning share', Math.round(reasonShare * 100) + '%']);
  const savings = UsageLib.estimateCacheSavings(agg.total);
  if (savings != null) cards.push(['Est. cache savings', money(savings, 4)]);
  for (const [label, val] of cards) {
    const card = div('stat');
    card.append(div('stat-val', val), div('stat-label', label));
    grid.append(card);
  }
  list.append(grid);
  if (savings != null) {
    list.append(div('sheet-note', 'Estimated cache savings assume a 50% discount on cached prompt tokens using blended token cost.'));
  }
  if (!agg.days.length) {
    list.append(div('sheet-note', 'No activity in this range.'));
    return;
  }
  list.append(div('section-title', 'Daily spend (UTC)'));
  const maxDay = Math.max(...agg.days.map((d) => Number(d.usage || 0)), 0) || 1;
  for (const d of agg.days) {
    const block = div('day-block');
    block.append(div(
      'day-head',
      d.date + ' · ' + d.requests + ' req · ' + d.tokens + ' tok · ' + money(d.usage) +
        ' · ' + d.cached_tokens + ' cached · ' + d.reasoning_tokens + ' reasoning'
    ));
    block.append(barEl((Number(d.usage || 0) / maxDay) * 100));
    for (const r of d.models) {
      const tok = Number(r.prompt_tokens || 0) + Number(r.completion_tokens || 0);
      const extra = [];
      if (Number(r.cached_tokens || 0) > 0) extra.push(Number(r.cached_tokens) + ' cached');
      if (Number(r.reasoning_tokens || 0) > 0) extra.push(Number(r.reasoning_tokens) + ' reasoning');
      block.append(div(
        'act-row',
        d.date + ' · ' + (r.model || '') + ' · ' + Number(r.requests || 0) + ' req · ' + tok + ' tok' +
          (extra.length ? ' · ' + extra.join(' · ') : '') + ' · ' + money(r.usage)
      ));
    }
    list.append(block);
  }
  list.append(div('section-title', 'Top models'));
  const top = agg.byModel.slice(0, 8);
  const maxModel = Math.max(...top.map((m) => Number(m.usage || 0)), 0) || 1;
  for (const m of top) {
    const block = div('top-model');
    block.append(barEl((Number(m.usage || 0) / maxModel) * 100));
    block.append(div(
      'model-rank',
      m.model + ' · ' + money(m.usage) + ' · ' + m.requests + ' req · ' + m.tokens + ' tok'
    ));
    list.append(block);
  }
}

function saveLogs() {
  StorageLib.write(localStorage, LOG_KEY, JSON.stringify(logs), () => notice(QUOTA_MSG));
}
function addLog(entry) {
  logs.unshift(entry);
  if (logs.length > 200) logs.length = 200;
  saveLogs();
}
function logRowText(e) {
  const when = FormatLib.logTime(e.ts != null ? e.ts : Date.now());
  const parts = [when, e.model || ''];
  if (e.cancelled) parts.push('cancelled');
  if (e.tokens != null) parts.push(e.tokens + ' tok');
  if (e.cost != null) parts.push(money(e.cost));
  return parts.filter(Boolean).join(' · ');
}
function logSection(title, text) {
  const d = document.createElement('div');
  d.className = 'log-section';
  d.append(div('section-title', title), div('log-text', text || ''));
  return d;
}
function downloadFile(name, text, type) {
  const blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function copyToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => false);
  }
  return Promise.resolve(false);
}
function exportStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
}
function backupSettings() {
  const s = {};
  const map = [
    ['model', MODEL_KEY], ['websearch', WEB_KEY], ['budget', BUDGET_KEY],
    ['budgetLevel', BUDGET_LEVEL_KEY], ['freeq', FREEQ_KEY], ['sys', SYS_KEY], ['prompts', PROMPTS_KEY],
  ];
  for (const [name, key] of map) {
    const v = localStorage.getItem(key);
    if (v != null) s[name] = v;
  }
  return s;
}
function exportBackupJson() {
  const payload = ExportLib.exportPayload({ convs, logs, favs, settings: backupSettings() });
  downloadFile('orbit-backup-' + exportStamp() + '.json', JSON.stringify(payload, null, 2), 'application/json');
  notice('Backup exported — no API or management keys included.', null, 'info');
}
function importBackupJson() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.hidden = true;
  input.onchange = async () => {
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch {
      notice('Import failed: file is not valid JSON.');
      return;
    }
    const check = ExportLib.importMerge({ convs: [], logs: [], favs: [] }, payload, { mode: 'merge' });
    if (!check.ok) {
      notice('Import failed: ' + check.error);
      return;
    }
    if (!chatMutable()) {
      notice('Stop the current response before importing.');
      return;
    }
    const replace = confirm(
      'Backup contains ' + payload.conversations.length + ' chats and ' + payload.logs.length + ' logs.\n\n' +
      'OK = replace all existing chats with the backup chats.\n' +
      'Cancel = merge backup chats with your existing chats.'
    );
    const res = ExportLib.importMerge({ convs, logs, favs }, payload, { mode: replace ? 'replace' : 'merge' });
    if (!res.ok) {
      notice('Import failed: ' + res.error);
      return;
    }
    convs = res.convs;
    logs = res.logs;
    favs = res.favs;
    if (!convs.some((c) => c.id === curId)) curId = convs[0] ? convs[0].id : null;
    save();
    saveLogs();
    StorageLib.write(localStorage, FAVS_KEY, JSON.stringify(favs), () => notice(QUOTA_MSG));
    activeLog = null;
    render();
    if (sheet.open) fillSheet();
    const s = res.summary;
    notice(
      'Imported: ' + s.chatsAdded + ' new, ' + s.chatsUpdated + ' updated chats, ' + s.logsAdded + ' logs.',
      null,
      'info'
    );
  };
  document.body.append(input);
  input.click();
}
function renderLogs(body) {
  if (activeLog) {
    renderLogDetail(body, activeLog);
    return;
  }
  const tools = div('logs-tools');
  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'chip';
  exportBtn.textContent = 'Export JSON';
  exportBtn.onclick = exportBackupJson;
  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'chip';
  importBtn.textContent = 'Import JSON';
  importBtn.onclick = importBackupJson;
  tools.append(exportBtn, importBtn);
  body.append(tools);
  if (!logs.length) {
    body.append(div('sheet-note', 'No logged chats yet.'));
    return;
  }
  const q = $('#search').value;
  const filtered = LogLib.filter(logs, q);
  const t = LogLib.totals(filtered);
  const countText = q.trim() ? filtered.length + ' of ' + logs.length : String(t.count);
  body.append(div('logs-sum', countText + ' entries · ' + t.tokens + ' tok · ' + money(t.cost)));
  const clear = document.createElement('button');
  clear.className = 'row clear-logs';
  clear.textContent = 'Clear all';
  clear.onclick = () => {
    if (!confirm('Delete all log entries?')) return;
    logs = [];
    saveLogs();
    activeLog = null;
    fillSheet();
  };
  body.append(clear);
  if (!filtered.length) {
    body.append(div('sheet-note', 'No matching log entries.'));
    return;
  }
  for (const e of filtered) {
    const row = document.createElement('div');
    row.className = 'row log-row';
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    const txt = document.createElement('span');
    txt.className = 'log-row-text';
    txt.textContent = logRowText(e);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'log-del';
    del.textContent = '✕';
    del.setAttribute('aria-label', 'Delete log entry');
    del.onclick = (ev) => {
      ev.stopPropagation();
      const i = logs.indexOf(e);
      if (i >= 0) logs.splice(i, 1);
      saveLogs();
      if (activeLog === e) activeLog = null;
      fillSheet();
    };
    row.append(txt, del);
    const openLog = () => { activeLog = e; fillSheet(); };
    row.onclick = openLog;
    activateOnKey(row, openLog);
    body.append(row);
  }
}
async function renderLogDetail(body, e) {
  const back = document.createElement('button');
  back.className = 'row';
  back.textContent = '← Logs';
  back.onclick = () => { activeLog = null; fillSheet(); };
  body.append(back);
  body.append(logSection('Prompt', e.prompt));
  body.append(logSection('Reply', e.reply));
  if (e.reasoning) body.append(logSection('Reasoning', e.reasoning));
  const meta = [];
  if (e.cancelled) meta.push('cancelled');
  if (e.prompt_tokens != null || e.completion_tokens != null) {
    if (e.prompt_tokens != null) meta.push('request ' + e.prompt_tokens + ' tok');
    if (e.completion_tokens != null) meta.push('response ' + e.completion_tokens + ' tok');
    if (e.cached_tokens != null && e.cached_tokens > 0) meta.push(e.cached_tokens + ' cached');
    const hit = UsageLib.cacheHitRate(e);
    if (hit != null && e.cached_tokens > 0) meta.push(Math.round(hit * 100) + '% cache hit');
    if (e.reasoning_tokens != null && e.reasoning_tokens > 0) meta.push(e.reasoning_tokens + ' reasoning');
    if (e.tokens != null) meta.push(e.tokens + ' total tok');
  } else if (e.tokens != null) {
    meta.push(e.tokens + ' tok');
  }
  if (e.cost != null) meta.push(money(e.cost));
  if (e.ms != null) {
    const tps = UsageLib.tokensPerSec(e, e.ms);
    if (tps != null) meta.push(tps.toFixed(1) + ' tok/s');
    meta.push(e.ms + ' ms');
  }
  if (meta.length) body.append(logSection('Usage', meta.join(' · ')));
  const server = div('log-server');
  body.append(div('section-title', 'Server'), server);
  if (!e.id) {
    server.textContent = 'No generation id in this log entry.';
    return;
  }
  server.textContent = 'Loading…';
  let detailLoaded = false;
  try {
    let g;
    if (TAURI) g = await invoke('generation', { id: e.id });
    else g = await fetchJson('/api/generation?id=' + encodeURIComponent(e.id));
    if (activeLog !== e) return;
    detailLoaded = true;
    server.innerHTML = '';
    const fields = [
      ['id', g.id], ['model', g.model], ['provider', g.provider_name],
      ['created', g.created_at], ['finish', g.finish_reason],
      ['latency', g.latency], ['generation time', g.generation_time],
      ['tokens', [g.tokens_prompt, g.tokens_completion, g.tokens_reasoning].map((v) => v == null ? '-' : v).join(' / ') + ' (prompt/completion/reasoning)'],
      ['cost', g.usage != null ? money(g.usage, 6) : null],
      ['streamed', g.streamed], ['cancelled', g.cancelled], ['byok', g.is_byok],
    ];
    for (const [k, v] of fields) {
      if (v == null) continue;
      server.append(div('kv-line', k + ': ' + v));
    }
  } catch (err) {
    if (activeLog !== e) return;
    server.innerHTML = '';
    server.append(errNote(String((err && err.message) || err)));
  }
  if (!detailLoaded && activeLog !== e) return;
  if (!(await hasMgmtKey().catch(() => false)) || activeLog !== e) return;
  const fb = div('log-feedback');
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'chip';
  up.textContent = '👍 Helpful';
  up.setAttribute('aria-label', 'Thumbs up for this generation');
  const down = document.createElement('button');
  down.type = 'button';
  down.className = 'chip';
  down.textContent = '👎 Not helpful';
  down.setAttribute('aria-label', 'Thumbs down for this generation');
  const status = div('sheet-note');
  const buttons = [up, down];
  const submit = async (rating) => {
    if (feedbackBusy) return;
    feedbackBusy = rating;
    for (const b of buttons) b.disabled = true;
    status.className = 'sheet-note';
    status.textContent = 'Sending feedback…';
    try {
      const payload = OptionsLib.feedbackBody(rating);
      if (TAURI) {
        await invoke('generation_feedback', { id: e.id, rating });
      } else {
        await postJson('/api/generation/' + encodeURIComponent(e.id) + '/feedback', payload);
      }
      status.textContent = rating === 'up' ? 'Thanks — marked as helpful.' : 'Thanks — marked as not helpful.';
      for (const b of buttons) b.classList.remove('active');
      (rating === 'up' ? up : down).classList.add('active');
    } catch (err) {
      status.className = 'sheet-note err';
      status.textContent = 'Feedback failed: ' + String((err && err.message) || err);
      for (const b of buttons) b.disabled = false;
    } finally {
      feedbackBusy = '';
    }
  };
  up.onclick = () => { submit('up'); };
  down.onclick = () => { submit('down'); };
  fb.append(up, down);
  body.append(div('section-title', 'Feedback'), fb, status);
}

// ---- chat options: system prompt profiles, parameters, prompt snippets ----
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function saveSysProfiles() {
  StorageLib.write(localStorage, SYS_KEY, JSON.stringify(sysProfiles), () => notice(QUOTA_MSG));
}
function saveSnippets() {
  StorageLib.write(localStorage, PROMPTS_KEY, JSON.stringify(snippets), () => notice(QUOTA_MSG));
}
function sysProfileForChat(c) {
  if (!c || !c.sys) return null;
  return sysProfiles.find((p) => p.id === c.sys) || null;
}
// Insert a snippet at the composer cursor; select the first placeholder name.
function insertSnippet(text) {
  const v = input.value;
  const cursor = typeof input.selectionStart === 'number' ? input.selectionStart : v.length;
  const res = OptionsLib.insertSnippet(v, cursor, text);
  input.value = res.text;
  autoGrow();
  if (sheet.open) sheet.close();
  input.focus();
  input.setSelectionRange(res.start, res.end);
}

async function loadOrPresets() {
  if (orPresetsLoading) return;
  orPresetsLoading = true;
  orPresetsError = null;
  try {
    if (TAURI) {
      if (!(await invoke('has_mgmt_key').catch(() => false))) {
        orPresets = [];
        orPresetsError = 'Management key required';
      } else {
        const rows = await invoke('presets');
        orPresets = Array.isArray(rows) ? rows : [];
      }
    } else {
      const r = await fetch('/api/presets', { headers: hdr() });
      if (!r.ok) {
        let j = {};
        try { j = await r.json(); } catch {}
        if (r.status === 400 && j.error === 'no management key') {
          orPresets = [];
          orPresetsError = 'Management key required';
        } else {
          throw new Error((j.error && j.error.message) || (typeof j.error === 'string' ? j.error : '') || ('HTTP ' + r.status));
        }
      } else {
        const rows = await r.json();
        orPresets = Array.isArray(rows) ? rows : [];
      }
    }
  } catch (err) {
    orPresets = [];
    orPresetsError = String((err && err.message) || err);
  } finally {
    orPresetsLoading = false;
    if (sheet.open && sheetMode === 'options') fillSheet();
  }
}

function renderOptions(body) {
  const c = cur();
  // --- Biometric app lock ---
  body.append(div('section-title', 'App lock'));
  const lockRow = document.createElement('label');
  lockRow.className = 'opt-row snippet-row';
  const lockText = div('snippet-body');
  const biometric = LockLib.pluginAvailable(window.__TAURI__);
  lockText.append(
    div('opt-label', 'Biometric app lock'),
    div('snippet-preview', biometric
      ? 'Ask for biometric authentication on start and after resuming.'
      : 'Biometric plugin not bundled — setting is stored, unlock is a no-op.'),
  );
  const lockToggle = document.createElement('input');
  lockToggle.type = 'checkbox';
  lockToggle.checked = LockLib.enabled(localStorage);
  lockToggle.setAttribute('aria-label', 'Biometric app lock');
  lockToggle.onchange = () => {
    if (!LockLib.setEnabled(localStorage, lockToggle.checked)) notice(QUOTA_MSG);
    if (lockToggle.checked && LockLib.pluginAvailable(window.__TAURI__)) lockNow();
  };
  lockRow.append(lockText, lockToggle);
  body.append(lockRow, div('sheet-note', 'Uses the optional Tauri biometric plugin (window.__TAURI__.biometric).'));
  // --- Compare mode (model duel) ---
  body.append(div('section-title', 'Compare (model duel)'));
  const cmpSel = document.createElement('select');
  cmpSel.className = 'opt-input';
  cmpSel.setAttribute('aria-label', 'Second model for compare mode');
  const offOpt = document.createElement('option');
  offOpt.value = '';
  offOpt.textContent = 'Off';
  cmpSel.append(offOpt);
  const cmpOpts = CompareLib.secondModelOptions(models, model);
  if (compareModel && compareModel !== model && !cmpOpts.some((o) => o.id === compareModel)) {
    cmpOpts.unshift({ id: compareModel, name: compareModel });
  }
  for (const o of cmpOpts) {
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.name;
    cmpSel.append(opt);
  }
  const compareOn = CompareLib.active(model, compareModel);
  cmpSel.value = compareOn ? compareModel : '';
  cmpSel.onchange = () => {
    if (!chatMutable()) { cmpSel.value = compareOn ? compareModel : ''; return; }
    compareModel = cmpSel.value;
    StorageLib.write(localStorage, CMP_KEY, compareModel, () => notice(QUOTA_MSG));
    setModelLabel();
    fillSheet();
  };
  const cmpRow = div('opt-row');
  cmpRow.append(cmpSel);
  body.append(cmpRow);
  body.append(div(
    'sheet-note',
    compareOn
      ? 'Each message is sent to both models at once; answers appear as two tagged messages.'
      : 'Pick a second model to send every message to two models at once.'
  ));

  const stats = ChatCostLib.convCost(c);
  body.append(div('section-title', 'Chat cost'));
  body.append(div('kv-line', `${money(stats.cost, 4)} · ${stats.tokens} tokens · ${stats.answers} answers`));
  // --- System prompt profiles ---
  body.append(div('section-title', 'System prompt'));
  const sel = document.createElement('select');
  sel.className = 'opt-input';
  sel.setAttribute('aria-label', 'System prompt profile');
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'None';
  sel.append(none);
  for (const p of sysProfiles) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name || 'Untitled';
    sel.append(o);
  }
  const curProfile = sysProfileForChat(c);
  sel.value = curProfile ? curProfile.id : '';
  sel.onchange = () => {
    if (!chatMutable()) { sel.value = curProfile ? curProfile.id : ''; return; }
    if (sel.value) c.sys = sel.value; else delete c.sys;
    save();
    fillSheet();
  };
  const sysRow = div('opt-row');
  sysRow.append(sel);
  body.append(sysRow);

  const actions = div('opt-actions');
  const addProfile = document.createElement('button');
  addProfile.type = 'button';
  addProfile.className = 'chip';
  addProfile.textContent = '+ New profile';
  addProfile.onclick = () => { editingSysId = ''; fillSheet(); };
  actions.append(addProfile);
  if (curProfile) {
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'chip';
    edit.textContent = 'Edit';
    edit.onclick = () => { editingSysId = curProfile.id; fillSheet(); };
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'chip';
    del.textContent = 'Delete';
    del.onclick = () => {
      if (!chatMutable()) return;
      sysProfiles = sysProfiles.filter((p) => p.id !== curProfile.id);
      for (const conv of convs) if (conv.sys === curProfile.id) delete conv.sys;
      if (editingSysId === curProfile.id) editingSysId = null;
      saveSysProfiles();
      save();
      fillSheet();
    };
    actions.append(edit, del);
  }
  body.append(actions);
  if (!sysProfiles.length) {
    body.append(div('sheet-note', 'No system profiles yet. Create one to prepend a system message to this chat.'));
  }

  if (editingSysId !== null) {
    const editing = editingSysId ? sysProfiles.find((p) => p.id === editingSysId) : null;
    const form = document.createElement('form');
    form.className = 'opt-form';
    const nameIn = document.createElement('input');
    nameIn.type = 'text';
    nameIn.placeholder = 'Profile name';
    nameIn.setAttribute('aria-label', 'Profile name');
    nameIn.autocomplete = 'off';
    nameIn.value = editing ? editing.name || '' : '';
    const contentIn = document.createElement('textarea');
    contentIn.rows = 4;
    contentIn.placeholder = 'System prompt…';
    contentIn.setAttribute('aria-label', 'System prompt text');
    contentIn.value = editing ? editing.content || '' : '';
    const btns = div('opt-actions');
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'chip';
    saveBtn.textContent = 'Save profile';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'chip';
    cancel.textContent = 'Cancel';
    cancel.onclick = () => { editingSysId = null; fillSheet(); };
    btns.append(saveBtn, cancel);
    form.append(nameIn, contentIn, btns);
    form.onsubmit = (e) => {
      e.preventDefault();
      const content = contentIn.value;
      const name = nameIn.value.trim() || content.trim().split('\n')[0].slice(0, 40) || 'Untitled';
      if (editing) {
        editing.name = name;
        editing.content = content;
      } else {
        const p = { id: newId(), name, content };
        sysProfiles.unshift(p);
        if (chatMutable()) { c.sys = p.id; save(); }
      }
      editingSysId = null;
      saveSysProfiles();
      fillSheet();
    };
    body.append(form);
  }

  // --- Per-chat parameters ---
  body.append(div('section-title', 'Parameters (this chat)'));
  const presets = div('opt-actions');
  for (const preset of PARAM_PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = preset.name;
    chip.onclick = () => {
      if (!chatMutable()) return;
      if (!preset.params) delete c.params;
      else c.params = { ...(c.params || {}), ...preset.params };
      save();
      fillSheet();
    };
    presets.append(chip);
  }
  body.append(presets);
  const params = c.params || {};
  const grid = div('opt-grid');
  for (const f of PARAM_FIELDS) {
    const wrap = document.createElement('label');
    wrap.className = 'opt-field';
    wrap.append(div('opt-label', f.label));
    const inp = document.createElement('input');
    inp.type = f.type;
    inp.className = 'opt-input';
    if (f.min) inp.min = f.min;
    if (f.max) inp.max = f.max;
    if (f.step) inp.step = f.step;
    inp.placeholder = f.placeholder;
    inp.inputMode = 'decimal';
    inp.autocomplete = 'off';
    inp.setAttribute('aria-label', f.label);
    inp.value = params[f.key] == null ? '' : String(params[f.key]);
    inp.oninput = () => {
      if (!chatMutable()) { inp.value = params[f.key] == null ? '' : String(params[f.key]); return; }
      c.params = c.params || {};
      if (inp.value.trim() === '') delete c.params[f.key];
      else c.params[f.key] = inp.value.trim();
      if (!Object.keys(c.params).length) delete c.params;
      debouncedSave();
    };
    wrap.append(inp);
    grid.append(wrap);
  }
  const effortWrap = document.createElement('label');
  effortWrap.className = 'opt-field';
  effortWrap.append(div('opt-label', 'Reasoning effort'));
  const effort = document.createElement('select');
  effort.className = 'opt-input';
  effort.setAttribute('aria-label', 'Reasoning effort');
  for (const val of ['', ...OptionsLib.REASONING_EFFORTS]) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = val ? val[0].toUpperCase() + val.slice(1) : 'Default';
    effort.append(o);
  }
  effort.value = params.reasoning_effort || '';
  effort.onchange = () => {
    if (!chatMutable()) { effort.value = params.reasoning_effort || ''; return; }
    c.params = c.params || {};
    if (effort.value) c.params.reasoning_effort = effort.value;
    else delete c.params.reasoning_effort;
    if (!Object.keys(c.params).length) delete c.params;
    save();
  };
  effortWrap.append(effort);
  grid.append(effortWrap);
  body.append(grid);

  // --- Provider routing (per chat) ---
  body.append(div('section-title', 'Provider routing'));
  const routingRaw = () => (c && c.routing && typeof c.routing === 'object' ? c.routing : {});
  const routingHint = div('sheet-note routing-summary');
  const paintRoutingHint = () => {
    const res = RoutingLib.validate(routingRaw());
    if (res.errors.length) {
      routingHint.textContent = 'Routing: ' + res.errors[0];
      routingHint.classList.add('err');
      return;
    }
    routingHint.classList.remove('err');
    routingHint.textContent = RoutingLib.summary(routingRaw()) || 'No provider routing active.';
  };
  const setRouting = (key, value) => {
    c.routing = { ...routingRaw() };
    if (value === '' || value == null) delete c.routing[key];
    else c.routing[key] = value;
    if (!Object.keys(c.routing).length) delete c.routing;
    paintRoutingHint();
  };
  const routingGrid = div('opt-grid');
  const sortWrap = document.createElement('label');
  sortWrap.className = 'opt-field';
  sortWrap.append(div('opt-label', 'Sort providers'));
  const sortSel = document.createElement('select');
  sortSel.className = 'opt-input';
  sortSel.setAttribute('aria-label', 'Sort providers');
  for (const val of ['', ...RoutingLib.SORTS]) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = val ? val[0].toUpperCase() + val.slice(1) : 'Default';
    sortSel.append(o);
  }
  sortSel.value = routingRaw().sort || '';
  sortSel.onchange = () => {
    if (!chatMutable()) { sortSel.value = routingRaw().sort || ''; return; }
    setRouting('sort', sortSel.value);
    save();
  };
  sortWrap.append(sortSel);
  routingGrid.append(sortWrap);

  const textRoutingField = (key, label, placeholder, type) => {
    const wrap = document.createElement('label');
    wrap.className = 'opt-field';
    wrap.append(div('opt-label', label));
    const inp = document.createElement('input');
    inp.type = type || 'text';
    inp.className = 'opt-input';
    inp.placeholder = placeholder;
    inp.autocomplete = 'off';
    if (type === 'number') inp.inputMode = 'decimal';
    inp.setAttribute('aria-label', label);
    const current = routingRaw()[key];
    inp.value = current == null ? '' : String(current);
    inp.oninput = () => {
      if (!chatMutable()) { inp.value = routingRaw()[key] == null ? '' : String(routingRaw()[key]); return; }
      setRouting(key, inp.value.trim());
      debouncedSave();
    };
    wrap.append(inp);
    return wrap;
  };
  routingGrid.append(textRoutingField('only', 'Only providers', 'openai, anthropic'));
  routingGrid.append(textRoutingField('ignore', 'Ignore providers', 'deepinfra, together'));
  routingGrid.append(textRoutingField('max_price', 'Max price (USD / M)', 'optional', 'number'));
  body.append(routingGrid);

  const routingToggles = div('opt-actions');
  const toggleRouting = (key, label, checked, onToggle) => {
    const wrap = document.createElement('label');
    wrap.className = 'opt-check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.setAttribute('aria-label', label);
    box.onchange = () => {
      if (!chatMutable()) { box.checked = checked; return; }
      onToggle(box.checked);
      save();
    };
    wrap.append(box, document.createTextNode(' ' + label));
    return wrap;
  };
  routingToggles.append(toggleRouting(
    'allow_fallbacks',
    'Allow fallbacks',
    routingRaw().allow_fallbacks !== false,
    (on) => setRouting('allow_fallbacks', on)
  ));
  routingToggles.append(toggleRouting(
    'data_collection',
    'Deny data collection',
    routingRaw().data_collection === 'deny',
    (on) => setRouting('data_collection', on ? 'deny' : '')
  ));
  routingToggles.append(toggleRouting(
    'zdr',
    'Zero data retention (ZDR)',
    routingRaw().zdr === true,
    (on) => setRouting('zdr', on ? true : '')
  ));
  body.append(routingToggles);
  paintRoutingHint();
  body.append(routingHint);
  // --- OpenRouter presets (management key) ---
  body.append(div('section-title', 'OpenRouter presets'));
  if (orPresets === null) {
    body.append(div('sheet-note', 'Loading presets…'));
    if (!orPresetsLoading) loadOrPresets();
  } else if (orPresetsError === 'Management key required') {
    body.append(div('sheet-note', 'Presets need an OpenRouter management key (Activity → save management key).'));
  } else if (orPresetsError && !orPresets.length) {
    body.append(errNote('Presets unavailable: ' + orPresetsError));
  } else {
    if (orPresetsError) body.append(errNote('Presets refresh failed: ' + orPresetsError));
    if (!orPresets.length) {
      body.append(div('sheet-note', 'No presets saved yet.'));
    }
    for (const p of orPresets) {
      const ref = OptionsLib.presetModel(p);
      if (!ref) continue;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'row' + (model === ref ? ' selected' : '');
      row.append(div('name', p.name || p.slug || ref));
      row.append(div('row-sub', ref + (p.model ? ' · ' + p.model : '')));
      row.onclick = () => {
        if (!chatMutable()) return;
        model = ref;
        save();
        setModelLabel();
        notice('Next message uses preset ' + (p.name || p.slug || ref) + '.');
        sheet.close();
      };
      body.append(row);
    }
    const form = document.createElement('form');
    form.className = 'opt-form';
    const nameIn = document.createElement('input');
    nameIn.type = 'text';
    nameIn.placeholder = 'New preset name';
    nameIn.setAttribute('aria-label', 'New preset name');
    nameIn.autocomplete = 'off';
    const savePresetBtn = document.createElement('button');
    savePresetBtn.type = 'submit';
    savePresetBtn.className = 'chip';
    savePresetBtn.textContent = 'Save current params as preset';
    const status = div('sheet-note');
    form.append(nameIn, savePresetBtn, status);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = nameIn.value.trim();
      if (!name) { status.textContent = 'Enter a preset name.'; return; }
      if (!chatMutable()) return;
      if (!confirm('Save current chat parameters as a new preset "' + name + '"?')) return;
      const params = OptionsLib.filterParams(c.params);
      savePresetBtn.disabled = true;
      status.className = 'sheet-note';
      status.textContent = 'Saving preset…';
      try {
        if (TAURI) {
          await invoke('save_preset', { name, model, params });
        } else {
          await postJson('/api/presets', { name, model, ...params });
        }
        notice('Preset saved.');
        orPresets = null;
        orPresetsError = null;
        fillSheet();
      } catch (err) {
        status.className = 'sheet-note err';
        status.textContent = 'Save preset failed: ' + String((err && err.message) || err);
        savePresetBtn.disabled = false;
      }
    };
    body.append(form);
  }

  // --- Prompt snippets ---
  body.append(div('section-title', 'Prompt snippets'));
  const q = document.createElement('input');
  q.type = 'search';
  q.className = 'opt-input opt-search';
  q.placeholder = 'Search snippets…';
  q.setAttribute('aria-label', 'Search snippets');
  q.autocomplete = 'off';
  q.value = snippetQuery;
  const list = div('snippet-list');
  const paintList = () => {
    list.innerHTML = '';
    const items = OptionsLib.filterSnippets(snippets, snippetQuery);
    if (!items.length) {
      list.append(div('sheet-note', snippets.length ? 'No matching snippets.' : 'No snippets saved yet.'));
      return;
    }
    for (const s of items) {
      const row = document.createElement('div');
      row.className = 'row snippet-row';
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const info = div('snippet-body');
      info.append(div('name', s.title || 'Untitled'), div('row-sub', String(s.text || '').slice(0, 80)));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'log-del';
      del.textContent = '✕';
      del.setAttribute('aria-label', 'Delete snippet');
      del.onclick = (ev) => {
        ev.stopPropagation();
        snippets = snippets.filter((x) => x.id !== s.id);
        saveSnippets();
        fillSheet();
      };
      row.append(info, del);
      const insert = () => insertSnippet(s.text || '');
      row.onclick = insert;
      activateOnKey(row, insert);
      list.append(row);
    }
  };
  q.addEventListener('input', () => { snippetQuery = q.value; paintList(); });
  body.append(q);
  const saveCurrent = document.createElement('button');
  saveCurrent.type = 'button';
  saveCurrent.className = 'row';
  saveCurrent.textContent = 'Save current message as snippet';
  saveCurrent.onclick = () => {
    const text = input.value.trim();
    if (!text) { notice('Type a message first.'); return; }
    snippetDraft = { title: text.split('\n')[0].slice(0, 40), text: input.value };
    fillSheet();
  };
  body.append(saveCurrent);
  if (snippetDraft) {
    const form = document.createElement('form');
    form.className = 'opt-form';
    const titleIn = document.createElement('input');
    titleIn.type = 'text';
    titleIn.placeholder = 'Snippet title';
    titleIn.setAttribute('aria-label', 'Snippet title');
    titleIn.autocomplete = 'off';
    titleIn.value = snippetDraft.title;
    const preview = div('row-sub snippet-preview', snippetDraft.text.slice(0, 160));
    const btns = div('opt-actions');
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'chip';
    saveBtn.textContent = 'Save snippet';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'chip';
    cancel.textContent = 'Cancel';
    cancel.onclick = () => { snippetDraft = null; fillSheet(); };
    btns.append(saveBtn, cancel);
    form.append(titleIn, preview, btns);
    form.onsubmit = (e) => {
      e.preventDefault();
      snippets.unshift({ id: newId(), title: titleIn.value.trim() || snippetDraft.title || 'Untitled', text: snippetDraft.text });
      snippetDraft = null;
      saveSnippets();
      fillSheet();
    };
    body.append(form);
  }
  body.append(list);
  paintList();
}

function newChat() {
  if (!chatMutable()) return;
  const leaving = convs.find((c) => c && c.id === curId);
  if (leaving && isEmptyChat(leaving)) convs = ChatLib.removeConv(convs, leaving.id);
  const c = { id: Date.now().toString(36), title: '', pinned: false, updatedAt: Date.now(), messages: [] };
  convs.unshift(c);
  curId = c.id;
  renamingId = null;
  pendingImages = [];
  pendingFiles = [];
  pendingGen++;
  createResults = [];
  renderPending();
  save();
  render();
  sheet.close();
}
$('#sheetClose').onclick = () => sheet.close();
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
sheet.addEventListener('close', () => {
  activeLog = null;
  renamingId = null;
  syncBackGuard();
  if (sheetOpener && sheetOpener.isConnected && typeof sheetOpener.focus === 'function') {
    sheetOpener.focus();
  }
  sheetOpener = null;
});

// ---- hardware back routing ----
function backState() {
  return {
    sheetOpen: sheet.open,
    logDetail: !!activeLog,
    endpointDetail: !!endpointModel,
    streaming,
    tokenOpen: !$('#tokenScreen').hidden,
    tokenDismissable: keyStored,
  };
}
function backAction() { return BackLib.route(backState()); }
function hasBackTarget() { return backAction() !== 'default'; }
function syncBackGuard() {
  if (hasBackTarget()) {
    if (!backGuard) {
      backGuard = true;
      history.pushState({ sheet: sheet.open, orbitBack: true }, '');
    }
  } else if (backGuard) {
    backGuard = false;
    ignorePop = true;
    history.back();
  }
}
function hideToken() {
  $('#tokenScreen').hidden = true;
  setAppInert(false);
  $('#tokenInput').value = '';
  afterToken = null;
  syncBackGuard();
}
function stopStream() {
  if (!streaming) return;
  cancelCreate();
  if (cancelStream) cancelStream();
  if (TAURI) for (const id of activeStreamIds) invoke('cancel_chat', { streamId: id }).catch(() => {});
  else for (const a of abortControllers) a.abort();
}
function applyBackAction(action) {
  if (action === 'log-list') { activeLog = null; fillSheet(); }
  else if (action === 'endpoint-list') { endpointModel = null; openSheet('Models', 'models'); }
  else if (action === 'close-sheet') { activeLog = null; sheet.close(); }
  else if (action === 'hide-token') hideToken();
  else if (action === 'stop-stream') stopStream();
}
function handleBackPress() {
  const action = backAction();
  if (action === 'default') return false;
  applyBackAction(action);
  if (action !== 'stop-stream') syncBackGuard();
  return true;
}
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  backGuard = false;
  const action = backAction();
  if (action !== 'default') applyBackAction(action);
  if (action !== 'stop-stream') syncBackGuard();
});
if (TAURI && window.__TAURI__.app && window.__TAURI__.app.onBackButtonPress) {
  window.__TAURI__.app.onBackButtonPress(() => {
    if (handleBackPress()) return;
    if (window.__TAURI__.app.exit) window.__TAURI__.app.exit(0).catch(() => {});
  }).catch(() => {});
}
const debouncedSearch = UtilLib.debounce(fillSheet, 120);
const debouncedSave = UtilLib.debounce(save, 300);
$('#search').addEventListener('input', debouncedSearch);
$('#modelBtn').onclick = () => {
  if (mode === 'chat' && meta.modelsStatus === 'error') loadMeta();
  if (mode === 'image' || mode === 'video') loadCreateModels(mode);
  openSheet('Models', 'models');
};
$('#modeBtn').onclick = () => openSheet('Mode', 'mode');
$('#chatsBtn').onclick = () => openSheet('Chats', 'chats');

// ---- image attachments ----
function renderPending() {
  const el = $('#pending');
  el.textContent = '';
  el.hidden = pendingImages.length === 0 && pendingFiles.length === 0;
  pendingImages.forEach((url, i) => {
    const wrap = div('thumb');
    const img = document.createElement('img');
    img.className = 'pending-img';
    img.src = url;
    img.alt = 'Attached image';
    const rm = document.createElement('button');
    rm.className = 'thumb-remove';
    rm.textContent = '✕';
    rm.setAttribute('aria-label', 'Remove image');
    rm.onclick = () => { pendingImages.splice(i, 1); renderPending(); };
    wrap.append(img, rm);
    el.append(wrap);
  });
  pendingFiles.forEach((f, i) => {
    const wrap = div('file-chip');
    wrap.title = f.name;
    const name = document.createElement('span');
    name.className = 'file-chip-name';
    name.textContent = f.name;
    const rm = document.createElement('button');
    rm.className = 'thumb-remove';
    rm.textContent = '✕';
    rm.setAttribute('aria-label', 'Remove file ' + f.name);
    rm.onclick = () => { pendingFiles.splice(i, 1); renderPending(); };
    wrap.append(name, rm);
    el.append(wrap);
  });
}
function readTextFile(file) {
  if (file && typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(fr.error || new Error('read failed'));
    fr.onload = () => resolve(String(fr.result == null ? '' : fr.result));
    fr.readAsText(file);
  });
}
const IMAGE_MAX_DIM = 1568;
function loadImageFallback(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(fr.error || new Error('read failed'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('unsupported or corrupt image'));
      img.onload = () => resolve(img);
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    // Let the decoder downscale large images instead of decoding them at full size.
    try {
      return await createImageBitmap(file, { resizeWidth: IMAGE_MAX_DIM, resizeQuality: 'high' });
    } catch {
      try { return await createImageBitmap(file); } catch { /* fall back to <img> */ }
    }
  }
  return loadImageFallback(file);
}
async function downscaleImage(file) {
  const src = await decodeImage(file);
  try {
    const max = IMAGE_MAX_DIM;
    const srcW = src.naturalWidth || src.width, srcH = src.naturalHeight || src.height;
    let w = srcW, h = srcH;
    if (!w || !h) throw new Error('invalid image dimensions');
    if (w > max || h > max) {
      const s = Math.min(max / w, max / h);
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
    }
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(src, 0, 0, w, h);
    return cv.toDataURL('image/jpeg', 0.8);
  } finally {
    if (src && typeof src.close === 'function') src.close();
  }
}
$('#attachBtn').onclick = () => $('#fileInput').click();
if (webBtn) {
  webBtn.onclick = () => {
    if (webBtn.disabled) return;
    webSearch = !webSearch;
    StorageLib.write(localStorage, WEB_KEY, webSearch ? '1' : '0', () => notice(QUOTA_MSG));
    syncWebToggle();
  };
}
$('#fileInput').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  const gen0 = pendingGen;
  const messages = [];
  const textPlan = TextFileLib.planSelection(files, pendingFiles.length + textFileInflight);
  for (const r of textPlan.rejected) messages.push(r.message);
  if (textPlan.skipped > 0) {
    messages.push(`Up to ${TextFileLib.MAX_FILES} files allowed — ${textPlan.skipped} not added.`);
  }
  textFileInflight += textPlan.accepted.length;
  for (const f of textPlan.accepted) {
    try {
      const text = await readTextFile(f);
      if (gen0 === pendingGen && pendingFiles.length < TextFileLib.MAX_FILES) {
        pendingFiles.push({ name: (f && f.name) || 'file', text });
      }
    } catch (err) {
      const name = (f && f.name) || 'file';
      messages.push(`${name} could not be read as text.`);
    } finally {
      textFileInflight--;
      renderPending();
    }
  }
  if (gen0 !== pendingGen) return;
  // Count attached images plus in-flight decodes so concurrent selections
  // cannot overshoot the image quota.
  const plan = ImageLib.planSelection(textPlan.rest, pendingImages.length + imageInflight);
  for (const r of plan.rejected) messages.push(r.message);
  if (plan.skipped > 0) {
    messages.push(`Up to ${ImageLib.MAX_IMAGES} images allowed — ${plan.skipped} not added.`);
  }
  imageInflight += plan.accepted.length;
  for (const f of plan.accepted) {
    try {
      const url = await downscaleImage(f);
      if (gen0 === pendingGen && pendingImages.length < 4) pendingImages.push(url);
    } catch (err) {
      const name = (f && f.name) || 'image';
      messages.push(`${name} could not be added (unsupported or corrupt image).`);
    } finally {
      imageInflight--;
      renderPending();
    }
  }
  if (gen0 !== pendingGen) return;
  if (messages.length) notice(messages.join(' '));
});

// ---- Android share target ----
function dataUrlToBlob(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, comma);
  const mime = (header.slice(5).split(';')[0] || 'image/jpeg').trim();
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
let shareBusy = false, shareAgain = false;
async function pullPendingShare() {
  if (!TAURI) return;
  if (shareBusy) { shareAgain = true; return; }
  shareBusy = true;
  try {
    const payload = await invoke('take_pending_share').catch(() => null);
    if (!payload) return;
    const res = ShareLib.applyShare(payload, { text: input.value, images: pendingImages });
    if (res.text !== input.value) {
      input.value = res.text;
      autoGrow();
    }
    const messages = [];
    if (res.rejected) messages.push('A shared image could not be added.');
    if (res.skipped) messages.push(`Up to ${ImageLib.MAX_IMAGES} images allowed — ${res.skipped} not added.`);
    if (res.accepted.length) {
      const gen0 = pendingGen;
      imageInflight += res.accepted.length;
      for (const dataUrl of res.accepted) {
        try {
          const blob = dataUrlToBlob(dataUrl);
          const file = new File([blob], 'shared-image', { type: blob.type || 'image/jpeg' });
          const url = await downscaleImage(file);
          if (gen0 === pendingGen && pendingImages.length < ImageLib.MAX_IMAGES) pendingImages.push(url);
        } catch {
          messages.push('A shared image could not be added.');
        } finally {
          imageInflight--;
          renderPending();
        }
      }
    }
    if (messages.length) notice(messages.join(' '));
  } finally {
    shareBusy = false;
    if (shareAgain) {
      shareAgain = false;
      pullPendingShare();
    }
  }
}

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
  if (reasoning) msg.reasoning += reasoning;
  if (content) msg.content += content;
  if (reasoning || content) schedulePaint(msg, node);
}
function applyAnnotations(msg, node, annotations) {
  if (!Array.isArray(annotations) || !annotations.length) return;
  if (!Array.isArray(msg.annotations)) msg.annotations = [];
  msg.annotations.push(...annotations);
  schedulePaint(msg, node);
}
function applyFinish(msg, node, usage) {
  if (usage) { msg.usage = usage; schedulePaint(msg, node); }
}
function setStreaming(on) {
  streaming = on;
  sendBtn.textContent = on ? 'Stop' : 'Send';
  sendBtn.classList.toggle('stop', on);
  syncBackGuard();
}
function chatMutable() {
  if (!ChatLib.canMutate(streaming)) {
    notice('Stop the current reply first.');
    return false;
  }
  return true;
}
// Run one streamed chat request into msg/node. Resolves with the generation id;
// rejects on request/stream/auth errors or AbortError. ctl carries the
// per-target cancel handle so compare mode can stop every stream at once.
async function runTarget(reqModel, payload, params, sessionId, tools, routing, msg, node, ctl) {
  let streamGenId = '';
  if (TAURI) {
    ctl.streamId = ++streamSeq;
    activeStreamIds.push(ctl.streamId);
    let streamErr = null;
    const ch = new window.__TAURI__.core.Channel();
    ch.onmessage = (ev) => {
      if (ev.type === 'delta') {
        if (ev.id) streamGenId = ev.id;
        applyDelta(msg, node, ev.content, ev.reasoning);
      } else if (ev.type === 'finish') {
        if (ev.id) streamGenId = ev.id;
        applyFinish(msg, node, ev.usage);
      } else if (ev.type === 'annotations') {
        applyAnnotations(msg, node, ev.annotations);
      } else if (ev.type === 'error') streamErr = streamErr || new Error(ev.message || 'stream error');
    };
    await invoke('chat', {
      model: reqModel,
      messages: payload,
      sessionId,
      tools,
      streamId: ctl.streamId,
      onEvent: ch,
      provider: routing,
      ...OptionsLib.tauriArgs(params),
    });
    if (streamErr) throw streamErr;
  } else {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hdr() },
      body: JSON.stringify(ChatLib.toolRequestBody({
        ...params,
        model: reqModel,
        messages: payload,
        stream: true,
        stream_options: { include_usage: true },
        session_id: sessionId,
        ...(routing ? { provider: routing } : {}),
      }, !!tools)),
      signal: ctl.abort.signal,
    });
    if (res.status === 401) { const err = new Error('unauthorized'); err.unauthorized = true; throw err; }
    if (!res.ok) throw new Error(await errorText(res));
    const genHeader = res.headers.get('X-Generation-Id');
    if (genHeader) streamGenId = genHeader.trim();
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const handleLine = (line) => {
      const ev = SseLib.parseLine(line);
      if (!ev) return;
      if (ev.type === 'error') throw new Error(ev.message || 'stream error');
      if (ev.id) streamGenId = ev.id;
      if (ev.type === 'delta') applyDelta(msg, node, ev.content, ev.reasoning);
      if (ev.annotations) applyAnnotations(msg, node, ev.annotations);
      if (ev.usage) applyFinish(msg, node, ev.usage);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) handleLine(line);
    }
    buf += dec.decode();
    if (buf) {
      for (const line of buf.split('\n')) handleLine(line);
    }
  }
  return streamGenId;
}

async function send() {
  if (streaming) {
    if (mode === 'chat') return;
    if (createRunning) cancelCreate();
    else return;
  }
  if (mode !== 'chat') return sendCreate();
  const text = input.value.trim();
  if (!text && !pendingImages.length && !pendingFiles.length) return;
  if (!model) { openSheet('Models', 'models'); return; }
  // Compare mode sends the same prompt to both models; otherwise just one.
  const targets = CompareLib.targets(model, compareModel);
  const convId = curId;
  for (const id of targets) recordFreeRequest(id);
  input.value = '';
  autoGrow();
  const images = pendingImages.slice();
  const files = pendingFiles.slice();
  const draft = { text, images };
  const blocks = files.map((f) => TextFileLib.fileToPromptBlock(f));
  const truncated = files.filter((f) => TextFileLib.truncateText(f.text).truncated);
  const promptText = blocks.length ? [text, ...blocks].filter((s) => s).join('\n\n') : text;
  const content = ModelLib.userContent(promptText, images);
  pendingImages = [];
  pendingFiles = [];
  pendingGen++;
  renderPending();
  if (truncated.length) {
    notice('Truncated ' + truncated.map((f) => f.name).join(', ') + ' to ' + TextFileLib.MAX_CHARS + ' characters.');
  }
  const c = cur();
  if (!convId) convId = c.id;
  c.updatedAt = Date.now();
  const chatSpentBefore = BudgetLib.chatSpend(c.messages);
  const userMsg = { role: 'user', content };
  c.messages.push(userMsg);
  const payload = c.messages
    .filter((m) => m.role !== 'error')
    .map((m) => ({ role: m.role, content: m.content }));
  const sysMsg = OptionsLib.buildSystemMessage((sysProfileForChat(c) || {}).content);
  if (sysMsg) payload.unshift(sysMsg);
  const params = OptionsLib.filterParams(c.params);
  const sessionId = UsageLib.sessionIdFor(convId);
  const startedAt = Date.now();
  const entries = targets.map((id) => {
    const msg = { role: 'assistant', content: '', reasoning: '', model: id, annotations: [], streaming: true };
    if (targets.length > 1) msg.compare = true;
    msg.startedAt = startedAt;
    c.messages.push(msg);
    const node = bubbleEl(msg);
    chatEl.append(node);
    const ctl = { cancelled: false, abort: TAURI ? null : new AbortController(), streamId: 0 };
    return { model: id, msg, node, ctl, genId: '', error: null };
  });
  abortControllers = entries.map((e) => e.ctl.abort).filter(Boolean);
  activeStreamIds = [];
  scrollDown();
  setStreaming(true);
  announce('start');
  let anyFailed = false, anyCancelled = false, loggedAny = false;
  cancelStream = () => { for (const e of entries) e.ctl.cancelled = true; };
  try {
    save();
    await Promise.all(entries.map((e) => {
      const tools = ChatLib.toolOptions(webEnabledFor(e.model));
      return runTarget(e.model, payload, params, sessionId, tools, RoutingLib.buildProvider(c.routing), e.msg, e.node, e.ctl)
        .then((genId) => { e.genId = genId; }, (err) => { e.error = err; });
    }));
    const authFail = entries.some((e) => {
      const err = e.error;
      return !!err && !e.ctl.cancelled && (err.unauthorized || (TAURI && isAuthError(err)));
    });
    if (authFail) {
      // Auth failures abort the whole duel: drop the prompt and every answer,
      // restore the draft and ask for a fresh key (same as single-model send).
      anyFailed = true;
      c.messages = c.messages.filter((m) => m !== userMsg && !entries.some((e) => e.msg === m));
      save();
      if (curId === convId) render();
      const restored = StreamLib.restoreDraft({ text: input.value, images: pendingImages }, draft);
      input.value = restored.text;
      pendingImages = restored.images;
      if (!pendingFiles.length && files.length) pendingFiles = files.slice();
      autoGrow();
      renderPending();
      showToken(send);
      return;
    }
    let structureChanged = false;
    for (const e of entries) {
      const msg = e.msg, err = e.error;
      const cancelled = e.ctl.cancelled || (!!err && err.name === 'AbortError');
      const failed = !!err && !cancelled;
      if (cancelled) anyCancelled = true;
      msg.streaming = false;
      msg.ms = Date.now() - startedAt;
      if (failed) {
        anyFailed = true;
        // Failure isolation: only the failing model's bubble is replaced by an
        // error note; the other model's answer is kept untouched.
        c.messages = StreamLib.afterStreamError(c.messages, msg, (err && err.message) || String(err) || 'request failed');
        structureChanged = true;
        continue;
      }
      const shouldLog = LogLib.shouldLogStream({
        content: msg.content, reasoning: msg.reasoning, usage: msg.usage, failed,
      });
      if (!msg.content && !msg.reasoning) msg.content = '(no content)';
      if (shouldLog) {
        loggedAny = true;
        const usageN = UsageLib.numbers(msg.usage);
        addLog({
          id: e.genId,
          ts: Date.now(),
          ...(convId ? { convId } : {}),
          model: e.model,
          prompt: ModelLib.contentText(content),
          reply: msg.content,
          reasoning: msg.reasoning,
          tokens: msg.usage && msg.usage.total_tokens != null ? msg.usage.total_tokens : null,
          prompt_tokens: usageN.prompt,
          completion_tokens: usageN.completion,
          cached_tokens: usageN.cached,
          reasoning_tokens: usageN.reasoning,
          cost: msg.usage && msg.usage.cost != null ? msg.usage.cost : null,
          ms: msg.ms,
          ...(cancelled ? { cancelled: true } : {}),
        });
      }
      if (e.node.isConnected) paint(e.node, msg);
      else structureChanged = true;
    }
    cancelPaint();
    save();
    if (curId === convId && structureChanged) render();
    refreshKey();
    const chatLimit = Number(c.budget);
    if (Number.isFinite(chatLimit) && chatLimit > 0) {
      const chatSpent = BudgetLib.chatSpend(c.messages);
      if (chatSpent >= chatLimit && chatSpentBefore < chatLimit) {
        notice(`Chat budget reached: ${money(chatSpent, 2)} of ${money(chatLimit, 2)}.`);
      }
    }
    if (loggedAny && sheet.open && sheetMode === 'logs' && !activeLog) fillSheet();
  } finally {
    abortControllers = [];
    activeStreamIds = [];
    cancelStream = null;
    cancelPaint();
    setStreaming(false);
    announce(anyFailed ? 'error' : anyCancelled ? 'stopped' : 'done');
    input.focus();
  }
}
function autoGrow() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 140) + 'px';
}
sendBtn.onclick = () => {
  if (!streaming) return send();
  stopStream();
};
input.addEventListener('input', autoGrow);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches) {
    e.preventDefault();
    send();
  }
});


// ---- H3 dictation / read-aloud ----
const micBtn = $('#micBtn');
let recStream = null, recorder = null, recChunks = [], micBusy = false;
let speakAudio = null, speakBtnEl = null, speakLoading = false;

function micSupported() {
  return typeof window.MediaRecorder !== 'undefined'
    && typeof navigator !== 'undefined'
    && navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === 'function';
}

function setMicState(recording, busy) {
  if (!micBtn) return;
  micBtn.classList.toggle('recording', !!recording);
  micBtn.setAttribute('aria-pressed', recording ? 'true' : 'false');
  micBtn.setAttribute('aria-label', recording ? 'Stop recording' : 'Record voice message');
  micBtn.title = recording ? 'Stop recording' : 'Record voice message';
  micBtn.disabled = !!busy;
}

function stopMicTracks() {
  if (recStream) {
    for (const t of recStream.getTracks()) { try { t.stop(); } catch {} }
  }
  recStream = null;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('could not read recording'));
    fr.readAsDataURL(blob);
  });
}

function insertDictation(text) {
  const t = String(text || '').trim();
  if (!t) return;
  const v = input.value;
  input.value = v && !/\s$/.test(v) ? v + ' ' + t : v + t;
  autoGrow();
  input.focus();
}

async function transcribeAudio(dataUrl) {
  let result;
  if (TAURI) {
    result = await invoke('transcribe', { audio: dataUrl });
  } else {
    const res = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...hdr() },
      body: JSON.stringify({ audio: dataUrl }),
    });
    if (res.status === 401) {
      const err = new Error('unauthorized');
      err.unauthorized = true;
      throw err;
    }
    if (!res.ok) throw new Error(await errorText(res));
    result = await res.json();
  }
  insertDictation(result && result.text);
}

async function toggleMic() {
  if (micBusy) return;
  if (recorder && recorder.state === 'recording') {
    try { recorder.stop(); } catch {}
    return;
  }
  if (!micSupported()) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    notice('Microphone unavailable: ' + ((e && e.message) || e));
    return;
  }
  const mimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  const mime = typeof MediaRecorder.isTypeSupported === 'function'
    ? mimes.find((m) => MediaRecorder.isTypeSupported(m))
    : '';
  let rec;
  try {
    rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch (e) {
    stopMicTracks();
    stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    notice('Recording unavailable: ' + ((e && e.message) || e));
    return;
  }
  recStream = stream;
  recorder = rec;
  recChunks = [];
  rec.ondataavailable = (ev) => {
    if (ev && ev.data && ev.data.size) recChunks.push(ev.data);
  };
  rec.onerror = (ev) => {
    notice('Recording failed: ' + ((ev && ev.error && ev.error.message) || 'error'));
    stopMicTracks();
    setMicState(false, false);
    recorder = null;
  };
  rec.onstop = async () => {
    const blob = new Blob(recChunks, { type: rec.mimeType || mime || 'audio/webm' });
    recChunks = [];
    recorder = null;
    stopMicTracks();
    micBusy = true;
    setMicState(false, true);
    try {
      if (!blob.size) throw new Error('empty recording');
      const dataUrl = await blobToDataUrl(blob);
      await transcribeAudio(dataUrl);
    } catch (e) {
      if (e && e.unauthorized) { showToken(loadMeta); }
      else notice('Transcription failed: ' + ((e && e.message) || e));
    } finally {
      micBusy = false;
      setMicState(false, false);
    }
  };
  try {
    rec.start();
    setMicState(true, false);
  } catch (e) {
    stopMicTracks();
    recorder = null;
    notice('Recording failed: ' + ((e && e.message) || e));
    setMicState(false, false);
  }
}

function stopSpeak() {
  if (speakAudio) {
    try { speakAudio.pause(); } catch {}
    speakAudio = null;
  }
  if (speakBtnEl) speakBtnEl.classList.remove('speaking');
  speakBtnEl = null;
}

async function toggleSpeak(text, btn) {
  if (speakAudio && speakBtnEl === btn) { stopSpeak(); return; }
  if (speakLoading) return;
  const body = AudioLib.buildTtsBody(text);
  if (!body) return;
  stopSpeak();
  speakLoading = true;
  if (btn) btn.classList.add('speaking');
  let audio = null;
  try {
    let result;
    if (TAURI) {
      result = await invoke('speak', { input: body.input });
    } else {
      const res = await fetch('/api/speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...hdr() },
        body: JSON.stringify({ input: body.input }),
      });
      if (res.status === 401) {
        const err = new Error('unauthorized');
        err.unauthorized = true;
        throw err;
      }
      if (!res.ok) throw new Error(await errorText(res));
      result = await res.json();
    }
    const url = AudioLib.audioDataUrl(result && result.audio_base64, result && result.content_type);
    if (!url) throw new Error('no audio returned');
    audio = new Audio(url);
    speakAudio = audio;
    speakBtnEl = btn || null;
    audio.onended = () => { if (speakAudio === audio) stopSpeak(); };
    audio.onerror = () => { if (speakAudio === audio) { stopSpeak(); notice('Read aloud failed: playback error'); } };
    await audio.play();
  } catch (e) {
    if (speakAudio === audio) stopSpeak();
    if (btn) btn.classList.remove('speaking');
    if (e && e.unauthorized) showToken(loadMeta);
    else notice('Read aloud failed: ' + ((e && e.message) || e));
  } finally {
    speakLoading = false;
    if (btn) btn.classList.remove('speaking');
    if (speakAudio && speakBtnEl === btn) btn.classList.add('speaking');
  }
}

if (micBtn && micSupported()) {
  micBtn.hidden = false;
  micBtn.onclick = toggleMic;
}
// ---- Android shortcuts + Quick Settings tile ----
async function pushTileSnapshot(k) {
  if (!TAURI || !invoke) return;
  const snapshot = NativeLib.tileSnapshot(k);
  if (!snapshot) return;
  try { await invoke('update_tile_state', { snapshotJson: JSON.stringify(snapshot) }); } catch (_) {}
}
let shortcutCheck = null;
function checkPendingShortcut() {
  if (!TAURI || !invoke || !keyStored || shortcutCheck) return Promise.resolve();
  if (!$('#tokenScreen').hidden) return Promise.resolve();
  shortcutCheck = (async () => {
    try {
      const raw = await invoke('get_pending_shortcut');
      const target = NativeLib.normalizeShortcutTarget(raw);
      if (!target) return;
      if (!$('#tokenScreen').hidden) return;
      await invoke('clear_shortcut').catch(() => {});
      if (target === 'new_chat') newChat();
      else if (target === 'activity') openSheet('Activity', 'activity');
      else if (target === 'logs') openSheet('Logs', 'logs');
      else if (target === 'credits') openSheet('Credits', 'credits');
    } catch (_) {
    } finally {
      shortcutCheck = null;
    }
  })();
  return shortcutCheck;
}
window.addEventListener('focus', () => { checkPendingShortcut(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkPendingShortcut(); });
// ---- biometric app lock ----
let lockHiddenAt = 0, lockBusy = false;
function showLock() {
  if (!LockLib.pluginAvailable(window.__TAURI__)) return false;
  $('#lockOverlay').hidden = false;
  $('#lockStatus').textContent = '';
  return true;
}
function hideLock() {
  $('#lockOverlay').hidden = true;
  $('#lockStatus').textContent = '';
}
async function attemptUnlock() {
  if (lockBusy) return;
  const plugin = window.__TAURI__ && window.__TAURI__.biometric;
  if (!LockLib.pluginAvailable(window.__TAURI__)) { hideLock(); return; }
  lockBusy = true;
  try {
    const ok = await plugin.authenticate({ reason: 'Unlock Orbit', cancelTitle: 'Cancel' });
    if (ok === false) throw new Error('authentication cancelled');
    hideLock();
  } catch (e) {
    $('#lockStatus').textContent = 'Authentication failed or cancelled.';
  } finally {
    lockBusy = false;
  }
}
function lockNow() {
  if (showLock()) attemptUnlock();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { lockHiddenAt = Date.now(); return; }
  if (LockLib.shouldLockOnResume(LockLib.enabled(localStorage), Date.now() - lockHiddenAt)) lockNow();
});
$('#lockUnlock').onclick = () => attemptUnlock();

// ---- init ----
window.addEventListener('offline', () => {
  meta = MetaLib.reduceMeta(meta, { type: 'online', online: false });
  syncModelsUi();
});
window.addEventListener('online', () => {
  const wasOffline = (meta.modelsError && meta.modelsError.kind === 'offline')
    || (meta.keyError && meta.keyError.kind === 'offline');
  meta = MetaLib.reduceMeta(meta, { type: 'online', online: true });
  syncModelsUi();
  if (wasOffline && (meta.modelsStatus === 'error' || meta.keyStatus === 'error')) loadMeta();
});
render();
syncHeader();
applyMode();
syncCreateModeUi();
if (TAURI && window.__TAURI__.event && typeof window.__TAURI__.event.listen === 'function') {
  window.__TAURI__.event.listen('share-target://share', () => { pullPendingShare(); }).catch(() => {});
}
pullPendingShare();
if (LockLib.enabled(localStorage)) lockNow();
if (TAURI) {
  invoke('has_key').then((has) => {
    if (has) { keyStored = true; loadMeta(); checkPendingShortcut(); } else showToken(loadMeta);
  }, () => showToken(loadMeta));
} else if (token) loadMeta(); else showToken(loadMeta);
