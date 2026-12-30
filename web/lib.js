// Shared frontend helpers: markdown rendering + model/content utilities.
// Plain script (no modules): attaches to globalThis and module.exports for Node tests.

const MDLib = {
  parse(text) {
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    const fenceOpenRe = /^(\s*)(`{3,}|~{3,})(.*)$/;
    const headingRe = /^(#{1,6})\s+(.*)$/;
    const listItemRe = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
    const isFenceOpen = (line) => {
      const m = line.match(fenceOpenRe);
      if (!m) return null;
      if (m[2][0] === '`' && m[3].includes('`')) return null;
      return m;
    };
    const parseList = (entries, idx, indent) => {
      const first = entries[idx];
      const type = first.ordered ? 'ol' : 'ul';
      const start = first.start;
      const items = [];
      let lastIdx = -1;
      let cur = idx;
      while (cur < entries.length) {
        const e = entries[cur];
        if (e.indent < indent) break;
        if (e.indent > indent) {
          if (lastIdx < 0) break;
          const nested = parseList(entries, cur, e.indent);
          const item = items[lastIdx];
          if (typeof item === 'string') items[lastIdx] = { text: item, children: [nested.block] };
          else item.children.push(nested.block);
          cur = nested.next;
          continue;
        }
        if ((e.ordered ? 'ol' : 'ul') !== type) break;
        items.push(e.text);
        lastIdx = items.length - 1;
        cur++;
      }
      const block = type === 'ol' ? { type, start, items } : { type, items };
      return { block, next: cur };
    };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = isFenceOpen(line);
      if (fence) {
        const indent = fence[1];
        const marker = fence[2];
        const ch = marker[0];
        const minLen = marker.length;
        const lang = fence[3].trim();
        const closeRe = new RegExp('^\\s*' + (ch === '`' ? '`' : '~') + '{' + minLen + ',}\\s*$');
        const buf = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) {
          let l = lines[i];
          let strip = 0;
          while (strip < indent.length && l[strip] === ' ') strip++;
          buf.push(l.slice(strip));
          i++;
        }
        if (i < lines.length) i++;
        blocks.push({ type: 'code', lang, text: buf.join('\n') });
        continue;
      }
      const h = line.match(headingRe);
      if (h) {
        blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim() });
        i++;
        continue;
      }
      if (listItemRe.test(line)) {
        const entries = [];
        while (i < lines.length) {
          const m = lines[i].match(listItemRe);
          if (!m) break;
          const indent = m[1].replace(/\t/g, '    ').length;
          const marker = m[2];
          const ordered = /\d/.test(marker);
          entries.push({
            indent,
            ordered,
            start: ordered ? parseInt(marker, 10) : 1,
            text: m[3].trim(),
          });
          i++;
        }
        let idx = 0;
        while (idx < entries.length) {
          const res = parseList(entries, idx, entries[idx].indent);
          blocks.push(res.block);
          idx = res.next;
        }
        continue;
      }
      const buf = [];
      while (i < lines.length && lines[i].trim()) {
        const l = lines[i];
        if (buf.length && (isFenceOpen(l) || headingRe.test(l) || listItemRe.test(l))) break;
        buf.push(l);
        i++;
      }
      blocks.push({ type: 'p', text: buf.join('\n').trim() });
    }
    return blocks;
  },

  // Validate an external URL: https only, no userinfo, no whitespace/control
  // chars, bounded length. Returns the original URL or null.
  safeUrl(url) {
    if (typeof url !== 'string') return null;
    if (!url || url.length > 2048) return null;
    if (/[\s\x00-\x1f\x7f\\]/.test(url)) return null;
    if (!/^https:\/\//i.test(url)) return null;
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    return url;
  },

  // Open a validated https URL outside the app: Tauri opener plugin when
  // available, otherwise window.open with noopener/noreferrer.
  openExternal(url, win) {
    const safe = MDLib.safeUrl(url);
    if (!safe) return false;
    const w = win || (typeof window !== 'undefined' ? window : null);
    if (!w) return false;
    const tauri = w.__TAURI__;
    if (tauri && tauri.opener && typeof tauri.opener.openUrl === 'function') {
      try {
        const p = tauri.opener.openUrl(safe);
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return true;
      } catch {
        return false;
      }
    }
    if (typeof w.open === 'function') {
      w.open(safe, '_blank', 'noopener,noreferrer');
      return true;
    }
    return false;
  },

  // Parse a markdown link/image starting at '['. Returns null when malformed.
  parseLinkAt(src, start) {
    let depth = 0;
    let j = start;
    for (; j < src.length; j++) {
      const ch = src[j];
      if (ch === '[') depth++;
      else if (ch === ']') { depth--; if (depth === 0) break; }
      else if (ch === '\n') return null;
    }
    if (j >= src.length || src[j + 1] !== '(') return null;
    const label = src.slice(start + 1, j);
    if (!label) return null;
    let pdepth = 0;
    let k = j + 1;
    for (; k < src.length; k++) {
      const ch = src[k];
      if (ch === '(') pdepth++;
      else if (ch === ')') { pdepth--; if (pdepth === 0) break; }
      else if (ch === '\n') return null;
    }
    if (k >= src.length) return null;
    return { label, url: src.slice(j + 2, k), end: k + 1 };
  },

  // Build inline DOM nodes into parent using textContent only.
  appendInline(parent, text) {
    const doc = parent.ownerDocument || document;
    const src = String(text == null ? '' : text);
    const isWord = (ch) => !!ch && /[A-Za-z0-9_]/.test(ch);
    const isSpace = (ch) => !ch || /\s/.test(ch);
    let i = 0;
    let buf = '';
    const pushText = (s) => { buf += s; };
    const flush = () => {
      if (buf) { parent.append(doc.createTextNode(buf)); buf = ''; }
    };
    while (i < src.length) {
      const c = src[i];
      if (c === '`') {
        const end = src.indexOf('`', i + 1);
        if (end > i + 1) {
          flush();
          const code = doc.createElement('code');
          code.textContent = src.slice(i + 1, end);
          parent.append(code);
          i = end + 1;
          continue;
        }
      }
      if (c === '!' && src[i + 1] === '[') {
        const p = MDLib.parseLinkAt(src, i + 1);
        if (p) {
          flush();
          const safe = MDLib.safeUrl(p.url);
          if (safe) {
            const img = doc.createElement('img');
            img.src = safe;
            img.alt = p.label;
            img.setAttribute('loading', 'lazy');
            img.setAttribute('referrerpolicy', 'no-referrer');
            parent.append(img);
          } else {
            parent.append(doc.createTextNode('[image: ' + p.label + ']'));
          }
          i = p.end;
          continue;
        }
      }
      if (c === '[') {
        const p = MDLib.parseLinkAt(src, i);
        if (p) {
          flush();
          const safe = MDLib.safeUrl(p.url);
          if (safe) {
            const a = doc.createElement('a');
            a.href = safe;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = p.label;
            parent.append(a);
          } else {
            parent.append(doc.createTextNode(src.slice(i, p.end)));
          }
          i = p.end;
          continue;
        }
      }
      if (c === '*' || c === '_') {
        const prev = i > 0 ? src[i - 1] : '';
        const next = src[i + 1] || '';
        if (next === c) {
          // strong: **text** or __text__
          const afterOpen = src[i + 2] || '';
          if (!isWord(prev) && prev !== c && !isSpace(afterOpen)) {
            const close = src.indexOf(c + c, i + 2);
            if (close > i + 2) {
              const after = src[close + 2] || '';
              const inner = src.slice(i + 2, close);
              if (!isSpace(src[close - 1]) && !isWord(after) && after !== c && !isSpace(inner[0])) {
                flush();
                const b = doc.createElement('strong');
                b.textContent = inner;
                parent.append(b);
                i = close + 2;
                continue;
              }
            }
          }
        } else if (!isWord(prev) && !isSpace(next)) {
          // emphasis: *text* or _text_
          let j = i + 1;
          let close = -1;
          while ((j = src.indexOf(c, j)) >= 0) {
            const after = src[j + 1] || '';
            if (j > i + 1 && src[j - 1] !== c && !isSpace(src[j - 1]) && !isWord(after) && after !== c) {
              close = j;
              break;
            }
            j++;
          }
          if (close > 0) {
            flush();
            const em = doc.createElement('em');
            em.textContent = src.slice(i + 1, close);
            parent.append(em);
            i = close + 1;
            continue;
          }
        }
      }
      pushText(c);
      i++;
    }
    flush();
    return parent;
  },

  render(el, text) {
    const doc = el.ownerDocument || document;
    el.textContent = '';
    const copyText = (value, btn) => {
      const done = () => {
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
      };
      const fallback = () => {
        const ta = doc.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.append(ta);
        ta.select();
        try { doc.execCommand('copy'); } catch {}
        ta.remove();
        done();
      };
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(done, fallback);
      } else {
        fallback();
      }
    };
    const buildList = (b) => {
      const list = doc.createElement(b.type);
      if (b.type === 'ol' && b.start !== 1) list.start = b.start;
      for (const item of b.items) {
        const li = doc.createElement('li');
        if (typeof item === 'string') {
          MDLib.appendInline(li, item);
        } else if (item && typeof item === 'object') {
          MDLib.appendInline(li, item.text);
          for (const child of item.children || []) li.append(buildList(child));
        }
        list.append(li);
      }
      return list;
    };
    for (const b of MDLib.parse(text)) {
      if (b.type === 'code') {
        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        code.textContent = b.text;
        const btn = doc.createElement('button');
        btn.className = 'copy-btn';
        btn.type = 'button';
        btn.textContent = 'Copy';
        btn.onclick = () => copyText(b.text, btn);
        pre.append(code, btn);
        el.append(pre);
      } else if (b.type === 'heading') {
        const h = doc.createElement('h' + b.level);
        MDLib.appendInline(h, b.text);
        el.append(h);
      } else if (b.type === 'ul' || b.type === 'ol') {
        el.append(buildList(b));
      } else {
        const p = doc.createElement('p');
        MDLib.appendInline(p, b.text);
        el.append(p);
      }
    }
  },
};

