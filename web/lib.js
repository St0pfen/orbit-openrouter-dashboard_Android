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

function pricingNum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

const ModelLib = {
  pricingNum,

  isFree(m) {
    const row = m || {};
    return ['prompt', 'completion', 'request'].every((k) => pricingNum(row[k]) === 0);
  },

  priceLabel(m) {
    const row = m || {};
    const p = pricingNum(row.prompt);
    const c = pricingNum(row.completion);
    const r = pricingNum(row.request);
    if (p < 0 || c < 0 || r < 0) return 'variable pricing';
    if (p === 0 && c === 0) {
      if (r === 0) return 'free';
      if (!Number.isFinite(r)) return 'pricing unavailable';
    }
    if (!Number.isFinite(p) || !Number.isFinite(c)) return 'pricing unavailable';
    const fmt = (v) => '$' + (v * 1e6).toFixed(2);
    return fmt(p) + ' in / ' + fmt(c) + ' out per 1M';
  },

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
        if (!ModelLib.isFree(m)) return false;
      } else if (filter === 'vision') {
        if (!Array.isArray(m.input_modalities) || m.input_modalities.indexOf('image') < 0) return false;
      }
      return true;
    });
    const byName = (a, b) =>
      String(a.name || a.id || '').localeCompare(String(b.name || b.id || '')) ||
      String(a.id || '').localeCompare(String(b.id || ''));
    if (sort === 'price') {
      // Missing/NaN and negative (variable) prices sort after all real prices
      const price = (m) => {
        const p = pricingNum(m && m.prompt);
        return Number.isFinite(p) && p >= 0 ? p : Infinity;
      };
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

const DAY_MS = 86400000;
const dayMs = (date) => {
  const p = date.split('-').map(Number);
  return Date.UTC(p[0], p[1] - 1, p[2]);
};
const dayStr = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
};

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const ActivityLib = {
  isValidDate,

  // True when there is no cached fetch or the cache is older than ttlMs.
  needsRefresh(fetchedAt, now, ttlMs) {
    if (fetchedAt == null || !Number.isFinite(Number(fetchedAt))) return true;
    const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 0;
    const t = now == null ? Date.now() : Number(now);
    return t - Number(fetchedAt) >= ttl;
  },

  // Group activity rows into UTC days inside a lookback window ending at today
  // (UTC). Missing days inside the window are filled with zero entries.
  aggregate(rows, opts) {
    const o = opts || {};
    const days = Number(o.days) > 0 ? Math.floor(Number(o.days)) : 30;
    const model = String(o.model || '').trim().toLowerCase();
    const valid = (Array.isArray(rows) ? rows : [])
      .map((r) => ({ row: r, date: String((r && r.date) || '').slice(0, 10) }))
      .filter((x) => x.row && isValidDate(x.date));
    const zero = {
      requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0,
      reasoning_tokens: 0, cached_tokens: 0, avg: 0,
    };
    const total = { ...zero };
    if (!valid.length) return { days: [], total, byModel: [] };

    let todayMs;
    if (typeof o.today === 'string' && isValidDate(o.today)) {
      todayMs = dayMs(o.today);
    } else if (o.today instanceof Date && !isNaN(o.today.getTime())) {
      todayMs = Date.UTC(o.today.getUTCFullYear(), o.today.getUTCMonth(), o.today.getUTCDate());
    } else {
      const now = new Date();
      todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    }
    const startMs = todayMs - (days - 1) * DAY_MS;

    const byDate = new Map();
    const byModelMap = new Map();
    let included = 0;
    for (const { row, date } of valid) {
      const ms = dayMs(date);
      if (ms < startMs || ms > todayMs) continue;
      if (model && String(row.model || '').toLowerCase().indexOf(model) < 0) continue;
      included++;
      if (!byDate.has(date)) {
        byDate.set(date, {
          date, requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0,
          reasoning_tokens: 0, cached_tokens: 0, models: [],
        });
      }
      const g = byDate.get(date);
      const req = Number(row.requests || 0);
      const prompt = Number(row.prompt_tokens || 0);
      const completion = Number(row.completion_tokens || 0);
      const reasoning = Number(row.reasoning_tokens || 0);
      const cached = Number(row.cached_tokens || 0);
      const tok = prompt + completion;
      const usage = Number(row.usage || 0);
      g.requests += req;
      g.tokens += tok;
      g.usage += usage;
      g.prompt_tokens += prompt;
      g.completion_tokens += completion;
      g.reasoning_tokens += reasoning;
      g.cached_tokens += cached;
      g.models.push(row);
      const name = String(row.model || '').trim() || '(unknown)';
      if (!byModelMap.has(name)) {
        byModelMap.set(name, {
          model: name, requests: 0, tokens: 0, usage: 0, reasoning_tokens: 0, cached_tokens: 0,
        });
      }
      const gm = byModelMap.get(name);
      gm.requests += req;
      gm.tokens += tok;
      gm.usage += usage;
      gm.reasoning_tokens += reasoning;
      gm.cached_tokens += cached;
      total.requests += req;
      total.tokens += tok;
      total.usage += usage;
      total.prompt_tokens += prompt;
      total.completion_tokens += completion;
      total.reasoning_tokens += reasoning;
      total.cached_tokens += cached;
    }
    total.avg = total.requests > 0 ? total.usage / total.requests : 0;
    const byModel = [...byModelMap.values()].sort(
      (a, b) => b.usage - a.usage || a.model.localeCompare(b.model)
    );
    if (!included) return { days: [], total, byModel };
    for (let ms = startMs; ms <= todayMs; ms += DAY_MS) {
      const date = dayStr(ms);
      if (!byDate.has(date)) {
        byDate.set(date, { date, requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cached_tokens: 0, models: [] });
      }
    }
    const out = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
    for (const d of out) d.models.sort((a, b) => String(a.model || '').localeCompare(String(b.model || '')));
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
    const status = err && err.status != null ? Number(err.status) : null;
    const rateLimited = status === 429 || /(^|\D)429(\D|$)|rate limit|too many requests/i.test(message);
    if (rateLimited) {
      const ra = err && Number.isFinite(Number(err.retryAfterMs)) && err.retryAfterMs != null
        ? Number(err.retryAfterMs)
        : RateLib.parseRetryAfterMessage(message);
      return { kind: 'rate_limit', status: 429, message, retryable: true, retryAfterMs: ra };
    }
    if (status != null) {
      return { kind: 'http', status, message, retryable: true };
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

  // True when a finished stream deserves a log entry, including streams the
  // user cancelled: keep it if any content/reasoning or usage was received.
  shouldLogStream(state) {
    const s = state || {};
    if (s.failed) return false;
    const hasContent = !!(s.content || s.reasoning);
    const u = s.usage;
    const hasUsage = !!(u && typeof u === 'object' && (
      u.total_tokens != null || u.prompt_tokens != null ||
      u.completion_tokens != null || u.cost != null
    ));
    return hasContent || hasUsage;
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

const CacheLib = {
  // Persist a value with a fetchedAt timestamp for offline fallback.
  // Never throws; returns false when storage rejects the write or data is missing.
  cacheSet(storage, key, data, now) {
    if (!storage || typeof storage.setItem !== 'function' || data === undefined) return false;
    const t = now == null ? Date.now() : Number(now);
    if (!Number.isFinite(t)) return false;
    let raw;
    try {
      raw = JSON.stringify({ v: data, fetchedAt: t });
    } catch {
      return false;
    }
    return StorageLib.write(storage, key, raw);
  },

  // Read a cached value. Corrupt or wrong-shaped entries yield null.
  // stale is true when age >= ttlMs; data is still returned so callers can
  // show it with an explicit cached/stale indicator.
  cacheGet(storage, key, now, ttlMs) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    let raw;
    try {
      raw = storage.getItem(key);
    } catch {
      return null;
    }
    if (typeof raw !== 'string' || !raw) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const fetchedAt = parsed.fetchedAt;
    if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) return null;
    if (!Object.prototype.hasOwnProperty.call(parsed, 'v') || parsed.v === undefined) return null;
    const t = now == null ? Date.now() : Number(now);
    const ageMs = Number.isFinite(t) ? Math.max(0, t - fetchedAt) : 0;
    const ttl = Number(ttlMs);
    const stale = Number.isFinite(ttl) && ttl > 0 ? ageMs >= ttl : false;
    return { data: parsed.v, fetchedAt, stale, ageMs };
  },

  // Whitelist of non-secret key info fields safe to persist locally.
  sanitizeKeyInfo(k) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) return null;
    const fields = [
      'label', 'usage_daily', 'usage_weekly', 'usage_monthly',
      'limit', 'limit_remaining', 'limit_reset', 'expires_at',
      'is_provisioning_key', 'is_management_key', 'is_free_tier',
      'include_byok_in_limit', 'byok_usage_daily', 'byok_usage_weekly',
      'byok_usage_monthly',
    ];
    const out = {};
    for (const f of fields) {
      if (Object.prototype.hasOwnProperty.call(k, f) && k[f] !== undefined) out[f] = k[f];
    }
    return out;
  },

  // Local HH:MM label for cached/stale indicators.
  formatCachedTime(ts) {
    const n = Number(ts);
    if (ts == null || !Number.isFinite(n)) return '';
    const d = new Date(n);
    if (isNaN(d.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return p(d.getHours()) + ':' + p(d.getMinutes());
  },
};

const SseLib = {
  // Pull annotations from a stream chunk (delta, message or top-level).
  annotationsOf(ev) {
    if (!ev || typeof ev !== 'object') return null;
    const choice = ev.choices && ev.choices[0];
    const delta = choice && choice.delta;
    const message = choice && choice.message;
    const found = [];
    for (const holder of [delta, message, ev]) {
      if (!holder || typeof holder !== 'object') continue;
      for (const key of ['annotations', 'citations']) {
        if (Array.isArray(holder[key]) && holder[key].length) found.push(...holder[key]);
      }
    }
    return found.length ? found : null;
  },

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
    if (!choice) {
      const anns = SseLib.annotationsOf(ev);
      return anns ? { type: 'annotations', annotations: anns } : null;
    }
    const d = choice.delta || {};
    const out = { type: 'delta', id: ev.id || '', content: d.content || '', reasoning: d.reasoning || '' };
    if (choice.finish_reason != null) out.finish_reason = choice.finish_reason;
    if (ev.usage) out.usage = ev.usage;
    const annotations = SseLib.annotationsOf(ev);
    if (annotations) out.annotations = annotations;
    return out;
  },
};

const BackLib = {
  // Route a hardware/gesture back press to the innermost dismissible UI layer.
  route(state) {
    const s = state || {};
    if (s.sheetOpen) {
      if (s.logDetail) return 'log-list';
      if (s.endpointDetail) return 'endpoint-list';
      return 'close-sheet';
    }
    if (s.tokenOpen && s.tokenDismissable) return 'hide-token';
    if (s.streaming) return 'stop-stream';
    return 'default';
  },
};

const A11yLib = {
  // Accessible name for the favourite toggle, including model name and state.
  starLabel(name, pressed) {
    const label = String(name == null ? '' : name).trim() || 'model';
    return (pressed ? 'Remove ' : 'Add ') + label + (pressed ? ' from favourites' : ' to favourites');
  },

  // aria-pressed value for toggle chips.
  chipPressed(activeId, id) {
    return String(activeId) === String(id);
  },

  // Keyboard keys that activate a role="button" element.
  isActivationKey(key) {
    return key === 'Enter' || key === ' ' || key === 'Spacebar';
  },

  // Short status text for the polite live region (never streamed content).
  liveMessage(kind) {
    const map = {
      start: 'Assistant is responding',
      done: 'Response complete',
      stopped: 'Response stopped',
      error: 'Request failed',
    };
    return map[kind] || '';
  },

  // Accessible name for a chat pin toggle, including chat title and state.
  chatPinLabel(name, pressed) {
    const label = String(name == null ? '' : name).trim();
    return (pressed ? 'Unpin' : 'Pin') + ' chat' + (label ? ' ' + label : '');
  },
};

const ChatLib = {
  // Whether switching chats, starting a new chat or changing the model is
  // safe. A running stream owns its captured chat/model, so leave the UI
  // locked until the reply finishes or is stopped.
  canMutate(streaming) {
    return !streaming;
  },

  // Display title for a chat: the custom title when set, otherwise a short
  // single-line excerpt of the first user message. Tolerates legacy chats
  // without title/messages.
  chatTitle(c) {
    if (!c || typeof c !== 'object') return 'Empty chat';
    const custom = typeof c.title === 'string' ? c.title.trim() : '';
    if (custom) return custom;
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const first = msgs.find((m) => m && m.role === 'user');
    const text = first ? ModelLib.contentText(first.content).replace(/\s+/g, ' ').trim() : '';
    return text ? text.slice(0, 60) : 'Empty chat';
  },

  // Chats whose title or any message text contains the query (case-insensitive).
  // An empty query returns a copy of all chats.
  filterChats(convs, q) {
    const list = Array.isArray(convs) ? convs : [];
    const query = String(q == null ? '' : q).trim().toLowerCase();
    if (!query) return list.slice();
    return list.filter((c) => {
      if (!c) return false;
      if (ChatLib.chatTitle(c).toLowerCase().includes(query)) return true;
      const msgs = Array.isArray(c.messages) ? c.messages : [];
      return msgs.some((m) => m && ModelLib.contentText(m.content).toLowerCase().includes(query));
    });
  },

  // Pinned chats first, then newest updatedAt. Missing/invalid timestamps sort
  // last; ties keep their existing order. Does not mutate the input.
  sortChats(convs) {
    const list = Array.isArray(convs) ? convs : [];
    const rank = (c, i) => {
      const t = Number(c && c.updatedAt);
      return {
        pinned: c && c.pinned ? 1 : 0,
        updatedAt: Number.isFinite(t) && t > 0 ? t : 0,
        i,
      };
    };
    return list
      .map((c, i) => ({ c, r: rank(c, i) }))
      .sort((a, b) => {
        if (a.r.pinned !== b.r.pinned) return b.r.pinned - a.r.pinned;
        if (a.r.updatedAt !== b.r.updatedAt) return b.r.updatedAt - a.r.updatedAt;
        return a.r.i - b.r.i;
      })
      .map((x) => x.c);
  },

  // Copy of the conversation list without the chat with the given id.
  removeConv(convs, id) {
    const list = Array.isArray(convs) ? convs : [];
    if (id == null) return list.slice();
    return list.filter((c) => !c || c.id !== id);
  },
};

const OptionsLib = {
  PLACEHOLDER_RE: /\{([A-Za-z0-9_.-]+)\}/g,
  REASONING_EFFORTS: ['low', 'medium', 'high'],

  // Replace {name} placeholders whose value is known; unknown placeholders stay
  // in place so the user can fill them in the composer.
  renderTemplate(text, vars) {
    const src = String(text == null ? '' : text);
    const v = vars || {};
    return src.replace(/\{([A-Za-z0-9_.-]+)\}/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(v, name) && v[name] != null ? String(v[name]) : m);
  },

  // Unique placeholder names in order of first appearance.
  placeholders(text) {
    const src = String(text == null ? '' : text);
    const out = [];
    for (const m of src.matchAll(/\{([A-Za-z0-9_.-]+)\}/g)) {
      if (out.indexOf(m[1]) < 0) out.push(m[1]);
    }
    return out;
  },

  // Bounds of the first {placeholder} in text, or null.
  firstPlaceholder(text) {
    const src = String(text == null ? '' : text);
    const m = /\{([A-Za-z0-9_.-]+)\}/.exec(src);
    if (!m) return null;
    return { name: m[1], start: m.index, end: m.index + m[0].length };
  },

  // First message for the payload from a selected system prompt profile.
  buildSystemMessage(text) {
    const t = String(text == null ? '' : text).trim();
    if (!t) return null;
    return { role: 'system', content: t };
  },

  // Keep only supported, in-range chat parameters. Numeric strings are coerced;
  // empty or invalid values are dropped so they are never sent upstream.
  filterParams(raw) {
    const p = raw || {};
    const num = (v) => {
      if (v == null || v === '' || typeof v === 'boolean') return NaN;
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    };
    const out = {};
    const t = num(p.temperature);
    if (Number.isFinite(t) && t >= 0 && t <= 2) out.temperature = t;
    const tp = num(p.top_p);
    if (Number.isFinite(tp) && tp >= 0 && tp <= 1) out.top_p = tp;
    const m = num(p.max_completion_tokens);
    if (Number.isFinite(m) && m >= 1 && Math.floor(m) === m && m <= 10000000) out.max_completion_tokens = m;
    const s = num(p.seed);
    if (Number.isFinite(s) && Math.floor(s) === s && Math.abs(s) <= 2147483647) out.seed = s;
    const re = String(p.reasoning_effort == null ? '' : p.reasoning_effort).trim().toLowerCase();
    if (OptionsLib.REASONING_EFFORTS.indexOf(re) >= 0) out.reasoning_effort = re;
    return out;
  },

  // Map filtered params to Tauri command argument names.
  tauriArgs(params) {
    const p = params || {};
    const out = {};
    if (p.temperature != null) out.temperature = p.temperature;
    if (p.top_p != null) out.topP = p.top_p;
    if (p.max_completion_tokens != null) out.maxCompletionTokens = p.max_completion_tokens;
    if (p.seed != null) out.seed = p.seed;
    if (p.reasoning_effort != null) out.reasoningEffort = p.reasoning_effort;
    return out;
  },

  // Snippet search over title and text; empty query returns a copy of the list.
  filterSnippets(list, q) {
    const items = Array.isArray(list) ? list : [];
    const needle = String(q == null ? '' : q).trim().toLowerCase();
    if (!needle) return items.slice();
    return items.filter((s) => s && (
      String(s.title || '').toLowerCase().indexOf(needle) >= 0 ||
      String(s.text || '').toLowerCase().indexOf(needle) >= 0
    ));
  },

  // Insert snippet text at the composer cursor. Returns the new text plus the
  // selection range for the first placeholder name (or a caret after the snippet).
  insertSnippet(value, cursor, snippet) {
    const src = String(value == null ? '' : value);
    const snip = String(snippet == null ? '' : snippet);
    const n = Number(cursor);
    const pos = Number.isFinite(n) ? Math.max(0, Math.min(src.length, Math.floor(n))) : src.length;
    const text = src.slice(0, pos) + snip + src.slice(pos);
    const ph = OptionsLib.firstPlaceholder(snip);
    if (ph) return { text, start: pos + ph.start + 1, end: pos + ph.end - 1 };
    const caret = pos + snip.length;
    return { text, start: caret, end: caret };
  },

  // Body for POST /generation/{id}/feedback; only thumbs up/down are valid.
  feedbackBody(rating) {
    if (rating !== 'up' && rating !== 'down') throw new Error('invalid rating');
    return { rating };
  },

  // Model id that references an OpenRouter preset as `@preset/<slug>`.
  presetModel(preset) {
    const raw = typeof preset === 'string'
      ? preset
      : preset && typeof preset === 'object'
        ? (preset.slug || preset.id || '')
        : '';
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    return s.indexOf('@preset/') === 0 ? s : '@preset/' + s.replace(/^\/+/, '');
  },

  // Read-only normalization of GET /keys for the key management sheet.
  summarizeKeys(payload) {
    const rows = Array.isArray(payload)
      ? payload
      : payload && Array.isArray(payload.data)
        ? payload.data
        : [];
    const keys = rows
      .filter((k) => k && typeof k === 'object')
      .map((k) => ({
        hash: typeof k.hash === 'string' ? k.hash : '',
        label: (typeof k.label === 'string' && k.label.trim()) || (typeof k.name === 'string' && k.name.trim()) || 'Untitled',
        usage: Number.isFinite(Number(k.usage)) && k.usage != null ? Number(k.usage) : 0,
        limit: k.limit == null ? null : Number(k.limit),
        limit_remaining: k.limit_remaining == null ? null : Number(k.limit_remaining),
        disabled: k.disabled === true,
        expires: k.expires_at || k.expires || null,
      }));
    return {
      total: keys.length,
      disabled: keys.filter((k) => k.disabled).length,
      keys,
    };
  },
};

Object.assign(ChatLib, {
  // OpenRouter server-tool entry for web search, or null when disabled.
  toolOptions(webSearch) {
    return webSearch ? [{ type: 'openrouter:web_search' }] : null;
  },

  // Copy a chat request body and attach the server tools array when enabled.
  toolRequestBody(base, webSearch) {
    const body = { ...(base || {}) };
    const tools = this.toolOptions(webSearch);
    if (tools) body.tools = tools;
    else delete body.tools;
    return body;
  },

  // Model metadata gates the toggle only when supported_parameters is known.
  modelSupportsTools(model) {
    if (!model || !Array.isArray(model.supported_parameters)) return true;
    return model.supported_parameters.includes('tools');
  },

  // Extra server-tool cost from usage, when the upstream reports one.
  toolCost(usage) {
    if (!usage || typeof usage !== 'object') return null;
    const cd = usage.cost_details && typeof usage.cost_details === 'object' ? usage.cost_details : {};
    const candidates = [
      cd.web_search, cd.web_search_cost, cd.server_tool_cost, cd.tool_cost,
      usage.web_search_cost, usage.tool_cost,
    ];
    for (const v of candidates) {
      if (v == null || v === '' || typeof v === 'boolean') continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return null;
  },

  // Normalize url_citation annotations / citations into safe https sources.
  // Accepts an annotations array or an object carrying annotations/citations.
  extractSources(input) {
    const lists = [];
    if (Array.isArray(input)) lists.push(input);
    else if (input && typeof input === 'object') {
      for (const key of ['annotations', 'citations', 'sources']) {
        if (Array.isArray(input[key])) lists.push(input[key]);
      }
    }
    const seen = new Map();
    for (const list of lists) {
      for (const item of list) {
        let raw = item;
        if (item && typeof item === 'object' && item.url_citation && typeof item.url_citation === 'object') {
          raw = item.url_citation;
        }
        if (typeof raw === 'string') raw = { url: raw };
        if (!raw || typeof raw !== 'object') continue;
        const url = MDLib.safeUrl(raw.url);
        if (!url) continue;
        const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '';
        if (!seen.has(url)) seen.set(url, title);
        else if (!seen.get(url) && title) seen.set(url, title);
      }
    }
    return Array.from(seen, ([url, title]) => ({ url, title }));
  },
});

const RoutingLib = {
  SORTS: ['price', 'latency', 'throughput'],
  PROVIDER_SLUG_RE: /^[a-z0-9][a-z0-9._-]*$/i,

  _slugList(value, field, errors) {
    const raw = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
    const out = [];
    for (const item of raw) {
      const s = String(item == null ? '' : item).trim().replace(/^!/, '').toLowerCase();
      if (!s) continue;
      if (!RoutingLib.PROVIDER_SLUG_RE.test(s)) {
        errors.push(field + ': invalid provider "' + s + '"');
        continue;
      }
      if (out.indexOf(s) < 0) out.push(s);
    }
    return out;
  },

  _priceNumber(v) {
    if (v == null || v === '' || typeof v === 'boolean') return NaN;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  },

  // Validated OpenRouter `provider` object for the chat request body, or null
  // when nothing active remains. Errors are returned alongside the valid part.
  validate(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const errors = [];
    const p = {};
    const sort = String(r.sort == null ? '' : r.sort).trim().toLowerCase();
    if (sort) {
      if (RoutingLib.SORTS.indexOf(sort) >= 0) p.sort = sort;
      else errors.push('sort: must be price, latency or throughput');
    }
    const only = RoutingLib._slugList(r.only, 'only', errors);
    if (only.length) p.only = only;
    const ignore = RoutingLib._slugList(r.ignore, 'ignore', errors);
    if (ignore.length) p.ignore = ignore;
    for (const key of ['allow_fallbacks', 'zdr']) {
      const v = r[key];
      if (v == null || v === '') continue;
      if (typeof v === 'boolean') p[key] = v;
      else errors.push(key + ': must be true or false');
    }
    const dc = String(r.data_collection == null ? '' : r.data_collection).trim().toLowerCase();
    if (dc) {
      if (dc === 'deny' || dc === 'allow') p.data_collection = dc;
      else errors.push('data_collection: must be allow or deny');
    }
    const mp = r.max_price;
    if (mp != null && mp !== '') {
      if (typeof mp === 'object' && !Array.isArray(mp)) {
        const out = {};
        for (const key of ['prompt', 'completion', 'request', 'image']) {
          if (mp[key] == null || mp[key] === '') continue;
          const n = RoutingLib._priceNumber(mp[key]);
          if (Number.isFinite(n)) out[key] = n;
          else errors.push('max_price.' + key + ': must be a non-negative number');
        }
        if (Object.keys(out).length) p.max_price = out;
      } else {
        const n = RoutingLib._priceNumber(mp);
        if (Number.isFinite(n)) p.max_price = { prompt: n, completion: n };
        else errors.push('max_price: must be a non-negative number');
      }
    }
    const provider = Object.keys(p).length ? p : null;
    return { ok: errors.length === 0, errors, provider };
  },

  // Provider object for the request body, or null when no routing is active.
  buildProvider(raw) {
    return RoutingLib.validate(raw).provider;
  },

  // Human-readable hint for the options sheet; empty when routing is inactive.
  summary(raw) {
    const p = RoutingLib.buildProvider(raw);
    if (!p) return '';
    const parts = [];
    if (p.sort) parts.push('Sort: ' + p.sort);
    if (p.only) parts.push('Only: ' + p.only.join(', '));
    if (p.ignore) parts.push('Ignore: ' + p.ignore.join(', '));
    if (p.allow_fallbacks === false) parts.push('No fallbacks');
    if (p.data_collection) parts.push('Data collection: ' + p.data_collection);
    if (p.zdr === true) parts.push('ZDR');
    if (p.max_price) {
      const pr = p.max_price;
      if (pr.prompt != null && pr.completion != null && pr.prompt !== pr.completion) {
        parts.push('Max $' + pr.prompt + ' / $' + pr.completion + ' per M');
      } else {
        const one = pr.prompt != null ? pr.prompt : pr.completion;
        if (one != null) parts.push('Max $' + one + '/M');
      }
    }
    return parts.join(' \u00b7 ');
  },
};
const ChatCostLib = {
  // Total cost, tokens and assistant answers for a conversation. Accepts a
  // chat object or a messages array; only assistant messages carry usage in
  // chat history. Legacy messages without usage still count as answers.
  convCost(conv) {
    const msgs = Array.isArray(conv)
      ? conv
      : (conv && Array.isArray(conv.messages) ? conv.messages : []);
    let cost = 0, tokens = 0, answers = 0;
    for (const m of msgs) {
      if (!m || m.role !== 'assistant') continue;
      answers++;
      const u = m.usage;
      if (!u || typeof u !== 'object') continue;
      if (u.cost != null && u.cost !== '' && typeof u.cost !== 'boolean') {
        const c = Number(u.cost);
        if (Number.isFinite(c)) cost += c;
      }
      if (u.total_tokens != null && u.total_tokens !== '' && typeof u.total_tokens !== 'boolean') {
        const t = Number(u.total_tokens);
        if (Number.isFinite(t)) { tokens += t; continue; }
      }
      for (const k of ['prompt_tokens', 'completion_tokens']) {
        const v = u[k];
        if (v == null || v === '' || typeof v === 'boolean') continue;
        const n = Number(v);
        if (Number.isFinite(n)) tokens += n;
      }
    }
    return { cost, tokens, answers };
  },

  // Pinned chats first, then highest conversation cost, then newest updatedAt;
  // ties keep their existing order. Does not mutate the input.
  sortByCost(convs) {
    const list = Array.isArray(convs) ? convs : [];
    const rank = (c, i) => ({
      pinned: c && c.pinned ? 1 : 0,
      cost: ChatCostLib.convCost(c).cost,
      updatedAt: (() => {
        const t = Number(c && c.updatedAt);
        return Number.isFinite(t) && t > 0 ? t : 0;
      })(),
      i,
    });
    return list
      .map((c, i) => ({ c, r: rank(c, i) }))
      .sort((a, b) => {
        if (a.r.pinned !== b.r.pinned) return b.r.pinned - a.r.pinned;
        if (a.r.cost !== b.r.cost) return b.r.cost - a.r.cost;
        if (a.r.updatedAt !== b.r.updatedAt) return b.r.updatedAt - a.r.updatedAt;
        return a.r.i - b.r.i;
      })
      .map((x) => x.c);
  },
};
const convCost = ChatCostLib.convCost;

const StreamLib = {
  // True when an assistant message already holds visible streamed output.
  isPartialAnswer(msg) {
    if (!msg || typeof msg !== 'object') return false;
    const content = typeof msg.content === 'string' ? msg.content : '';
    const reasoning = typeof msg.reasoning === 'string' ? msg.reasoning : '';
    return content.trim().length > 0 || reasoning.trim().length > 0;
  },

  // Messages after a failed stream: keep a non-empty partial answer and append
  // an error entry; otherwise drop the empty assistant message. Pure.
  afterStreamError(messages, msg, errorText) {
    const list = Array.isArray(messages) ? messages : [];
    const text = String(errorText == null ? '' : errorText).trim() || 'request failed';
    const out = [];
    for (const m of list) {
      if (m === msg) {
        if (this.isPartialAnswer(msg)) {
          out.push({ ...msg, streaming: false });
        }
      } else {
        out.push(m);
      }
    }
    out.push({ role: 'error', content: text });
    return out;
  },

  // Draft to put back into the composer after an auth error. Saved text and
  // images are restored only when the user has not typed/attached something new.
  restoreDraft(current, saved) {
    const cur = current || {};
    const prev = saved || {};
    const curText = typeof cur.text === 'string' ? cur.text : '';
    const savedText = typeof prev.text === 'string' ? prev.text : '';
    const curImages = Array.isArray(cur.images) ? cur.images : [];
    const savedImages = Array.isArray(prev.images) ? prev.images : [];
    return {
      text: curText.trim() ? curText : savedText,
      images: curImages.length ? curImages.slice() : savedImages.slice(),
    };
  },
};

const RateLib = {
  // Parse an HTTP Retry-After header (seconds or HTTP-date) into milliseconds.
  // Returns null when absent/invalid; never negative.
  parseRetryAfter(value, nowMs) {
    if (value == null) return null;
    const s = String(value).trim();
    if (!s) return null;
    if (/^-?\d+(\.\d+)?$/.test(s)) {
      if (s.startsWith('-')) return null;
      return Math.max(0, Math.round(Number(s) * 1000));
    }
    const t = Date.parse(s);
    if (isNaN(t)) return null;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    return Math.max(0, t - now);
  },

  // Pull a "retry after Ns" hint out of a backend error message.
  parseRetryAfterMessage(message) {
    if (message == null) return null;
    const m = String(message).match(/retry after\s+(\d+(?:\.\d+)?)\s*s/i);
    return m ? Math.max(0, Math.round(Number(m[1]) * 1000)) : null;
  },

  // Exponential backoff with bounded additive jitter. `rand` returns [0,1).
  backoffDelay(attempt, opts) {
    const o = opts || {};
    const base = Number(o.baseMs) > 0 ? Number(o.baseMs) : 1000;
    const max = Number(o.maxMs) > 0 ? Number(o.maxMs) : 30000;
    const rand = typeof o.rand === 'function' ? Number(o.rand()) : Math.random();
    const r = Number.isFinite(rand) ? Math.min(1, Math.max(0, rand)) : 0;
    const n = Math.max(0, Math.floor(Number(attempt) || 0));
    const exp = Math.min(max, base * Math.pow(2, n));
    return Math.min(max, Math.round(exp + exp * 0.25 * r));
  },

  // Delay before retrying: honor an explicit Retry-After, otherwise back off.
  retryDelayMs(attempt, retryAfterMs, opts) {
    const o = opts || {};
    const max = Number(o.maxMs) > 0 ? Number(o.maxMs) : 120000;
    const ra = Number(retryAfterMs);
    if (retryAfterMs != null && Number.isFinite(ra) && ra >= 0) {
      return Math.min(max, Math.round(ra));
    }
    return Math.min(max, RateLib.backoffDelay(attempt, { ...o, maxMs: Math.min(max, Number(o.maxMs) > 0 ? Number(o.maxMs) : 30000) }));
  },

  // True while a cached value is younger than ttlMs.
  isFresh(fetchedAt, now, ttlMs) {
    const ttl = Number(ttlMs) >= 0 ? Number(ttlMs) : 30000;
    const t = Number(fetchedAt);
    const n = Number(now);
    return Number.isFinite(t) && Number.isFinite(n) && t > 0 && n >= t && n - t < ttl;
  },

  // True while a retry backoff window is still active.
  isCoolingDown(until, now) {
    return Number(until) > Number(now);
  },
};

const ImageLib = {
  MAX_IMAGES: 4,
  MAX_BYTES: 15 * 1024 * 1024,

  // Validate one selected file before any decoding work. Returns {ok} or
  // {ok: false, message} with a user-visible reason.
  validateFile(file, opts) {
    const maxBytes = opts && Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : ImageLib.MAX_BYTES;
    if (!file) return { ok: false, message: 'Could not read the selected file.' };
    const name = String(file.name || 'image');
    const size = Number(file.size);
    if (Number.isFinite(size) && size > maxBytes) {
      return { ok: false, message: name + ' is too large (max ' + Math.round(maxBytes / (1024 * 1024)) + ' MB).' };
    }
    if (file.type && !/^image\//i.test(String(file.type))) {
      return { ok: false, message: name + ' is not an image.' };
    }
    return { ok: true };
  },

  // Plan a selection against the remaining image quota. `used` counts both
  // attached images and in-flight reservations so concurrent selections can
  // never exceed maxImages. Rejected files carry a per-file message; files
  // dropped because the quota is full are counted in `skipped`.
  planSelection(files, used, opts) {
    const maxImages = opts && Number(opts.maxImages) > 0 ? Math.floor(Number(opts.maxImages)) : ImageLib.MAX_IMAGES;
    const maxBytes = opts && Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : ImageLib.MAX_BYTES;
    const list = Array.from(files || []);
    const accepted = [];
    const rejected = [];
    let skipped = 0;
    let free = Math.max(0, maxImages - Math.max(0, Number(used) || 0));
    for (const f of list) {
      const v = ImageLib.validateFile(f, { maxBytes });
      if (!v.ok) {
        rejected.push({ name: String((f && f.name) || 'image'), message: v.message });
        continue;
      }
      if (free <= 0) { skipped++; continue; }
      free--;
      accepted.push(f);
    }
    return { accepted, rejected, skipped };
  },
};


const ShareLib = {
  // True for an image data URL of an accepted type within the image size cap.
  isImageDataUrl(value) {
    if (typeof value !== 'string') return false;
    const m = /^data:image\/(png|jpe?g|gif|webp);base64,/.exec(value);
    if (!m) return false;
    if (value.length <= m[0].length) return false;
    return value.length <= Math.ceil(ImageLib.MAX_BYTES / 3) * 4 + 1024;
  },

  // Merge an incoming Android share payload into the current composer state.
  // Text is trimmed and appended after existing composer text on a new line.
  // Images are accepted up to the remaining quota; invalid URLs are rejected
  // and valid overflow images are counted in `skipped`.
  applyShare(payload, current, opts) {
    const cur = current || {};
    const existingText = typeof cur.text === 'string' ? cur.text : '';
    const existingImages = Array.isArray(cur.images) ? cur.images.slice() : [];
    const maxImages = opts && Number(opts.maxImages) > 0 ? Math.floor(Number(opts.maxImages)) : ImageLib.MAX_IMAGES;
    const incomingText = payload && typeof payload.text === 'string' ? payload.text.trim() : '';
    let text = existingText;
    if (incomingText) {
      text = existingText ? existingText.replace(/\s+$/, '') + '\n' + incomingText : incomingText;
    }
    const incoming = payload && Array.isArray(payload.images) ? payload.images : [];
    let free = Math.max(0, maxImages - existingImages.length);
    const accepted = [];
    let rejected = 0, skipped = 0;
    for (const image of incoming) {
      if (!ShareLib.isImageDataUrl(image)) { rejected++; continue; }
      if (free <= 0) { skipped++; continue; }
      free--;
      accepted.push(image);
    }
    return { text, images: existingImages.concat(accepted), accepted, rejected, skipped };
  },
};

const TEXT_LANGS = {
  txt: 'text', text: 'text', log: 'text',
  md: 'markdown', markdown: 'markdown',
  csv: 'csv', tsv: 'tsv', json: 'json',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  ts: 'typescript', tsx: 'tsx',
  py: 'python', rs: 'rust', go: 'go', java: 'java',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp',
  rb: 'ruby', php: 'php',
  sh: 'bash', bash: 'bash', zsh: 'bash', env: 'bash',
  yml: 'yaml', yaml: 'yaml', toml: 'toml',
  ini: 'ini', cfg: 'ini', conf: 'conf',
  xml: 'xml', html: 'html', htm: 'html', css: 'css', scss: 'scss',
  sql: 'sql', lua: 'lua', swift: 'swift', kt: 'kotlin', kts: 'kotlin',
  vue: 'vue', svelte: 'svelte',
};

const TextFileLib = {
  MAX_FILES: 3,
  MAX_BYTES: 200 * 1024,
  MAX_CHARS: 12000,

  // Language label for a filename, or null when the extension is not a
  // supported text/code type. Basename checks cover Dockerfile/Makefile.
  languageFor(name) {
    const base = String(name == null ? '' : name).trim().split(/[\\/]/).pop().toLowerCase();
    if (!base) return null;
    if (base === 'dockerfile') return 'dockerfile';
    if (base === 'makefile') return 'makefile';
    const dot = base.lastIndexOf('.');
    if (dot < 0) return null;
    const ext = base.slice(dot + 1);
    return Object.prototype.hasOwnProperty.call(TEXT_LANGS, ext) ? TEXT_LANGS[ext] : null;
  },

  isTextName(name) {
    return TextFileLib.languageFor(name) != null;
  },

  // Validate a candidate text file; returns {ok} or {ok:false, message}.
  validateFile(file, opts) {
    const maxBytes = opts && Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : TextFileLib.MAX_BYTES;
    if (!file) return { ok: false, message: 'Could not read the selected file.' };
    const name = String(file.name || 'file');
    const type = String(file.type || '');
    if (/^image\//i.test(type)) return { ok: false, message: name + ' is not a text file.' };
    if (!TextFileLib.isTextName(name)) return { ok: false, message: name + ' is not a supported text file.' };
    const size = Number(file.size);
    if (Number.isFinite(size) && size > maxBytes) {
      return { ok: false, message: name + ' is too large (max ' + Math.round(maxBytes / 1024) + ' KB).' };
    }
    return { ok: true };
  },

  isTextFile(file, opts) {
    return TextFileLib.validateFile(file, opts).ok;
  },

  // Split a file selection into text files, non-text files (candidates for
  // the image pipeline), rejected text files and quota-skipped text files.
  planSelection(files, used, opts) {
    const maxFiles = opts && Number(opts.maxFiles) > 0 ? Math.floor(Number(opts.maxFiles)) : TextFileLib.MAX_FILES;
    const maxBytes = opts && Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : TextFileLib.MAX_BYTES;
    const list = Array.from(files || []);
    const accepted = [], rejected = [], rest = [];
    let skipped = 0;
    let free = Math.max(0, maxFiles - Math.max(0, Number(used) || 0));
    for (const f of list) {
      if (!TextFileLib.isTextName(f && f.name)) { rest.push(f); continue; }
      const v = TextFileLib.validateFile(f, { maxBytes });
      if (!v.ok) { rejected.push({ name: String((f && f.name) || 'file'), message: v.message }); continue; }
      if (free <= 0) { skipped++; continue; }
      free--;
      accepted.push(f);
    }
    return { accepted, rejected, skipped, rest };
  },

  // Truncate text to maxChars with metadata for a user notice.
  truncateText(text, opts) {
    const s = String(text == null ? '' : text);
    const max = opts && Number(opts.maxChars) > 0 ? Math.floor(Number(opts.maxChars)) : TextFileLib.MAX_CHARS;
    if (s.length <= max) return { text: s, truncated: false, omitted: 0 };
    return { text: s.slice(0, max), truncated: true, omitted: s.length - max };
  },

  // Fenced markdown prompt block for a text file object carrying name + text.
  // Grows the fence past any backtick runs in the content and marks truncation.
  fileToPromptBlock(file, opts) {
    const f = file || {};
    const name = String(f.name || 'file');
    const raw = f.text != null ? String(f.text) : '';
    const cut = TextFileLib.truncateText(raw, opts);
    const body = cut.text + (cut.truncated ? '\n… [truncated ' + cut.omitted + ' characters]' : '');
    const runs = body.match(/`+/g) || [];
    const longest = runs.reduce((m, r) => Math.max(m, r.length), 0);
    const fence = '`'.repeat(Math.max(3, longest + 1));
    const lang = TextFileLib.languageFor(name) || 'text';
    return 'File: ' + name + '\n' + fence + lang + '\n' + body + '\n' + fence;
  },
};
const isTextFile = TextFileLib.isTextFile;
const fileToPromptBlock = TextFileLib.fileToPromptBlock;

const BUDGET_MONTH_RE = /^\d{4}-\d{2}$/;

const BudgetLib = {
  // Sum activity usage rows whose UTC date falls in `month` (YYYY-MM).
  monthSpend(days, month) {
    if (!Array.isArray(days) || typeof month !== 'string' || !BUDGET_MONTH_RE.test(month)) return 0;
    let sum = 0;
    for (const d of days) {
      if (!d) continue;
      const date = String(d.date || '').slice(0, 10);
      if (!isValidDate(date) || date.slice(0, 7) !== month) continue;
      const u = Number(d.usage);
      if (Number.isFinite(u)) sum += u;
    }
    return sum;
  },

  // Straight-line month-end projection from spend so far and the UTC day of month.
  projectMonth(spent, dayOfMonth, daysInMonth) {
    const s = Number(spent), day = Number(dayOfMonth), total = Number(daysInMonth);
    if (!Number.isFinite(s) || s <= 0) return 0;
    if (!Number.isFinite(day) || day < 1 || !Number.isFinite(total) || total < 1) return 0;
    return (s / day) * total;
  },

  // Compare spend in the last 7 UTC days (ending today) with the prior 7 days.
  trend(days, today) {
    const zero = { current: 0, previous: 0, delta: 0, pct: null };
    let todayStr = typeof today === 'string' && isValidDate(today) ? today : null;
    if (!todayStr && today instanceof Date && !isNaN(today.getTime())) {
      todayStr = dayStr(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    }
    if (!todayStr || !Array.isArray(days)) return zero;
    const todayMs = dayMs(todayStr);
    const curStart = todayMs - 6 * DAY_MS;
    const prevStart = todayMs - 13 * DAY_MS;
    let current = 0, previous = 0;
    for (const d of days) {
      if (!d) continue;
      const date = String(d.date || '').slice(0, 10);
      if (!isValidDate(date)) continue;
      const ms = dayMs(date);
      const u = Number(d.usage);
      if (!Number.isFinite(u)) continue;
      if (ms >= curStart && ms <= todayMs) current += u;
      else if (ms >= prevStart && ms < curStart) previous += u;
    }
    const delta = current - previous;
    const pct = previous > 0 ? (delta / previous) * 100 : null;
    return { current, previous, delta, pct };
  },

  budgetStatus(spent, limit) {
    const lim = Number(limit);
    const s = Number(spent);
    if (!Number.isFinite(lim) || lim <= 0) {
      return { limit: 0, spent: Number.isFinite(s) && s > 0 ? s : 0, pct: 0, level: 'none' };
    }
    const sp = Number.isFinite(s) && s > 0 ? s : 0;
    const pct = (sp / lim) * 100;
    let level = 'ok';
    if (pct >= 100) level = 'over';
    else if (pct >= 80) level = 'high';
    else if (pct >= 50) level = 'warn';
    return { limit: lim, spent: sp, pct, level };
  },

  // Highest threshold (50/80/100) crossed when moving from prevPct to pct.
  crossed(prevPct, pct) {
    const prev = Number.isFinite(Number(prevPct)) ? Number(prevPct) : 0;
    const cur = Number(pct);
    if (!Number.isFinite(cur)) return null;
    let hit = null;
    for (const t of [50, 80, 100]) {
      if (prev < t && cur >= t) hit = t;
    }
    return hit;
  },

  chatSpend(messages) {
    if (!Array.isArray(messages)) return 0;
    let sum = 0;
    for (const m of messages) {
      const c = m && m.usage ? Number(m.usage.cost) : NaN;
      if (Number.isFinite(c)) sum += c;
    }
    return sum;
  },
};

const FREE_MINUTE_MS = 60000;
const FREE_DAY_MS = 86400000;

const FreeQuotaLib = {
  defaultLimits: { perMinute: 20, perDay: 50 },

  // Best-effort local timestamps for requests to :free models.
  record(events, now) {
    const t = now == null ? Date.now() : Number(now);
    if (!Number.isFinite(t)) return [];
    const kept = (Array.isArray(events) ? events : [])
      .map(Number)
      .filter((x) => Number.isFinite(x) && x >= t - FREE_DAY_MS && x <= t);
    kept.push(t);
    return kept;
  },

  counts(events, now) {
    const t = now == null ? Date.now() : Number(now);
    const out = { minute: 0, day: 0 };
    if (!Number.isFinite(t) || !Array.isArray(events)) return out;
    for (const e of events) {
      const x = Number(e);
      if (!Number.isFinite(x)) continue;
      if (x >= t - FREE_MINUTE_MS) out.minute++;
      if (x >= t - FREE_DAY_MS) out.day++;
    }
    return out;
  },

  status(events, now, limits) {
    const t = now == null ? Date.now() : Number(now);
    const o = limits || {};
    const perMinute = Number(o.perMinute) > 0 ? Number(o.perMinute) : FreeQuotaLib.defaultLimits.perMinute;
    const perDay = Number(o.perDay) > 0 ? Number(o.perDay) : FreeQuotaLib.defaultLimits.perDay;
    const c = FreeQuotaLib.counts(events, t);
    const minuteWarning = c.minute >= perMinute;
    const dayWarning = c.day >= perDay;
    return {
      minute: c.minute,
      day: c.day,
      perMinute,
      perDay,
      minuteWarning,
      dayWarning,
      warning: minuteWarning || dayWarning,
    };
  },
};

const EndpointLib = {
  // Model ids may carry a :variant suffix; endpoints are per base model, so
  // the key strips the variant after the first colon.
  modelKey(id) {
    return String(id == null ? '' : id).trim().split(':')[0];
  },

  fmtUptime(v) {
    if (v == null || v === '' || typeof v === 'boolean') return '—';
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return '—';
    const pct = n <= 1 ? n * 100 : n;
    return pct.toFixed(1).replace(/\.0$/, '') + '%';
  },

  fmtLatency(v) {
    if (v == null || v === '' || typeof v === 'boolean') return '—';
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n >= 1) return n.toFixed(1).replace(/\.0$/, '') + 's';
    return Math.max(1, Math.round(n * 1000)) + 'ms';
  },

  fmtThroughput(v) {
    if (v == null || v === '' || typeof v === 'boolean') return '—';
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return '—';
    const label = n >= 10 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, '');
    return label + ' tok/s';
  },

  // Summarise /api/endpoints (or Tauri endpoints) payload for the detail view.
  // Rows are sorted by 30m uptime (best first), then latency, then name.
  summarize(data) {
    const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    const raw = Array.isArray(data) ? data : (Array.isArray(d.endpoints) ? d.endpoints : []);
    const rows = raw.map((e) => {
      const ep = e && typeof e === 'object' ? e : {};
      const p50 = (x) => (x && typeof x === 'object' ? x.p50 : null);
      const pricing = ep.pricing && typeof ep.pricing === 'object' ? ep.pricing : {};
      const uptime = (k) => {
        const n = Number(ep[k]);
        return ep[k] != null && Number.isFinite(n) && n >= 0 ? n : null;
      };
      return {
        name: String(ep.name || 'unknown'),
        uptime5m: uptime('uptime_last_5m'),
        uptime30m: uptime('uptime_last_30m'),
        uptime1d: uptime('uptime_last_1d'),
        uptime5mLabel: EndpointLib.fmtUptime(ep.uptime_last_5m),
        uptime30mLabel: EndpointLib.fmtUptime(ep.uptime_last_30m),
        uptime1dLabel: EndpointLib.fmtUptime(ep.uptime_last_1d),
        latency: p50(ep.latency_last_30m),
        latencyLabel: EndpointLib.fmtLatency(p50(ep.latency_last_30m)),
        throughput: p50(ep.throughput_last_30m),
        throughputLabel: EndpointLib.fmtThroughput(p50(ep.throughput_last_30m)),
        quantization: ep.quantization == null ? '' : String(ep.quantization),
        quantizationLabel: ep.quantization == null || ep.quantization === '' ? '—' : String(ep.quantization),
        contextLength: ep.context_length == null ? null : Number(ep.context_length),
        contextLabel: FormatLib.ctxLabel(ep.context_length) || '—',
        maxCompletionTokens: ep.max_completion_tokens == null ? null : Number(ep.max_completion_tokens),
        maxTokensLabel: FormatLib.compactNum(ep.max_completion_tokens),
        priceLabel: ModelLib.priceLabel(pricing),
        supportedParameters: Array.isArray(ep.supported_parameters) ? ep.supported_parameters.slice() : [],
      };
    });
    const score = (r) => (r.uptime30m == null ? -1 : (r.uptime30m <= 1 ? r.uptime30m * 100 : r.uptime30m));
    rows.sort((a, b) => {
      const sa = score(a), sb = score(b);
      if (sa !== sb) return sb - sa;
      const la = a.latency == null || !Number.isFinite(Number(a.latency)) ? Infinity : Number(a.latency);
      const lb = b.latency == null || !Number.isFinite(Number(b.latency)) ? Infinity : Number(b.latency);
      if (la !== lb) return la - lb;
      return a.name.localeCompare(b.name);
    });
    return {
      id: d.id == null ? '' : String(d.id),
      name: d.name == null ? '' : String(d.name),
      count: rows.length,
      endpoints: rows,
    };
  },
};

const UsageLib = {
  // Normalize OpenRouter/OpenAI usage fields, accepting both flat keys and
  // nested prompt/completion *_tokens_details objects. Missing values are null.
  numbers(usage) {
    const u = usage && typeof usage === 'object' ? usage : {};
    const num = (v) => {
      if (v == null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };
    const pd = u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object'
      ? u.prompt_tokens_details : {};
    const cd = u.completion_tokens_details && typeof u.completion_tokens_details === 'object'
      ? u.completion_tokens_details : {};
    const cachedRaw = u.cached_tokens != null ? u.cached_tokens : pd.cached_tokens;
    const reasoningRaw = u.reasoning_tokens != null
      ? u.reasoning_tokens
      : (cd.reasoning_tokens != null ? cd.reasoning_tokens : u.reasoning);
    return {
      prompt: num(u.prompt_tokens),
      completion: num(u.completion_tokens),
      cached: num(cachedRaw),
      reasoning: num(reasoningRaw),
      total: num(u.total_tokens),
    };
  },

  // Cached prompt share as a 0..1 fraction. Accepts a usage object or
  // (cached, prompt). Returns null when the fields are missing or prompt <= 0.
  cacheHitRate(usage, promptArg) {
    let cached, prompt;
    if (promptArg !== undefined || typeof usage === 'number' || typeof usage === 'string') {
      cached = Number(usage);
      prompt = Number(promptArg);
    } else {
      const n = UsageLib.numbers(usage);
      cached = n.cached;
      prompt = n.prompt;
    }
    if (cached == null || prompt == null || !Number.isFinite(cached) || !Number.isFinite(prompt) || prompt <= 0) {
      return null;
    }
    return Math.max(0, Math.min(1, cached / prompt));
  },

  // Completion (or total, when completion is absent) tokens per second.
  // Accepts a usage object or a raw token count plus elapsed milliseconds.
  tokensPerSec(usage, ms) {
    const elapsed = Number(ms);
    if (!Number.isFinite(elapsed) || elapsed <= 0) return null;
    let tokens;
    if (usage && typeof usage === 'object') {
      const n = UsageLib.numbers(usage);
      tokens = n.completion != null ? n.completion : n.total;
    } else if (usage != null && usage !== '') {
      tokens = Number(usage);
    } else {
      tokens = null;
    }
    if (tokens == null || !Number.isFinite(tokens) || tokens < 0) return null;
    return tokens * 1000 / elapsed;
  },

  // Share of completion tokens spent on reasoning, 0..1, or null if absent.
  reasoningShare(usage) {
    const n = UsageLib.numbers(usage);
    if (n.reasoning == null || n.completion == null || n.completion <= 0) return null;
    return Math.max(0, Math.min(1, n.reasoning / n.completion));
  },

  // Estimated cost saved by cached prompt tokens, using the blended cost per
  // token and a cache discount assumption (default 50%).
  estimateCacheSavings(usage, opts) {
    const u = usage && typeof usage === 'object' ? usage : {};
    const n = UsageLib.numbers(u);
    const discount = opts && Number.isFinite(Number(opts.discount)) ? Number(opts.discount) : 0.5;
    const cost = Number(u.usage != null ? u.usage : u.cost);
    const tokens = (n.prompt != null || n.completion != null)
      ? (Number(n.prompt || 0) + Number(n.completion || 0))
      : (n.total != null ? Number(n.total) : null);
    if (n.cached == null || n.cached <= 0 || tokens == null || tokens <= 0) return null;
    if (!Number.isFinite(cost) || cost <= 0) return null;
    return (cost / tokens) * n.cached * discount;
  },

  // Stable, opaque session id derived from a conversation id (FNV-1a 32-bit).
  // No user data is exposed; matches session_id_for in Rust.
  sessionIdFor(convId) {
    const s = convId == null ? '' : String(convId).trim();
    if (!s) return '';
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return 'orbit-' + (h >>> 0).toString(16).padStart(8, '0');
  },
};

const CompareLib = {
  // Models to query for one send. Compare mode adds the second model once;
  // an empty or identical second model falls back to a single request.
  targets(model, compareModel) {
    const primary = String(model == null ? '' : model).trim();
    const second = String(compareModel == null ? '' : compareModel).trim();
    if (!primary) return [];
    if (!second || second === primary) return [primary];
    return [primary, second];
  },

  active(model, compareModel) {
    return CompareLib.targets(model, compareModel).length > 1;
  },

  // Picker rows for the second model, sorted by name and never offering the
  // primary model or malformed entries.
  secondModelOptions(models, primaryId) {
    const list = Array.isArray(models) ? models : [];
    return list
      .filter((m) => m && typeof m === 'object' && m.id && m.id !== primaryId)
      .map((m) => ({ id: m.id, name: m.name || m.id }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.id).localeCompare(String(b.id)));
  },
};

const FormatLib = {
  money(v, digits) {
    if (v == null || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return '$' + n.toFixed(digits == null ? 4 : digits);
  },

  compactNum(v) {
    if (v == null || v === '') return '—';
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(n));
  },

  ctxLabel(n) {
    if (n == null || n === '') return '';
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '';
    if (v >= 1e6) return (Math.round((v / 1e6) * 10) / 10).toString().replace(/\.0$/, '') + 'M';
    if (v >= 1000) return Math.round(v / 1000) + 'k';
    return String(Math.round(v));
  },

  // Local log timestamp; includes the year when it differs from `now`'s year.
  logTime(ts, now) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return '—';
    const ref = now == null ? new Date() : new Date(now);
    const sameYear = Number.isFinite(ref.getTime()) && d.getFullYear() === ref.getFullYear();
    const p = (x) => String(x).padStart(2, '0');
    const date = p(d.getDate()) + '.' + p(d.getMonth() + 1) + (sameYear ? '' : '.' + d.getFullYear());
    return date + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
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


const AudioLib = {
  // Maps a recorded audio MIME type to the format name OpenRouter expects.
  formatFromMime(mime) {
    const m = String(mime || '').toLowerCase().split(';')[0].trim();
    const map = {
      'audio/webm': 'webm',
      'audio/ogg': 'ogg',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/m4a': 'm4a',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/wave': 'wav',
      'audio/aac': 'aac',
      'audio/flac': 'flac',
      'audio/x-flac': 'flac',
    };
    return map[m] || null;
  },

  // Parses an audio data URL into { data, format } for the transcription API.
  parseAudioDataUrl(url) {
    if (typeof url !== 'string') return null;
    const raw = url.trim();
    if (!raw.startsWith('data:')) return null;
    const comma = raw.indexOf(',');
    if (comma < 0) return null;
    const header = raw.slice(5, comma);
    const parts = header.split(';');
    const mime = parts[0];
    const isBase64 = parts.slice(1).some((p) => p.trim().toLowerCase() === 'base64');
    if (!isBase64) return null;
    const format = this.formatFromMime(mime);
    if (!format) return null;
    const data = raw.slice(comma + 1).replace(/\s+/g, '');
    if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    return { data, format };
  },

  // Builds the /audio/transcriptions request body.
  buildSttBody(audio, opts) {
    const o = opts || {};
    let data = null, format = null;
    if (typeof audio === 'string') {
      const parsed = this.parseAudioDataUrl(audio);
      if (!parsed) return null;
      data = parsed.data;
      format = parsed.format;
    } else if (audio && typeof audio === 'object' && typeof audio.data === 'string') {
      format = this.formatFromMime(audio.mime) || (typeof audio.format === 'string' ? audio.format : null);
      data = audio.data.replace(/\s+/g, '');
      if (!data || !format || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    } else {
      return null;
    }
    const model = typeof o.model === 'string' && o.model.trim() ? o.model.trim() : 'openai/whisper-1';
    return { model, input_audio: { data, format } };
  },

  // Builds the /audio/speech request body.
  buildTtsBody(input, opts) {
    const text = typeof input === 'string' ? input.trim() : '';
    if (!text) return null;
    const o = opts || {};
    const model = typeof o.model === 'string' && o.model.trim() ? o.model.trim() : 'openai/gpt-4o-mini-tts';
    const voice = typeof o.voice === 'string' && o.voice.trim() ? o.voice.trim() : 'alloy';
    const format = typeof o.format === 'string' && o.format.trim() ? o.format.trim() : 'mp3';
    return { model, voice, input: text, response_format: format };
  },

  // Builds a playable data URL from base64 audio returned by the backend.
  audioDataUrl(base64, contentType) {
    if (typeof base64 !== 'string' || !base64.trim()) return null;
    const ct = typeof contentType === 'string' && contentType.trim() ? contentType.trim() : 'audio/mpeg';
    return 'data:' + ct + ';base64,' + base64.trim();
  },
};

const CreateLib = {
  DEFAULT_TTS_MODEL: 'openai/gpt-4o-mini-tts',

  MODES: [
    { id: 'chat', label: 'Chat', description: 'Text chat', placeholder: 'Message…' },
    { id: 'image', label: 'Image', description: 'Generate images', placeholder: 'Describe the image…' },
    { id: 'video', label: 'Video', description: 'Generate videos', placeholder: 'Describe the video…' },
    { id: 'audio', label: 'Audio', description: 'Text to speech', placeholder: 'Text to speak…' },
  ],

  mode(id) {
    return this.MODES.find((m) => m.id === id) || this.MODES[0];
  },

  label(id) {
    return this.mode(id).label;
  },

  placeholder(id) {
    return this.mode(id).placeholder;
  },

  isChat(id) {
    return this.mode(id).id === 'chat';
  },

  // Normalize backend {images:[url]} or upstream {data:[{url|b64_json}]} shapes.
  imageUrls(payload) {
    const out = [];
    const add = (s) => {
      if (typeof s === 'string' && s.trim()) out.push(s.trim());
    };
    if (!payload || typeof payload !== 'object') return out;
    if (Array.isArray(payload.images)) {
      payload.images.forEach(add);
      return out;
    }
    const data = Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : [];
    for (const item of data) {
      if (typeof item === 'string') {
        add(item);
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      if (typeof item.url === 'string' && item.url.trim()) add(item.url);
      else if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
        add('data:image/png;base64,' + item.b64_json.trim());
      }
    }
    return out;
  },

  // Sanitize attached source images for image-to-image requests: trim,
  // drop blanks/non-strings and dedupe while preserving order.
  imageReferences(images) {
    const out = [];
    if (!Array.isArray(images)) return out;
    for (const raw of images) {
      if (typeof raw !== 'string') continue;
      const url = raw.trim();
      if (!url || out.includes(url)) continue;
      out.push(url);
    }
    return out;
  },

  isTerminalVideoStatus(status) {
    const s = String(status == null ? '' : status).trim().toLowerCase();
    return s === 'completed' || s === 'failed' || s === 'cancelled' || s === 'expired';
  },

  // Models whose architecture output_modalities contains "audio"; default TTS fallback.
  audioModels(models) {
    const src = Array.isArray(models) ? models : [];
    const out = [];
    for (const m of src) {
      if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id) continue;
      const outs = Array.isArray(m.output_modalities) ? m.output_modalities : [];
      if (!outs.some((x) => String(x).toLowerCase() === 'audio')) continue;
      out.push({ id: m.id, name: m.name || m.id, description: m.description || '' });
    }
    if (!out.length) {
      return [{ id: this.DEFAULT_TTS_MODEL, name: this.DEFAULT_TTS_MODEL, description: '' }];
    }
    return out;
  },

  filterModels(list, q) {
    const needle = String(q == null ? '' : q).trim().toLowerCase();
    const src = Array.isArray(list) ? list : [];
    return src.filter((m) => {
      if (!m || typeof m !== 'object') return false;
      if (!needle) return true;
      const hay = ((m.name || '') + ' ' + (m.id || '') + ' ' + (m.description || '')).toLowerCase();
      return hay.includes(needle);
    });
  },

  // Keep a remembered selection when it still exists; otherwise pick the first model.
  effectiveModel(list, selected) {
    const src = Array.isArray(list) ? list : [];
    const sel = typeof selected === 'string' ? selected.trim() : '';
    if (sel && src.some((m) => m && m.id === sel)) return sel;
    return src[0] && src[0].id ? src[0].id : '';
  },
};

const NativeLib = {
  SHORTCUT_TARGETS: ['new_chat', 'activity', 'logs', 'credits'],

  normalizeShortcutTarget(target) {
    const t = String(target == null ? '' : target).trim();
    return NativeLib.SHORTCUT_TARGETS.includes(t) ? t : null;
  },

  // Snapshot sent to the Quick Settings tile: only today's spend from /key.
  // Returns null when no finite usage_daily is available (tile keeps its last value).
  tileSnapshot(keyInfo) {
    if (!keyInfo || typeof keyInfo !== 'object') return null;
    const raw = keyInfo.usage_daily;
    if (raw == null || raw === '') return null;
    const today = Number(raw);
    if (!Number.isFinite(today) || today < 0) return null;
    return { today: Math.round(today * 100) / 100 };
  },
};

// App lock (biometric) state helpers. The toggle lives in localStorage; the
// actual authentication is optional and only attempted when the native
// biometric plugin exposes window.__TAURI__.biometric.authenticate.
const LOCK_KEY = 'orm.lock';
const LOCK_RESUME_MS = 15000;
const LockLib = {
  KEY: LOCK_KEY,
  RESUME_MS: LOCK_RESUME_MS,
  enabled(storage) {
    try {
      return !!storage && storage.getItem(LOCK_KEY) === '1';
    } catch {
      return false;
    }
  },
  setEnabled(storage, on) {
    try {
      if (on) storage.setItem(LOCK_KEY, '1');
      else storage.removeItem(LOCK_KEY);
      return true;
    } catch {
      return false;
    }
  },
  // Lock again on resume only after the app was hidden long enough to count as
  // leaving it (avoids locking on transient system dialogs).
  shouldLockOnResume(enabled, hiddenMs) {
    return !!enabled && Number.isFinite(hiddenMs) && hiddenMs >= LOCK_RESUME_MS;
  },
  pluginAvailable(tauri) {
    return !!(tauri && tauri.biometric && typeof tauri.biometric.authenticate === 'function');
  },
};

const EXPORT_SCHEMA = 1;

const ExportLib = {
  SCHEMA_VERSION: EXPORT_SCHEMA,

  // Recursively drop credential-looking keys (API/management tokens etc.).
  scrubSecrets(value) {
    if (Array.isArray(value)) return value.map((v) => ExportLib.scrubSecrets(v));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(value)) {
      if (/(token|secret|password|passwd|passphrase|api[-_]?key|apikey|mgmt|management|authorization|cookie)/i.test(key)) continue;
      out[key] = ExportLib.scrubSecrets(value[key]);
    }
    return out;
  },

  // Backup payload: chats, logs, favorites and non-secret settings. Never
  // contains the OpenRouter API key or management key.
  exportPayload(input) {
    const src = input && typeof input === 'object' ? input : {};
    const now = src.now == null ? Date.now() : Number(src.now);
    const iso = Number.isFinite(now) ? new Date(now).toISOString() : new Date().toISOString();
    const clone = (v, fallback) => {
      try {
        const s = JSON.stringify(Array.isArray(v) ? v : fallback);
        return s === undefined ? fallback : JSON.parse(s);
      } catch {
        return fallback;
      }
    };
    const settings = ExportLib.scrubSecrets(src.settings && typeof src.settings === 'object' ? src.settings : {});
    return {
      schemaVersion: EXPORT_SCHEMA,
      exportedAt: iso,
      app: 'orbit',
      conversations: clone(src.convs, []),
      logs: clone(src.logs, []),
      favorites: clone(src.favs, []),
      settings,
    };
  },

  // Validate and merge an imported backup into current local state.
  // Logs merge by id or ts (deduped), favorites union, chats either merged
  // (newer updatedAt wins per id) or replaced.
  importMerge(current, incoming, opts) {
    const mode = opts && opts.mode === 'replace' ? 'replace' : 'merge';
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return { ok: false, error: 'Backup must be a JSON object.' };
    }
    if (incoming.schemaVersion !== EXPORT_SCHEMA) {
      return { ok: false, error: 'Unsupported backup schema version.' };
    }
    if (!Array.isArray(incoming.conversations)) {
      return { ok: false, error: 'Backup conversations must be an array.' };
    }
    if (!Array.isArray(incoming.logs)) {
      return { ok: false, error: 'Backup logs must be an array.' };
    }
    for (let i = 0; i < incoming.conversations.length; i++) {
      const c = incoming.conversations[i];
      if (!c || typeof c !== 'object' || Array.isArray(c) || typeof c.id !== 'string' || !c.id.trim() || !Array.isArray(c.messages)) {
        return { ok: false, error: 'Invalid conversation at index ' + i + '.' };
      }
    }
    if (incoming.favorites != null && !Array.isArray(incoming.favorites)) {
      return { ok: false, error: 'Backup favorites must be an array.' };
    }
    const clone = (v) => JSON.parse(JSON.stringify(v));
    const cur = current && typeof current === 'object' ? current : {};
    const curConvs = Array.isArray(cur.convs) ? cur.convs.filter((c) => c && typeof c === 'object') : [];
    const curLogs = Array.isArray(cur.logs) ? cur.logs.filter((e) => e && typeof e === 'object') : [];
    const curFavs = Array.isArray(cur.favs) ? cur.favs : [];

    const inConvs = incoming.conversations.map((c) => clone(c));
    let convs, chatsAdded = 0, chatsUpdated = 0;
    if (mode === 'replace') {
      const existingIds = new Set(curConvs.map((c) => c.id));
      for (const c of inConvs) {
        if (existingIds.has(c.id)) chatsUpdated++;
        else chatsAdded++;
      }
      convs = inConvs;
    } else {
      convs = curConvs.map((c) => clone(c));
      const index = new Map();
      convs.forEach((c, i) => { if (c && c.id != null) index.set(String(c.id), i); });
      for (const c of inConvs) {
        const key = String(c.id);
        if (index.has(key)) {
          const pos = index.get(key);
          const prev = convs[pos];
          const prevTs = Number(prev && prev.updatedAt);
          const nextTs = Number(c.updatedAt);
          const newer = Number.isFinite(nextTs) && (!Number.isFinite(prevTs) || nextTs > prevTs);
          if (newer) {
            convs[pos] = c;
            chatsUpdated++;
          }
        } else {
          index.set(key, convs.length);
          convs.push(c);
          chatsAdded++;
        }
      }
    }

    const logs = curLogs.map((e) => clone(e));
    const ids = new Set();
    const tss = new Set();
    for (const e of logs) {
      if (e && typeof e.id === 'string' && e.id) ids.add(e.id);
      if (e && e.ts != null && Number.isFinite(Number(e.ts))) tss.add(Number(e.ts));
    }
    let logsAdded = 0;
    for (const raw of incoming.logs) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const e = clone(raw);
      const id = typeof e.id === 'string' && e.id ? e.id : null;
      const ts = e.ts != null && Number.isFinite(Number(e.ts)) ? Number(e.ts) : null;
      if ((id && ids.has(id)) || (ts != null && tss.has(ts))) continue;
      logs.push(e);
      if (id) ids.add(id);
      if (ts != null) tss.add(ts);
      logsAdded++;
    }
    logs.sort((a, b) => {
      const ta = Number(a && a.ts), tb = Number(b && b.ts);
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });
    const maxLogs = opts && Number(opts.maxLogs) > 0 ? Math.floor(Number(opts.maxLogs)) : 200;
    if (logs.length > maxLogs) logs.length = maxLogs;

    const favs = curFavs.slice();
    for (const f of Array.isArray(incoming.favorites) ? incoming.favorites : []) {
      if (typeof f === 'string' && favs.indexOf(f) < 0) favs.push(f);
    }

    return {
      ok: true,
      convs,
      logs,
      favs,
      summary: { chatsAdded, chatsUpdated, chatsReplaced: mode === 'replace' ? chatsUpdated : 0, logsAdded, mode },
    };
  },

  // Markdown transcript of one chat: title, model, messages, reasoning, cost.
  convToMarkdown(chat) {
    const c = chat && typeof chat === 'object' ? chat : {};
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const title = ChatLib.chatTitle(c);
    let model = typeof c.model === 'string' && c.model ? c.model : '';
    if (!model) {
      const withModel = msgs.find((m) => m && typeof m.model === 'string' && m.model);
      if (withModel) model = withModel.model;
    }
    const cost = BudgetLib.chatSpend(msgs);
    const lines = ['# ' + title, ''];
    lines.push('- Model: ' + (model || 'unknown'));
    const ts = Number(c.updatedAt);
    if (Number.isFinite(ts) && ts > 0) lines.push('- Updated: ' + new Date(ts).toISOString());
    lines.push('- Messages: ' + msgs.length);
    lines.push('- Cost: ' + FormatLib.money(cost, 4));
    for (const m of msgs) {
      if (!m || typeof m !== 'object') continue;
      const role = String(m.role || 'message');
      const heading = role.charAt(0).toUpperCase() + role.slice(1);
      lines.push('', '## ' + heading, '');
      const text = ModelLib.contentText(m.content);
      if (text) lines.push(text);
      if (m.reasoning) {
        lines.push('', '### Reasoning', '', String(m.reasoning));
      }
    }
    return lines.join('\n') + '\n';
  },

  // CSV with RFC 4180 quoting and spreadsheet formula-injection protection.
  // Accepts an array of row arrays, or an array of objects with opts.columns.
  toCsv(rows, opts) {
    const o = opts || {};
    const list = Array.isArray(rows) ? rows : [];
    const escapeCell = (value) => {
      let s;
      if (value == null) s = '';
      else if (typeof value === 'number' && Number.isFinite(value)) s = String(value);
      else {
        s = String(value);
        if (typeof value !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
      }
      if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    let header = null;
    let data = list;
    if (Array.isArray(o.columns)) {
      header = (Array.isArray(o.headers) ? o.headers : o.columns).map(escapeCell);
      data = list.map((row) => {
        if (Array.isArray(row)) return row;
        const r = row && typeof row === 'object' ? row : {};
        return o.columns.map((k) => r[k]);
      });
    } else if (list.length && !Array.isArray(list[0]) && typeof list[0] === 'object') {
      const cols = [];
      for (const r of list) {
        if (!r || typeof r !== 'object') continue;
        for (const k of Object.keys(r)) if (cols.indexOf(k) < 0) cols.push(k);
      }
      header = cols.map(escapeCell);
      data = list.map((row) => {
        const r = row && typeof row === 'object' ? row : {};
        return cols.map((k) => r[k]);
      });
    }
    const lines = [];
    if (header) lines.push(header.join(','));
    for (const row of data) {
      if (Array.isArray(row)) lines.push(row.map(escapeCell).join(','));
      else if (row && typeof row === 'object') lines.push(Object.values(row).map(escapeCell).join(','));
    }
    return lines.join('\n');
  },
};

globalThis.MDLib = MDLib;
globalThis.ModelLib = ModelLib;
globalThis.ActivityLib = ActivityLib;
globalThis.LogLib = LogLib;
globalThis.StorageLib = StorageLib;
globalThis.CacheLib = CacheLib;
globalThis.SseLib = SseLib;
globalThis.BackLib = BackLib;
globalThis.MetaLib = MetaLib;
globalThis.A11yLib = A11yLib;
globalThis.StreamLib = StreamLib;
globalThis.RateLib = RateLib;
globalThis.UtilLib = UtilLib;
globalThis.ChatLib = ChatLib;
globalThis.OptionsLib = OptionsLib;
globalThis.RoutingLib = RoutingLib;
globalThis.ImageLib = ImageLib;
globalThis.TextFileLib = TextFileLib;
globalThis.ShareLib = ShareLib;
globalThis.FormatLib = FormatLib;
globalThis.BudgetLib = BudgetLib;
globalThis.FreeQuotaLib = FreeQuotaLib;
globalThis.UsageLib = UsageLib;
globalThis.EndpointLib = EndpointLib;
globalThis.AudioLib = AudioLib;
globalThis.CreateLib = CreateLib;
globalThis.NativeLib = NativeLib;
globalThis.LockLib = LockLib;
globalThis.CompareLib = CompareLib;
globalThis.ExportLib = ExportLib;
globalThis.ChatCostLib = ChatCostLib;
globalThis.convCost = convCost;
globalThis.isTextFile = isTextFile;
globalThis.fileToPromptBlock = fileToPromptBlock;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MDLib, ModelLib, ActivityLib, LogLib, StorageLib, CacheLib, SseLib, BackLib, MetaLib, A11yLib, StreamLib, RateLib, UtilLib, ChatLib, OptionsLib, RoutingLib, ImageLib, TextFileLib, ShareLib, FormatLib, BudgetLib, FreeQuotaLib, UsageLib, EndpointLib, AudioLib, CreateLib, NativeLib, LockLib, CompareLib, ExportLib, ChatCostLib, convCost, isTextFile, fileToPromptBlock };
}