const ModelLib = {
  contentText(content) {
    if (content == null) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n');
    }
    return String(content);
  },

  userContent(text, imageUrls) {
    const t = text == null ? '' : String(text);
    const urls = Array.isArray(imageUrls) ? imageUrls : [];
    if (!urls.length) return t;
    const parts = [];
    if (t) parts.push({ type: 'text', text: t });
    for (const u of urls) parts.push({ type: 'image_url', image_url: { url: u } });
    return parts;
  },

  filterModels(list, opts) {
    const o = opts || {};
    const q = String(o.q || '').trim().toLowerCase();
    const favs = Array.isArray(o.favs) ? o.favs : [];
    const filter = o.filter || 'all';
    const sort = o.sort || 'name';
    const out = (Array.isArray(list) ? list : []).filter((m) => {
      if (q) {
        const hay = ((m.name || '') + ' ' + (m.id || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === 'fav') {
        if (favs.indexOf(m.id) < 0) return false;
      } else if (filter === 'free') {
        if (!(Number(m.prompt || 0) === 0 && Number(m.completion || 0) === 0)) return false;
      } else if (filter === 'vision') {
        if (!Array.isArray(m.input_modalities) || m.input_modalities.indexOf('image') < 0) return false;
      }
      return true;
    });
    const byName = (a, b) =>
      String(a.name || a.id || '').localeCompare(String(b.name || b.id || '')) ||
      String(a.id || '').localeCompare(String(b.id || ''));
    if (sort === 'price') {
      // negative price = variable pricing (e.g. openrouter/auto): sort after all real prices
      const price = (m) => { const p = Number(m.prompt || 0); return p < 0 ? Infinity : p; };
      out.sort((a, b) => {
        const pa = price(a), pb = price(b);
        if (pa === pb) return byName(a, b);
        return pa < pb ? -1 : 1;
      });
    } else {
      out.sort(byName);
    }
    return out;
  },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ActivityLib = {
  // Group activity rows into days inside a lookback window ending at the newest row date.
  aggregate(rows, opts) {
    const o = opts || {};
    const days = Number(o.days) > 0 ? Math.floor(Number(o.days)) : 30;
    const model = String(o.model || '').trim().toLowerCase();
    const valid = (Array.isArray(rows) ? rows : [])
      .map((r) => ({ row: r, date: String((r && r.date) || '').slice(0, 10) }))
      .filter((x) => x.row && DATE_RE.test(x.date));
    const zero = { requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, avg: 0 };
    if (!valid.length) return { days: [], total: { ...zero }, byModel: [] };

    let newest = valid[0].date;
    for (const x of valid) if (x.date > newest) newest = x.date;
    const n = newest.split('-').map(Number);
    const startMs = Date.UTC(n[0], n[1] - 1, n[2]) - (days - 1) * 86400000;
    const startMsOf = (date) => {
      const p = date.split('-').map(Number);
      return Date.UTC(p[0], p[1] - 1, p[2]);
    };

    const byDate = new Map();
    const byModelMap = new Map();
    const total = { requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, avg: 0 };
    for (const { row, date } of valid) {
      if (startMsOf(date) < startMs) continue;
      if (model && String(row.model || '').toLowerCase().indexOf(model) < 0) continue;
      if (!byDate.has(date)) {
        byDate.set(date, { date, requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, models: [] });
      }
      const g = byDate.get(date);
      const req = Number(row.requests || 0);
      const prompt = Number(row.prompt_tokens || 0);
      const completion = Number(row.completion_tokens || 0);
      const tok = prompt + completion;
      const usage = Number(row.usage || 0);
      g.requests += req;
      g.tokens += tok;
      g.usage += usage;
      g.prompt_tokens += prompt;
      g.completion_tokens += completion;
      g.models.push(row);
      const name = String(row.model || '').trim() || '(unknown)';
      if (!byModelMap.has(name)) {
        byModelMap.set(name, { model: name, requests: 0, tokens: 0, usage: 0 });
      }
      const gm = byModelMap.get(name);
      gm.requests += req;
      gm.tokens += tok;
      gm.usage += usage;
      total.requests += req;
      total.tokens += tok;
      total.usage += usage;
      total.prompt_tokens += prompt;
      total.completion_tokens += completion;
    }
    total.avg = total.requests > 0 ? total.usage / total.requests : 0;
    const out = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
    for (const d of out) d.models.sort((a, b) => String(a.model || '').localeCompare(String(b.model || '')));
    const byModel = [...byModelMap.values()].sort(
      (a, b) => b.usage - a.usage || a.model.localeCompare(b.model)
    );
    return { days: out, total, byModel };
  },
};

const MetaLib = {
  // Pure startup metadata state: models and key_info load independently.
  initialMeta(online) {
    return {
      online: online !== false,
      models: [],
      modelsStatus: 'idle',
      modelsError: null,
      keyStatus: 'idle',
      key: null,
      keyError: null,
    };
  },

  isAuthError(err) {
    if (!err) return false;
    if (err.unauthorized === true || err.status === 401) return true;
    return /no API key|unauthorized|401|user not found|invalid.*key/i.test(String((err && err.message) || err));
  },

  classifyError(err, online) {
    const raw = err && err.message != null ? err.message : err;
    const message = String(raw == null || raw === '' ? 'Unknown error' : raw);
    if (MetaLib.isAuthError(err)) return { kind: 'auth', message, retryable: false };
    if (online === false || (err && err.offline === true)) {
      return { kind: 'offline', message, retryable: true };
    }
    const network = /failed to fetch|fetch failed|networkerror|network error|load failed|net::err|err_internet_disconnected|err_network|econnrefused|econnreset|enotfound|timed out|timeout/i.test(message);
    if (network || (err && err.name === 'TypeError' && err.status == null)) {
      return { kind: 'offline', message, retryable: true };
    }
    if (err && err.status != null) {
      return { kind: 'http', status: Number(err.status), message, retryable: true };
    }
    return { kind: 'error', message, retryable: true };
  },

  reduceMeta(state, action) {
    const s = state || MetaLib.initialMeta();
    const a = action || {};
    switch (a.type) {
      case 'models-start':
        return { ...s, modelsStatus: 'loading', modelsError: null };
      case 'models-ok':
        return { ...s, models: Array.isArray(a.models) ? a.models : [], modelsStatus: 'ready', modelsError: null };
      case 'models-error':
        return {
          ...s,
          modelsStatus: 'error',
          modelsError: a.error || { kind: 'error', message: 'Failed to load models', retryable: true },
        };
      case 'key-start':
        return { ...s, keyStatus: 'loading', keyError: null };
      case 'key-ok':
        return { ...s, key: a.key || null, keyStatus: 'ready', keyError: null };
      case 'key-error':
        return {
          ...s,
          key: null,
          keyStatus: 'error',
          keyError: a.error || { kind: 'error', message: 'Failed to load key info', retryable: true },
        };
      case 'online':
        return { ...s, online: a.online !== false };
      default:
        return s;
    }
  },
};

const LogLib = {
  filter(logs, q) {
    const list = Array.isArray(logs) ? logs : [];
    const needle = String(q == null ? '' : q).trim().toLowerCase();
    if (!needle) return list.slice();
    return list.filter((e) => {
      if (!e) return false;
      return ['prompt', 'reply', 'reasoning', 'model']
        .some((k) => String(e[k] == null ? '' : e[k]).toLowerCase().indexOf(needle) >= 0);
    });
  },

  totals(logs) {
    const list = Array.isArray(logs) ? logs : [];
    let tokens = 0, cost = 0;
    for (const e of list) {
      if (!e) continue;
      if (e.tokens != null && !isNaN(Number(e.tokens))) tokens += Number(e.tokens);
      if (e.cost != null && !isNaN(Number(e.cost))) cost += Number(e.cost);
    }
    return { count: list.length, tokens, cost };
  },
};

const StorageLib = {
  // Parse a JSON storage value that must be an array; corrupt or wrong-shaped data yields [].
  safeParseArray(raw) {
    if (typeof raw !== 'string' || !raw) return [];
    try {
      const value = JSON.parse(raw);
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  },

  isQuotaError(e) {
    if (!e) return false;
    return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014;
  },

  // localStorage write that never throws. Returns false on any error; invokes
  // onQuotaError only for quota failures.
  write(storage, key, value, onQuotaError) {
    try {
      storage.setItem(key, value);
      return true;
    } catch (e) {
      if (StorageLib.isQuotaError(e) && typeof onQuotaError === 'function') onQuotaError(e);
      return false;
    }
  },

  // Return a copy of conversations with base64 image parts removed from older
  // user messages. With keepLatest, the newest user message per conversation
  // keeps its images. The input is not mutated.
  stripImageData(convs, opts) {
    const keepLatest = !!(opts && opts.keepLatest);
    const list = Array.isArray(convs) ? convs : [];
    return list.map((c) => {
      const msgs = c && Array.isArray(c.messages) ? c.messages : [];
      let lastUser = -1;
      if (keepLatest) {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i] && msgs[i].role === 'user') { lastUser = i; break; }
        }
      }
      const messages = msgs.map((m, i) => {
        if (!m || !Array.isArray(m.content)) return m;
        if (!m.content.some((p) => p && p.type === 'image_url')) return m;
        if (keepLatest && i === lastUser) return m;
        const parts = m.content.filter((p) => !(p && p.type === 'image_url'));
        return { ...m, content: parts.length ? parts : '' };
      });
      return { ...c, messages };
    });
  },
};

const SseLib = {
  // Parses one SSE line from a preview chat stream. Pure; returns null for
  // ignorable lines, malformed/truncated JSON, or `[DONE]` without payload.
  parseLine(line) {
    if (typeof line !== 'string' || !line.startsWith('data:')) return null;
    const p = line.slice(5).trim();
    if (!p) return null;
    if (p === '[DONE]') return { type: 'done' };
    let ev;
    try { ev = JSON.parse(p); } catch { return null; }
    if (!ev || typeof ev !== 'object') return null;
    if (ev.error != null) {
      const hasDetail = ev.error && (ev.error.message != null || ev.error.code != null);
      if (hasDetail) return { type: 'error', message: ev.error.message || String(ev.error) };
    }
    const choice = ev.choices && ev.choices[0];
    if (!choice) return null;
    const d = choice.delta || {};
    const out = { type: 'delta', id: ev.id || '', content: d.content || '', reasoning: d.reasoning || '' };
    if (choice.finish_reason != null) out.finish_reason = choice.finish_reason;
    if (ev.usage) out.usage = ev.usage;
    return out;
  },
};

const BackLib = {
  // Route a hardware/gesture back press to the innermost dismissible UI layer.
  route(state) {
    const s = state || {};
    if (s.sheetOpen) return s.logDetail ? 'log-list' : 'close-sheet';
    if (s.tokenOpen && s.tokenDismissable) return 'hide-token';
    if (s.streaming) return 'stop-stream';
    return 'default';
  },
};

const UtilLib = {
  // True when the scroll container is within `threshold` px of its bottom.
  nearBottom(scrollTop, clientHeight, scrollHeight, threshold) {
    const t = Number(threshold);
    const limit = Number.isFinite(t) ? t : 60;
    const distance = Number(scrollHeight) - Number(scrollTop) - Number(clientHeight);
    return distance <= limit;
  },

  // Debounce wrapper: last call wins after `ms` of quiet; supports .cancel().
  debounce(fn, ms) {
    const wait = Math.max(0, Number(ms) || 0);
    let timer = null;
    let lastArgs = null;
    let lastThis = null;
    function debounced(...args) {
      lastArgs = args;
      lastThis = this;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const a = lastArgs;
        const th = lastThis;
        lastArgs = lastThis = null;
        fn.apply(th, a);
      }, wait);
    }
    debounced.cancel = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      lastArgs = lastThis = null;
    };
    return debounced;
  },
};

globalThis.MDLib = MDLib;
globalThis.ModelLib = ModelLib;
globalThis.ActivityLib = ActivityLib;
globalThis.LogLib = LogLib;
globalThis.StorageLib = StorageLib;
globalThis.SseLib = SseLib;
globalThis.BackLib = BackLib;
globalThis.MetaLib = MetaLib;
globalThis.UtilLib = UtilLib;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MDLib, ModelLib, ActivityLib, LogLib, StorageLib, SseLib, BackLib, MetaLib, UtilLib };
}
