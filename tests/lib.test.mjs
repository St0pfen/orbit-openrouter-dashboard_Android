import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { A11yLib, ActivityLib, AudioLib, BackLib, BudgetLib, CacheLib, ChatCostLib, ChatLib, CompareLib, CreateLib, EndpointLib, ExportLib, FormatLib, FreeQuotaLib, ImageLib, LockLib, LogLib, MDLib, MetaLib, ModelLib, NativeLib, OptionsLib, RateLib, RoutingLib, ShareLib, SseLib, StorageLib, StreamLib, TextFileLib, UsageLib, UtilLib, convCost, fileToPromptBlock, isTextFile } = require(path.join(here, '..', 'web', 'lib.js'));

// ---- MDLib.parse ----

test('parse: fenced code block with lang', () => {
  const blocks = MDLib.parse('```js\nlet x = 1;\nconsole.log(x);\n```');
  assert.deepEqual(blocks, [{ type: 'code', lang: 'js', text: 'let x = 1;\nconsole.log(x);' }]);
});

test('parse: fenced code block without lang', () => {
  const blocks = MDLib.parse('```\nplain text\n```');
  assert.deepEqual(blocks, [{ type: 'code', lang: '', text: 'plain text' }]);
});

test('parse: heading levels 1 to 6', () => {
  const src = '# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six';
  const blocks = MDLib.parse(src);
  assert.deepEqual(blocks, [
    { type: 'heading', level: 1, text: 'One' },
    { type: 'heading', level: 2, text: 'Two' },
    { type: 'heading', level: 3, text: 'Three' },
    { type: 'heading', level: 4, text: 'Four' },
    { type: 'heading', level: 5, text: 'Five' },
    { type: 'heading', level: 6, text: 'Six' },
  ]);
});

test('parse: unordered list', () => {
  const blocks = MDLib.parse('- alpha\n- beta\n- gamma');
  assert.deepEqual(blocks, [{ type: 'ul', items: ['alpha', 'beta', 'gamma'] }]);
});

test('parse: ordered list keeps start', () => {
  const blocks = MDLib.parse('3. third\n4. fourth');
  assert.deepEqual(blocks, [{ type: 'ol', start: 3, items: ['third', 'fourth'] }]);
});

test('parse: paragraphs separated by blank lines', () => {
  const blocks = MDLib.parse('first line\nsecond line\n\nnext para');
  assert.deepEqual(blocks, [
    { type: 'p', text: 'first line\nsecond line' },
    { type: 'p', text: 'next para' },
  ]);
});

test('parse: mixed document preserves order', () => {
  const src = '# Title\n\nHello **world**.\n\n- one\n- two\n```py\nprint(1)\n```\nlast paragraph';
  const blocks = MDLib.parse(src);
  assert.deepEqual(blocks, [
    { type: 'heading', level: 1, text: 'Title' },
    { type: 'p', text: 'Hello **world**.' },
    { type: 'ul', items: ['one', 'two'] },
    { type: 'code', lang: 'py', text: 'print(1)' },
    { type: 'p', text: 'last paragraph' },
  ]);
});

test('parse: empty text yields no blocks', () => {
  assert.deepEqual(MDLib.parse(''), []);
  assert.deepEqual(MDLib.parse('\n\n'), []);
});

test('parse: nested unordered list preserves indentation as children', () => {
  const blocks = MDLib.parse('- alpha\n  - nested one\n  - nested two\n- beta');
  assert.deepEqual(blocks, [
    {
      type: 'ul',
      items: [
        { text: 'alpha', children: [{ type: 'ul', items: ['nested one', 'nested two'] }] },
        'beta',
      ],
    },
  ]);
});

test('parse: deeply nested and mixed list types', () => {
  const blocks = MDLib.parse('1. one\n   - sub a\n     1. deep\n   - sub b\n2. two');
  assert.deepEqual(blocks, [
    {
      type: 'ol',
      start: 1,
      items: [
        {
          text: 'one',
          children: [
            { type: 'ul', items: [{ text: 'sub a', children: [{ type: 'ol', start: 1, items: ['deep'] }] }, 'sub b'] },
          ],
        },
        'two',
      ],
    },
  ]);
});

test('parse: tilde code fence', () => {
  const blocks = MDLib.parse('~~~python\nprint(1)\n~~~');
  assert.deepEqual(blocks, [{ type: 'code', lang: 'python', text: 'print(1)' }]);
});

test('parse: tilde fence may contain backticks', () => {
  const blocks = MDLib.parse('~~~\na ``` b\n~~~');
  assert.deepEqual(blocks, [{ type: 'code', lang: '', text: 'a ``` b' }]);
});

test('parse: indented code fence strips the fence indentation', () => {
  const blocks = MDLib.parse('  ```js\n  let x = 1;\n  ```');
  assert.deepEqual(blocks, [{ type: 'code', lang: 'js', text: 'let x = 1;' }]);
});

test('parse: space-indented code fence', () => {
  const blocks = MDLib.parse('    ~~~sh\n    echo hi\n    ~~~');
  assert.deepEqual(blocks, [{ type: 'code', lang: 'sh', text: 'echo hi' }]);
});

// ---- MDLib inline rendering (DOM stub) ----

class FakeText {
  constructor(t, doc) { this.nodeType = 3; this._t = t; this.ownerDocument = doc; }
  get textContent() { return this._t; }
  set textContent(v) { this._t = String(v); }
}

class FakeElement {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.attrs = {};
    this.ownerDocument = doc;
    this.style = {};
  }
  append(...nodes) {
    for (const n of nodes) this.children.push(typeof n === 'string' ? new FakeText(n, this.ownerDocument) : n);
  }
  set textContent(v) {
    this.children = v === '' || v == null ? [] : [new FakeText(String(v), this.ownerDocument)];
  }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] != null ? this.attrs[k] : (this[k] != null ? String(this[k]) : null); }
}

class FakeDocument {
  createElement(tag) { return new FakeElement(tag, this); }
  createTextNode(t) { return new FakeText(t, this); }
}

const fakeDoc = new FakeDocument();
const inline = (src) => {
  const p = fakeDoc.createElement('p');
  MDLib.appendInline(p, src);
  return p;
};
const findAll = (node, tag, out = []) => {
  if (node.tagName === tag.toUpperCase()) out.push(node);
  for (const c of node.children || []) findAll(c, tag, out);
  return out;
};
const describeInline = (node) => node.children.map((c) => {
  if (c.nodeType === 3) return c.textContent;
  if (c.tagName === 'A') return { tag: 'a', text: c.textContent, href: c.href, target: c.target, rel: c.rel };
  if (c.tagName === 'IMG') return { tag: 'img', src: c.src, alt: c.alt };
  if (c.tagName === 'EM' || c.tagName === 'STRONG' || c.tagName === 'CODE') return { tag: c.tagName.toLowerCase(), text: c.textContent };
  return { tag: c.tagName.toLowerCase(), text: c.textContent };
});

test('inline: snake_case identifiers are not italicized', () => {
  const p = inline('prompt_tokens and completion_tokens stay intact');
  assert.equal(p.textContent, 'prompt_tokens and completion_tokens stay intact');
  assert.equal(findAll(p, 'em').length, 0);
});

test('inline: a*b*c is not italicized', () => {
  const p = inline('a*b*c');
  assert.equal(p.textContent, 'a*b*c');
  assert.equal(findAll(p, 'em').length, 0);
});

test('inline: emphasis and strong at word boundaries still work', () => {
  const p = inline('*italic* and _also_ and **bold** and __strong__');
  assert.deepEqual(describeInline(p), [
    { tag: 'em', text: 'italic' },
    ' and ',
    { tag: 'em', text: 'also' },
    ' and ',
    { tag: 'strong', text: 'bold' },
    ' and ',
    { tag: 'strong', text: 'strong' },
  ]);
});

test('inline: underscore inside words does not consume later emphasis', () => {
  const p = inline('int my_value = 1; _real italic_');
  assert.equal(p.textContent, 'int my_value = 1; real italic');
  assert.equal(findAll(p, 'em').length, 1);
  assert.equal(findAll(p, 'em')[0].textContent, 'real italic');
});

test('inline: https link renders as safe anchor', () => {
  const p = inline('see [OpenRouter](https://openrouter.ai/models) now');
  assert.equal(p.textContent, 'see OpenRouter now');
  assert.deepEqual(describeInline(p), [
    'see ',
    { tag: 'a', text: 'OpenRouter', href: 'https://openrouter.ai/models', target: '_blank', rel: 'noopener noreferrer' },
    ' now',
  ]);
});

test('inline: link text may contain brackets and url may contain parentheses', () => {
  const p = inline('[a [b] c](https://example.com/a_(b))');
  const links = findAll(p, 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].textContent, 'a [b] c');
  assert.equal(links[0].href, 'https://example.com/a_(b)');
});

test('inline: unsafe link urls are rejected and rendered as text', () => {
  for (const url of [
    'http://example.com',
    'javascript:alert(1)',
    'https://user:pass@example.com',
    'https://user@example.com',
    'https://example.com/a b',
    'https://example.com/\u0000',
    'https://example.com/\u001b[31m',
    'data:text/html,<b>x</b>',
  ]) {
    const src = `[text](${url})`;
    const p = inline(src);
    assert.equal(findAll(p, 'a').length, 0, `expected no anchor for ${JSON.stringify(url)}`);
    assert.equal(p.textContent, src, `expected raw text for ${JSON.stringify(url)}`);
  }
});

test('inline: image with https url renders as img, not bang plus link', () => {
  const p = inline('pic ![a cat](https://example.com/cat.png)');
  assert.equal(findAll(p, 'a').length, 0);
  const imgs = findAll(p, 'img');
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].src, 'https://example.com/cat.png');
  assert.equal(imgs[0].alt, 'a cat');
  assert.equal(p.textContent, 'pic ');
  assert.ok(!p.textContent.includes('!'));
});

test('inline: image with unsafe url becomes a placeholder, not a link', () => {
  const p = inline('![alt text](http://example.com/x.png)');
  assert.equal(findAll(p, 'img').length, 0);
  assert.equal(findAll(p, 'a').length, 0);
  assert.equal(p.textContent, '[image: alt text]');
});

test('safeUrl: accepts only https without userinfo, whitespace or control chars', () => {
  assert.equal(MDLib.safeUrl('https://example.com/path?q=1#h'), 'https://example.com/path?q=1#h');
  for (const bad of [
    'http://example.com', 'ftp://example.com', '//example.com', '/relative',
    'https://u:p@example.com', 'https://u@example.com',
    'https://example.com/\n', 'https://example.com/ x', 'https://example.com/\x7f',
    'https://' + 'a'.repeat(3000) + '.com', '', null, 42,
  ]) {
    assert.equal(MDLib.safeUrl(bad), null, `expected reject ${JSON.stringify(bad)}`);
  }
});

test('openExternal: prefers Tauri opener plugin when available', () => {
  const calls = [];
  const win = { __TAURI__: { opener: { openUrl: (u) => { calls.push(['tauri', u]); return Promise.resolve(); } } }, open: (...a) => calls.push(['window', ...a]) };
  assert.equal(MDLib.openExternal('https://example.com', win), true);
  assert.deepEqual(calls, [['tauri', 'https://example.com']]);
});

test('openExternal: falls back to window.open with noopener', () => {
  const calls = [];
  const win = { open: (...a) => { calls.push(a); } };
  assert.equal(MDLib.openExternal('https://example.com/a', win), true);
  assert.deepEqual(calls, [['https://example.com/a', '_blank', 'noopener,noreferrer']]);
});

test('openExternal: rejects unsafe urls without opening anything', () => {
  const calls = [];
  const win = { open: (...a) => calls.push(a) };
  assert.equal(MDLib.openExternal('http://example.com', win), false);
  assert.equal(MDLib.openExternal('javascript:alert(1)', win), false);
  assert.deepEqual(calls, []);
});

test('render: nested list creates nested list elements', () => {
  const doc = new FakeDocument();
  const el = doc.createElement('div');
  MDLib.render(el, '- a\n  - b\n  - c\n- d');
  const lists = findAll(el, 'ul');
  assert.equal(lists.length, 2);
  const topItems = lists[0].children.filter((c) => c.tagName === 'LI');
  assert.equal(topItems.length, 2);
  assert.equal(topItems[0].children[0].textContent, 'a');
  assert.equal(topItems[0].children[1], lists[1]);
  const nestedItems = lists[1].children.filter((c) => c.tagName === 'LI');
  assert.deepEqual(nestedItems.map((li) => li.textContent), ['b', 'c']);
});

// ---- ModelLib.contentText ----

test('contentText: string returned as-is', () => {
  assert.equal(ModelLib.contentText('hello'), 'hello');
});

test('contentText: array joins text parts with newline', () => {
  const content = [
    { type: 'text', text: 'hello' },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,abc' } },
    { type: 'text', text: 'world' },
  ];
  assert.equal(ModelLib.contentText(content), 'hello\nworld');
});

test('contentText: array with only images is empty string', () => {
  assert.equal(ModelLib.contentText([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,abc' } }]), '');
});

// ---- ModelLib.userContent ----

test('userContent: plain string when no images', () => {
  assert.equal(ModelLib.userContent('hi', []), 'hi');
});

test('userContent: image only omits text part', () => {
  assert.deepEqual(ModelLib.userContent('', ['data:image/jpeg;base64,abc']), [
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,abc' } },
  ]);
});

test('userContent: text plus images builds array parts', () => {
  assert.deepEqual(ModelLib.userContent('look', ['u1', 'u2']), [
    { type: 'text', text: 'look' },
    { type: 'image_url', image_url: { url: 'u1' } },
    { type: 'image_url', image_url: { url: 'u2' } },
  ]);
});

// ---- ModelLib.filterModels ----

const models = [
  { id: 'a/b', name: 'Beta', prompt: 0.000002, completion: 0.000004, request: 0, input_modalities: ['text'] },
  { id: 'a/a', name: 'Alpha', prompt: 0, completion: 0, request: 0, input_modalities: ['text', 'image'] },
  { id: 'c/c', name: 'Gamma', prompt: 0.000001, completion: 0.000001, request: 0, input_modalities: ['text', 'image'] },
  { id: 'd/d', name: 'Delta', prompt: 0, completion: 0, request: 0, input_modalities: ['text'] },
];
const ids = (list) => list.map((m) => m.id);

test('filterModels: default sort is name', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, {})), ['a/a', 'a/b', 'd/d', 'c/c']);
});

test('filterModels: query matches name and id case-insensitively', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { q: 'GAMMA' })), ['c/c']);
  assert.deepEqual(ids(ModelLib.filterModels(models, { q: 'a/b' })), ['a/b']);
  assert.deepEqual(ids(ModelLib.filterModels(models, { q: 'zzz' })), []);
});

test('filterModels: fav filter keeps favourites', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { favs: ['a/b', 'c/c'], filter: 'fav' })), ['a/b', 'c/c']);
  assert.deepEqual(ids(ModelLib.filterModels(models, { favs: [], filter: 'fav' })), []);
});

test('filterModels: free filter needs prompt, completion and request all zero', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { filter: 'free' })), ['a/a', 'd/d']);
  const halfFree = [{ id: 'x', name: 'X', prompt: 0, completion: 0.001, request: 0, input_modalities: ['text'] }];
  assert.deepEqual(ModelLib.filterModels(halfFree, { filter: 'free' }), []);
  const perRequest = [{ id: 'r', name: 'R', prompt: 0, completion: 0, request: 0.001, input_modalities: ['text'] }];
  assert.deepEqual(ModelLib.filterModels(perRequest, { filter: 'free' }), []);
});

test('filterModels: free filter excludes missing or NaN pricing', () => {
  const bad = [
    { id: 'missing', name: 'Missing' },
    { id: 'nan', name: 'NaN', prompt: 'abc', completion: 0, request: 0 },
    { id: 'no-request', name: 'NoReq', prompt: 0, completion: 0 },
    { id: 'ok', name: 'OK', prompt: 0, completion: 0, request: 0 },
  ];
  assert.deepEqual(ids(ModelLib.filterModels(bad, { filter: 'free' })), ['ok']);
});

test('filterModels: price sort puts missing/NaN prices last and negative after real prices', () => {
  const list = [
    { id: 'nan', name: 'NaN' },
    { id: 'var', name: 'Var', prompt: -1, completion: -1, request: 0 },
    { id: 'cheap', name: 'Cheap', prompt: 0.5, completion: 1, request: 0 },
    { id: 'weird', name: 'Weird', prompt: 'abc', completion: 0, request: 0 },
  ];
  assert.deepEqual(ids(ModelLib.filterModels(list, { sort: 'price' })), ['cheap', 'nan', 'var', 'weird']);
});

test('priceLabel: free only when prompt, completion and request are numeric zero', () => {
  assert.equal(ModelLib.priceLabel({ prompt: 0, completion: 0, request: 0 }), 'free');
  assert.equal(ModelLib.priceLabel({ prompt: '0', completion: '0', request: '0' }), 'free');
  assert.equal(ModelLib.priceLabel({ prompt: 0, completion: 0 }), 'pricing unavailable');
  assert.equal(ModelLib.priceLabel({ prompt: 0, completion: 0, request: 0.01 }), '$0.00 in / $0.00 out per 1M');
  assert.equal(ModelLib.priceLabel({}), 'pricing unavailable');
  assert.equal(ModelLib.priceLabel({ prompt: 'x', completion: 0, request: 0 }), 'pricing unavailable');
});

test('priceLabel: negative pricing is shown as variable pricing', () => {
  assert.equal(ModelLib.priceLabel({ prompt: -1, completion: -1, request: 0 }), 'variable pricing');
  assert.equal(ModelLib.priceLabel({ prompt: 0.000001, completion: -1, request: 0 }), 'variable pricing');
});

test('priceLabel: formats regular per-million prices', () => {
  assert.equal(ModelLib.priceLabel({ prompt: 0.000002, completion: 0.000004, request: 0 }), '$2.00 in / $4.00 out per 1M');
});

test('filterModels: vision filter checks input_modalities', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { filter: 'vision' })), ['a/a', 'c/c']);
});

test('filterModels: price sort ascending with free first and name ties', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { sort: 'price' })), ['a/a', 'd/d', 'c/c', 'a/b']);
});

test('filterModels: price sort puts negative (variable) prices last', () => {
  const list = [
    { id: 'var', name: 'Var', prompt: -1, completion: -1 },
    { id: 'cheap', name: 'Cheap', prompt: 0.5, completion: 1 },
  ];
  assert.deepEqual(ids(ModelLib.filterModels(list, { sort: 'price' })), ['cheap', 'var']);
});

test('filterModels: combined query and filter', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { q: 'al', filter: 'vision' })), ['a/a']);
});

// ---- ActivityLib.aggregate ----

const TODAY = '2026-12-30';
const actRows = [
  { date: '2026-12-28', model: 'B/beta', provider_name: 'p', requests: 2, prompt_tokens: 100, completion_tokens: 50, usage: 0.01 },
  { date: '2026-12-28', model: 'A/alpha', provider_name: 'p', requests: 1, prompt_tokens: 10, completion_tokens: 5, usage: 0.001 },
  { date: '2026-12-27', model: 'A/alpha', provider_name: 'p', requests: 3, prompt_tokens: 200, completion_tokens: 100, usage: 0.02 },
  { date: '2026-12-20', model: 'A/alpha', provider_name: 'p', requests: 1, prompt_tokens: 1000, completion_tokens: 0, usage: 0.1 },
];

const utcDay = (offsetDays) => {
  const now = new Date();
  const ms = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + offsetDays * 86400000;
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
};
const nonZeroDates = (res) => res.days.filter((d) => d.requests || d.tokens || d.usage).map((d) => d.date);

test('aggregate: groups by date, newest first, models sorted by name', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY });
  assert.equal(res.days.length, 30);
  assert.equal(res.days[0].date, '2026-12-30');
  assert.equal(res.days[29].date, '2026-12-01');
  assert.deepEqual(nonZeroDates(res), ['2026-12-28', '2026-12-27', '2026-12-20']);
  const first = res.days.find((d) => d.date === '2026-12-28');
  assert.equal(first.requests, 3);
  assert.equal(first.tokens, 165);
  assert.ok(Math.abs(first.usage - 0.011) < 1e-9);
  assert.deepEqual(first.models.map((r) => r.model), ['A/alpha', 'B/beta']);
  const second = res.days.find((d) => d.date === '2026-12-27');
  assert.equal(second.requests, 3);
  assert.equal(second.tokens, 300);
});

test('aggregate: total sums requests, tokens and usage', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY });
  assert.deepEqual({ requests: res.total.requests, tokens: res.total.tokens }, { requests: 7, tokens: 1465 });
  assert.ok(Math.abs(res.total.usage - 0.131) < 1e-9);
});

test('aggregate: default window is 30 days ending at today (UTC)', () => {
  const rows = [
    { date: utcDay(0), model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
    { date: utcDay(-2), model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
    { date: utcDay(-29), model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
    { date: utcDay(-30), model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
  ];
  const res = ActivityLib.aggregate(rows, {});
  assert.equal(res.days.length, 30);
  assert.equal(res.days[0].date, utcDay(0));
  assert.equal(res.days[29].date, utcDay(-29));
  assert.deepEqual(nonZeroDates(res), [utcDay(0), utcDay(-2), utcDay(-29)]);
  assert.equal(res.total.requests, 3);
});

test('aggregate: window is anchored to today UTC, not the newest row date', () => {
  const old = [
    { date: '2020-01-10', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
    { date: '2020-01-04', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
    { date: '2020-01-03', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
  ];
  const res = ActivityLib.aggregate(old, { days: 7, today: '2020-01-10' });
  // window 2020-01-04 .. 2020-01-10 inclusive: 2020-01-03 is outside
  assert.equal(res.days.length, 7);
  assert.equal(res.days[0].date, '2020-01-10');
  assert.equal(res.days[6].date, '2020-01-04');
  assert.deepEqual(nonZeroDates(res), ['2020-01-10', '2020-01-04']);
  assert.equal(res.total.requests, 2);
  assert.equal(res.total.tokens, 4);
});

test('aggregate: 7-day window drops rows older than 7 days before today UTC', () => {
  const res = ActivityLib.aggregate(actRows, { days: 7, today: TODAY });
  assert.equal(res.days.length, 7);
  assert.equal(res.days[0].date, '2026-12-30');
  assert.equal(res.days[6].date, '2026-12-24');
  assert.deepEqual(nonZeroDates(res), ['2026-12-28', '2026-12-27']);
  assert.equal(res.total.requests, 6);
  assert.equal(res.total.tokens, 465);
});

test('aggregate: 14-day window includes 2026-12-20 and starts 13 days back', () => {
  const res = ActivityLib.aggregate(actRows, { days: 14, today: TODAY });
  assert.equal(res.days.length, 14);
  assert.equal(res.days[0].date, '2026-12-30');
  assert.equal(res.days[13].date, '2026-12-17');
  assert.deepEqual(nonZeroDates(res), ['2026-12-28', '2026-12-27', '2026-12-20']);
});

test('aggregate: missing days in the window are filled with zero entries', () => {
  const rows = [{ date: '2026-12-28', model: 'm/one', requests: 2, prompt_tokens: 10, completion_tokens: 5, usage: 0.02 }];
  const res = ActivityLib.aggregate(rows, { days: 7, today: TODAY });
  assert.equal(res.days.length, 7);
  for (const date of ['2026-12-30', '2026-12-29', '2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24']) {
    const d = res.days.find((x) => x.date === date);
    assert.ok(d, 'missing filled day ' + date);
    assert.deepEqual(
      { requests: d.requests, tokens: d.tokens, usage: d.usage, prompt_tokens: d.prompt_tokens, completion_tokens: d.completion_tokens, models: d.models },
      { requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, models: [] }
    );
  }
  const day = res.days.find((x) => x.date === '2026-12-28');
  assert.equal(day.requests, 2);
  assert.equal(day.tokens, 15);
});

test('aggregate: today may be accepted as a Date object in UTC', () => {
  const res = ActivityLib.aggregate(actRows, { days: 7, today: new Date('2026-12-30T23:59:59Z') });
  assert.equal(res.days[0].date, '2026-12-30');
  assert.equal(res.days.length, 7);
});

test('aggregate: rows after today UTC are ignored', () => {
  const rows = [
    { date: '2027-01-02', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '2026-12-28', model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
  ];
  const res = ActivityLib.aggregate(rows, { days: 30, today: TODAY });
  assert.deepEqual(nonZeroDates(res), ['2026-12-28']);
  assert.equal(res.total.requests, 1);
});

test('aggregate: rows outside the window yield no days and zero totals', () => {
  const rows = [{ date: '2020-01-01', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 }];
  const res = ActivityLib.aggregate(rows, { days: 7, today: TODAY });
  assert.deepEqual(res.days, []);
  assert.equal(res.total.requests, 0);
  assert.deepEqual(res.byModel, []);
});

test('aggregate: model filter is a case-insensitive substring on row.model', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY, model: 'ALP' });
  assert.deepEqual(nonZeroDates(res), ['2026-12-28', '2026-12-27', '2026-12-20']);
  assert.ok(res.days.every((d) => d.models.every((r) => r.model === 'A/alpha')));
  assert.equal(res.total.requests, 5);
  const beta = ActivityLib.aggregate(actRows, { days: 30, today: TODAY, model: 'beta' });
  assert.equal(beta.days.length, 30);
  assert.deepEqual(nonZeroDates(beta), ['2026-12-28']);
  assert.equal(beta.total.requests, 2);
  assert.equal(beta.total.tokens, 150);
});

test('aggregate: ignores rows without a valid YYYY-MM-DD date', () => {
  const rows = [
    { date: 'not-a-date', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: undefined, model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '2026-12-28', model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
  ];
  const res = ActivityLib.aggregate(rows, { days: 30, today: TODAY });
  assert.deepEqual(nonZeroDates(res), ['2026-12-28']);
  assert.deepEqual(res.total.requests, 1);
  assert.equal(res.total.tokens, 5);
});

test('aggregate: rejects impossible calendar dates instead of rolling them over', () => {
  const rows = [
    { date: '2026-02-31', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '2026-13-01', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '2025-02-29', model: 'm', requests: 9, prompt_tokens: 9, completion_tokens: 9, usage: 9 },
    { date: '2024-02-29', model: 'm', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.01 },
  ];
  const res = ActivityLib.aggregate(rows, { days: 30, today: '2024-02-29' });
  assert.ok(res.days.some((d) => d.date === '2024-02-29'));
  assert.equal(res.total.requests, 1);
});

test('aggregate: sums reasoning and cached tokens per day, model and total', () => {
  const rows = [
    { date: '2026-12-28', model: 'a/m', requests: 1, prompt_tokens: 10, completion_tokens: 5, reasoning_tokens: 2, cached_tokens: 4, usage: 0.01 },
    { date: '2026-12-28', model: 'b/m', requests: 1, prompt_tokens: 8, completion_tokens: 3, reasoning_tokens: 1, cached_tokens: 6, usage: 0.02 },
  ];
  const res = ActivityLib.aggregate(rows, { days: 30 });
  const day = res.days.find((d) => d.date === '2026-12-28');
  assert.equal(day.reasoning_tokens, 3);
  assert.equal(day.cached_tokens, 10);
  assert.equal(res.total.reasoning_tokens, 3);
  assert.equal(res.total.cached_tokens, 10);
  const a = res.byModel.find((m) => m.model === 'a/m');
  assert.equal(a.reasoning_tokens, 2);
  assert.equal(a.cached_tokens, 4);
});

const EMPTY_AGG = {
  days: [],
  total: {
    requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0,
    reasoning_tokens: 0, cached_tokens: 0, avg: 0,
  },
  byModel: [],
};

test('aggregate: empty or non-array input gives zero totals', () => {
  assert.deepEqual(ActivityLib.aggregate([], { days: 30 }), EMPTY_AGG);
  assert.deepEqual(ActivityLib.aggregate(null, {}), EMPTY_AGG);
});

test('aggregate v2: total includes prompt, completion tokens and avg', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY });
  assert.equal(res.total.prompt_tokens, 1310);
  assert.equal(res.total.completion_tokens, 155);
  assert.ok(Math.abs(res.total.avg - 0.131 / 7) < 1e-9);
  assert.equal(res.total.tokens, res.total.prompt_tokens + res.total.completion_tokens);
});

test('aggregate v2: days carry prompt and completion token sums', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY });
  const d28 = res.days.find((d) => d.date === '2026-12-28');
  const d27 = res.days.find((d) => d.date === '2026-12-27');
  const d20 = res.days.find((d) => d.date === '2026-12-20');
  assert.equal(d28.prompt_tokens, 110);
  assert.equal(d28.completion_tokens, 55);
  assert.equal(d27.prompt_tokens, 200);
  assert.equal(d27.completion_tokens, 100);
  assert.equal(d20.prompt_tokens, 1000);
  assert.equal(d20.completion_tokens, 0);
});

test('aggregate v2: byModel sums per model sorted by usage desc then name', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, today: TODAY });
  assert.deepEqual(res.byModel.map((m) => m.model), ['A/alpha', 'B/beta']);
  const alpha = res.byModel[0];
  assert.equal(alpha.requests, 5);
  assert.equal(alpha.tokens, 1315);
  assert.ok(Math.abs(alpha.usage - 0.121) < 1e-9);
  const beta = res.byModel[1];
  assert.equal(beta.requests, 2);
  assert.equal(beta.tokens, 150);
  assert.ok(Math.abs(beta.usage - 0.01) < 1e-9);
});

test('aggregate v2: byModel respects window and model filter', () => {
  const res = ActivityLib.aggregate(actRows, { days: 7, today: TODAY, model: 'alpha' });
  assert.deepEqual(res.byModel.map((m) => m.model), ['A/alpha']);
  assert.equal(res.byModel[0].requests, 4);
  assert.equal(res.byModel[0].tokens, 315);
});

test('aggregate v2: byModel puts missing model under (unknown)', () => {
  const rows = [
    { date: '2026-12-28', requests: 1, prompt_tokens: 2, completion_tokens: 3, usage: 0.02 },
    { date: '2026-12-28', model: null, requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.01 },
    { date: '2026-12-28', model: 'm/one', requests: 1, prompt_tokens: 1, completion_tokens: 0, usage: 0.02 },
  ];
  const res = ActivityLib.aggregate(rows, { days: 30, today: TODAY });
  assert.deepEqual(res.byModel.map((m) => m.model), ['(unknown)', 'm/one']);
  assert.equal(res.byModel[0].requests, 2);
  assert.equal(res.byModel[0].tokens, 7);
  assert.ok(Math.abs(res.byModel[0].usage - 0.03) < 1e-9);
});

test('aggregate v2: avg is zero when there are no requests', () => {
  const rows = [{ date: '2026-12-28', model: 'm', requests: 0, prompt_tokens: 1, completion_tokens: 2, usage: 0.01 }];
  const res = ActivityLib.aggregate(rows, { days: 30, today: TODAY });
  assert.equal(res.total.avg, 0);
});

// ---- ActivityLib.needsRefresh ----

test('needsRefresh: true without cache or invalid timestamp', () => {
  assert.equal(ActivityLib.needsRefresh(null, 1000, 60000), true);
  assert.equal(ActivityLib.needsRefresh(undefined, 1000, 60000), true);
  assert.equal(ActivityLib.needsRefresh(NaN, 1000, 60000), true);
});

test('needsRefresh: false while cache is within TTL, true once TTL elapsed', () => {
  assert.equal(ActivityLib.needsRefresh(1000, 1000 + 59999, 60000), false);
  assert.equal(ActivityLib.needsRefresh(1000, 1000 + 60000, 60000), true);
  assert.equal(ActivityLib.needsRefresh(1000, 1000 + 120000, 60000), true);
});

// ---- LogLib.filter ----

const logEntries = [
  { id: 'g1', ts: 1, model: 'kimi/k3', prompt: 'Say hello', reply: 'Hello there', reasoning: 'greet', tokens: 10, cost: 0.001 },
  { id: 'g2', ts: 2, model: 'claude/sonnet', prompt: 'Write code', reply: 'const x = 1;', reasoning: 'plan it', tokens: 20, cost: 0.002 },
  { id: 'g3', ts: 3, model: 'kimi/k3', prompt: 'Sum it up', reply: 'Done', reasoning: null, tokens: null, cost: null },
];
const logIds = (list) => list.map((e) => e.id);

test('filter: empty query returns all entries in order', () => {
  assert.deepEqual(logIds(LogLib.filter(logEntries, '')), ['g1', 'g2', 'g3']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, '   ')), ['g1', 'g2', 'g3']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, null)), ['g1', 'g2', 'g3']);
});

test('filter: matches prompt, reply, reasoning and model case-insensitively', () => {
  assert.deepEqual(logIds(LogLib.filter(logEntries, 'CONST')), ['g2']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, 'hello')), ['g1']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, 'PLAN')), ['g2']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, 'KIMI')), ['g1', 'g3']);
  assert.deepEqual(logIds(LogLib.filter(logEntries, 'zzz')), []);
});

test('filter: handles missing text fields', () => {
  const sparse = [{ id: 's1', model: 'm' }, { id: 's2', prompt: 'needle' }];
  assert.deepEqual(logIds(LogLib.filter(sparse, 'needle')), ['s2']);
  assert.deepEqual(logIds(LogLib.filter(sparse, 'm')), ['s1']);
});

// ---- LogLib.totals ----

test('totals: counts entries and sums tokens and cost, ignoring null fields', () => {
  const t = LogLib.totals(logEntries);
  assert.equal(t.count, 3);
  assert.equal(t.tokens, 30);
  assert.ok(Math.abs(t.cost - 0.003) < 1e-9);
});

test('totals: empty input yields zeros', () => {
  assert.deepEqual(LogLib.totals([]), { count: 0, tokens: 0, cost: 0 });
  assert.deepEqual(LogLib.totals(null), { count: 0, tokens: 0, cost: 0 });
});

// ---- LogLib.shouldLogStream ----

test('shouldLogStream: logs finished streams with content or usage', () => {
  assert.equal(LogLib.shouldLogStream({ content: 'hi' }), true);
  assert.equal(LogLib.shouldLogStream({ reasoning: 'think' }), true);
  assert.equal(LogLib.shouldLogStream({ usage: { total_tokens: 5 } }), true);
  assert.equal(LogLib.shouldLogStream({ usage: { cost: 0.01 } }), true);
});

test('shouldLogStream: cancelled streams log when content or usage exists', () => {
  assert.equal(LogLib.shouldLogStream({ content: 'partial', cancelled: true }), true);
  assert.equal(LogLib.shouldLogStream({ reasoning: 'partial', cancelled: true }), true);
  assert.equal(LogLib.shouldLogStream({ content: '', usage: { prompt_tokens: 3 }, cancelled: true }), true);
});

test('shouldLogStream: empty cancelled or failed streams are not logged', () => {
  assert.equal(LogLib.shouldLogStream({ cancelled: true }), false);
  assert.equal(LogLib.shouldLogStream({ content: '', reasoning: '', usage: null, cancelled: true }), false);
  assert.equal(LogLib.shouldLogStream({ usage: {} }), false);
  assert.equal(LogLib.shouldLogStream({ content: 'x', failed: true }), false);
  assert.equal(LogLib.shouldLogStream(null), false);
});

// ---- StorageLib ----

test('safeParseArray: valid JSON array returns it', () => {
  assert.deepEqual(StorageLib.safeParseArray('[1,{"a":2}]'), [1, { a: 2 }]);
});

test('safeParseArray: corrupt JSON falls back to empty array', () => {
  assert.deepEqual(StorageLib.safeParseArray('[{broken'), []);
  assert.deepEqual(StorageLib.safeParseArray('not json'), []);
});

test('safeParseArray: non-array JSON and empty input give empty array', () => {
  assert.deepEqual(StorageLib.safeParseArray('{"a":1}'), []);
  assert.deepEqual(StorageLib.safeParseArray('null'), []);
  assert.deepEqual(StorageLib.safeParseArray('42'), []);
  assert.deepEqual(StorageLib.safeParseArray(''), []);
  assert.deepEqual(StorageLib.safeParseArray(null), []);
  assert.deepEqual(StorageLib.safeParseArray(undefined), []);
});

test('isQuotaError: recognizes quota errors by name or code', () => {
  assert.equal(StorageLib.isQuotaError({ name: 'QuotaExceededError' }), true);
  assert.equal(StorageLib.isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' }), true);
  assert.equal(StorageLib.isQuotaError({ code: 22 }), true);
  assert.equal(StorageLib.isQuotaError({ name: 'TypeError' }), false);
  assert.equal(StorageLib.isQuotaError(null), false);
});

test('write: stores value and returns true on success', () => {
  const map = new Map();
  const storage = { setItem: (k, v) => map.set(k, v) };
  assert.equal(StorageLib.write(storage, 'k', 'v'), true);
  assert.equal(map.get('k'), 'v');
});

test('write: quota error invokes callback and returns false without throwing', () => {
  const err = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
  const storage = { setItem: () => { throw err; } };
  let seen = null;
  assert.equal(StorageLib.write(storage, 'k', 'v', (e) => { seen = e; }), false);
  assert.equal(seen, err);
});

test('write: non-quota error returns false and does not call quota callback', () => {
  const storage = { setItem: () => { throw new Error('denied'); } };
  let called = false;
  assert.equal(StorageLib.write(storage, 'k', 'v', () => { called = true; }), false);
  assert.equal(called, false);
});

test('stripImageData: drops images from older user messages, keeps latest when asked', () => {
  const convs = [
    {
      id: 'c1',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'old' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,OLD' } }] },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: [{ type: 'text', text: 'new' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,NEW' } }] },
      ],
    },
  ];
  const kept = StorageLib.stripImageData(convs, { keepLatest: true });
  assert.deepEqual(kept[0].messages[0].content, [{ type: 'text', text: 'old' }]);
  assert.equal(kept[0].messages[2].content.length, 2);
  assert.equal(kept[0].messages[2].content[1].image_url.url, 'data:image/jpeg;base64,NEW');
  // original not mutated
  assert.equal(convs[0].messages[0].content.length, 2);
});

test('stripImageData: keepLatest false drops all image parts and handles image-only messages', () => {
  const convs = [
    { id: 'c1', messages: [
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,A' } }] },
      { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,B' } }] },
      { role: 'user', content: 'plain string' },
    ] },
  ];
  const bare = StorageLib.stripImageData(convs, { keepLatest: false });
  assert.equal(bare[0].messages[0].content, '');
  assert.deepEqual(bare[0].messages[1].content, [{ type: 'text', text: 'hi' }]);
  assert.equal(bare[0].messages[2].content, 'plain string');
});

test('stripImageData: tolerates non-array input and conversations without messages', () => {
  assert.deepEqual(StorageLib.stripImageData(null), []);
  assert.deepEqual(StorageLib.stripImageData([{ id: 'x' }]), [{ id: 'x', messages: [] }]);
});

// ---- SseLib.parseLine ----

test('parseLine: non-data lines are ignored', () => {
  assert.equal(SseLib.parseLine(''), null);
  assert.equal(SseLib.parseLine(': keep-alive'), null);
  assert.equal(SseLib.parseLine('event: ping'), null);
  assert.equal(SseLib.parseLine('data: '), null);
});

test('parseLine: [DONE] yields done event', () => {
  assert.deepEqual(SseLib.parseLine('data: [DONE]'), { type: 'done' });
});

test('parseLine: delta content, reasoning and id', () => {
  assert.deepEqual(
    SseLib.parseLine('data: {"id":"gen-1","choices":[{"delta":{"content":"Hi","reasoning":"hmm"}}]}'),
    { type: 'delta', id: 'gen-1', content: 'Hi', reasoning: 'hmm' }
  );
});

test('parseLine: finish chunk keeps content and usage', () => {
  assert.deepEqual(
    SseLib.parseLine('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}],"usage":{"total_tokens":7}}'),
    { type: 'delta', id: '', content: 'Hi', reasoning: '', finish_reason: 'stop', usage: { total_tokens: 7 } }
  );
});

test('parseLine: null error is ignored, real error becomes error event', () => {
  assert.deepEqual(
    SseLib.parseLine('data: {"error":null,"choices":[{"delta":{"content":"Hi"}}]}'),
    { type: 'delta', id: '', content: 'Hi', reasoning: '' }
  );
  assert.deepEqual(
    SseLib.parseLine('data: {"error":{"message":"boom","code":500}}'),
    { type: 'error', message: 'boom' }
  );
});

test('parseLine: invalid or truncated JSON is ignored', () => {
  assert.equal(SseLib.parseLine('data: {"choices":[{"delta":{"content":"tru'), null);
  assert.equal(SseLib.parseLine('data: not json'), null);
});

// ---- BackLib.route ----

test('back: nothing open lets the system handle back', () => {
  assert.equal(BackLib.route({}), 'default');
  assert.equal(BackLib.route(null), 'default');
  assert.equal(BackLib.route({ sheetOpen: false, streaming: false, tokenOpen: false }), 'default');
});

test('back: open sheet closes before anything else', () => {
  assert.equal(BackLib.route({ sheetOpen: true, streaming: true, tokenOpen: true, tokenDismissable: true }), 'close-sheet');
});

test('back: open log detail inside sheet returns to log list', () => {
  assert.equal(BackLib.route({ sheetOpen: true, logDetail: true }), 'log-list');
});

test('back: dismissable token screen hides instead of exiting', () => {
  assert.equal(BackLib.route({ tokenOpen: true, tokenDismissable: true }), 'hide-token');
});

test('back: mandatory token screen at startup keeps default exit', () => {
  assert.equal(BackLib.route({ tokenOpen: true, tokenDismissable: false }), 'default');
});

test('back: running stream stops instead of killing the app', () => {
  assert.equal(BackLib.route({ streaming: true }), 'stop-stream');
});

// ---- MetaLib.classifyError ----

test('classifyError: 401 status is an auth error', () => {
  const e = MetaLib.classifyError({ message: 'HTTP 401', status: 401 }, true);
  assert.equal(e.kind, 'auth');
  assert.equal(e.retryable, false);
});

test('classifyError: auth message patterns stay auth errors', () => {
  for (const msg of ['No API key found', 'Unauthorized', 'user not found', 'Invalid API key']) {
    assert.equal(MetaLib.classifyError(new Error(msg), true).kind, 'auth');
  }
  const flagged = Object.assign(new Error('nope'), { unauthorized: true });
  assert.equal(MetaLib.classifyError(flagged, true).kind, 'auth');
});

test('classifyError: navigator offline turns errors into offline kind', () => {
  const e = MetaLib.classifyError(new Error('Failed to fetch'), false);
  assert.equal(e.kind, 'offline');
  assert.equal(e.message, 'Failed to fetch');
  assert.equal(e.retryable, true);
});

test('classifyError: network errors count as offline even when navigator.onLine is true', () => {
  assert.equal(MetaLib.classifyError(new TypeError('Failed to fetch'), true).kind, 'offline');
  assert.equal(MetaLib.classifyError(new Error('NetworkError when attempting to fetch resource.'), true).kind, 'offline');
  assert.equal(MetaLib.classifyError(new Error('fetch failed'), true).kind, 'offline');
});

test('classifyError: HTTP errors keep status and message', () => {
  const e = MetaLib.classifyError({ message: 'HTTP 500', status: 500 }, true);
  assert.equal(e.kind, 'http');
  assert.equal(e.status, 500);
  assert.equal(e.message, 'HTTP 500');
  assert.equal(e.retryable, true);
});

test('classifyError: generic and empty errors are retryable', () => {
  const e = MetaLib.classifyError(new Error('boom'), true);
  assert.equal(e.kind, 'error');
  assert.equal(e.message, 'boom');
  assert.equal(e.retryable, true);
  const empty = MetaLib.classifyError(null, true);
  assert.equal(empty.kind, 'error');
  assert.ok(empty.message.length > 0);
});

// ---- MetaLib.reduceMeta ----

const errOffline = { kind: 'offline', message: 'down', retryable: true };
const errHttp = { kind: 'http', status: 503, message: 'HTTP 503', retryable: true };

test('initialMeta: defaults online and idle', () => {
  const s = MetaLib.initialMeta();
  assert.equal(s.online, true);
  assert.deepEqual(s.models, []);
  assert.equal(s.modelsStatus, 'idle');
  assert.equal(s.modelsError, null);
  assert.equal(s.keyStatus, 'idle');
  assert.equal(s.key, null);
  assert.equal(s.keyError, null);
  assert.equal(MetaLib.initialMeta(false).online, false);
});

test('reduceMeta: start moves to loading and clears previous errors', () => {
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'models-error', error: errOffline });
  s = MetaLib.reduceMeta(s, { type: 'key-error', error: errHttp });
  s = MetaLib.reduceMeta(s, { type: 'models-start' });
  s = MetaLib.reduceMeta(s, { type: 'key-start' });
  assert.equal(s.modelsStatus, 'loading');
  assert.equal(s.modelsError, null);
  assert.equal(s.keyStatus, 'loading');
  assert.equal(s.keyError, null);
});

test('reduceMeta: key failure does not undo loaded models', () => {
  const list = [{ id: 'a/b' }];
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'models-start' });
  s = MetaLib.reduceMeta(s, { type: 'key-start' });
  s = MetaLib.reduceMeta(s, { type: 'models-ok', models: list });
  s = MetaLib.reduceMeta(s, { type: 'key-error', error: errOffline });
  assert.equal(s.modelsStatus, 'ready');
  assert.equal(s.modelsError, null);
  assert.deepEqual(s.models, list);
  assert.equal(s.keyStatus, 'error');
  assert.equal(s.key, null);
  assert.deepEqual(s.keyError, errOffline);
});

test('reduceMeta: models-ok normalizes non-array input and clears error', () => {
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'models-error', error: errHttp });
  s = MetaLib.reduceMeta(s, { type: 'models-ok', models: null });
  assert.deepEqual(s.models, []);
  assert.equal(s.modelsStatus, 'ready');
  assert.equal(s.modelsError, null);
});

test('reduceMeta: models-error keeps previously loaded models for stale display', () => {
  const list = [{ id: 'x' }];
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'models-ok', models: list });
  s = MetaLib.reduceMeta(s, { type: 'models-error', error: errOffline });
  assert.deepEqual(s.models, list);
  assert.equal(s.modelsStatus, 'error');
  assert.deepEqual(s.modelsError, errOffline);
});

test('reduceMeta: key-ok stores key and clears key error', () => {
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'key-error', error: errHttp });
  s = MetaLib.reduceMeta(s, { type: 'key-ok', key: { usage_daily: 1 } });
  assert.deepEqual(s.key, { usage_daily: 1 });
  assert.equal(s.keyStatus, 'ready');
  assert.equal(s.keyError, null);
});

test('reduceMeta: online action updates connectivity flag', () => {
  let s = MetaLib.initialMeta(true);
  s = MetaLib.reduceMeta(s, { type: 'online', online: false });
  assert.equal(s.online, false);
  s = MetaLib.reduceMeta(s, { type: 'online', online: true });
  assert.equal(s.online, true);
});

test('reduceMeta: error actions get a default error object and unknown actions are ignored', () => {
  const s = MetaLib.initialMeta(true);
  const a = MetaLib.reduceMeta(s, { type: 'models-error' });
  assert.equal(a.modelsStatus, 'error');
  assert.ok(a.modelsError && a.modelsError.message);
  assert.equal(a.modelsError.retryable, true);
  const b = MetaLib.reduceMeta(s, { type: 'key-error' });
  assert.equal(b.keyStatus, 'error');
  assert.ok(b.keyError && b.keyError.message);
  assert.equal(MetaLib.reduceMeta(s, { type: 'unknown' }), s);
});

// ---- UtilLib.nearBottom ----

test('nearBottom: true when scrolled to the bottom', () => {
  assert.equal(UtilLib.nearBottom(900, 100, 1000), true);
});

test('nearBottom: true within threshold and false beyond it', () => {
  // distance = 1000 - 900 - 100 = 0; scroll up 60px => distance 60
  assert.equal(UtilLib.nearBottom(840, 100, 1000, 60), true);
  // scroll up 61px => distance 61
  assert.equal(UtilLib.nearBottom(839, 100, 1000, 60), false);
  // default threshold is 60
  assert.equal(UtilLib.nearBottom(840, 100, 1000), true);
  assert.equal(UtilLib.nearBottom(800, 100, 1000), false);
});

test('nearBottom: short content is always near bottom', () => {
  assert.equal(UtilLib.nearBottom(0, 500, 200, 60), true);
});

// ---- UtilLib.debounce ----

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('debounce: collapses rapid calls into one with the last arguments and this', async () => {
  const calls = [];
  const obj = {
    fn: UtilLib.debounce(function (v) { calls.push({ self: this, v }); }, 15),
  };
  obj.fn('a');
  obj.fn('b');
  obj.fn('c');
  assert.equal(calls.length, 0);
  await sleep(40);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].v, 'c');
  assert.equal(calls[0].self, obj);
});

test('debounce: fires again after the quiet period', async () => {
  const calls = [];
  const fn = UtilLib.debounce((v) => calls.push(v), 10);
  fn(1);
  await sleep(30);
  fn(2);
  await sleep(30);
  assert.deepEqual(calls, [1, 2]);
});

test('debounce: cancel drops a pending call', async () => {
  const calls = [];
  const fn = UtilLib.debounce((v) => calls.push(v), 15);
  fn('x');
  fn.cancel();
  await sleep(40);
  assert.deepEqual(calls, []);
});

// ---- A11yLib ----

test('a11y: star label includes model name and pressed state', () => {
  assert.equal(A11yLib.starLabel('Claude Sonnet', false), 'Add Claude Sonnet to favourites');
  assert.equal(A11yLib.starLabel('Claude Sonnet', true), 'Remove Claude Sonnet from favourites');
  assert.equal(A11yLib.starLabel('', false), 'Add model to favourites');
});

test('a11y: chip pressed reflects active filter', () => {
  assert.equal(A11yLib.chipPressed('fav', 'fav'), true);
  assert.equal(A11yLib.chipPressed('fav', 'all'), false);
  assert.equal(A11yLib.chipPressed(30, '30'), true);
});

test('a11y: activation keys are Enter and Space', () => {
  assert.equal(A11yLib.isActivationKey('Enter'), true);
  assert.equal(A11yLib.isActivationKey(' '), true);
  assert.equal(A11yLib.isActivationKey('a'), false);
  assert.equal(A11yLib.isActivationKey('Escape'), false);
});

test('a11y: live messages are short status strings', () => {
  assert.equal(A11yLib.liveMessage('start'), 'Assistant is responding');
  assert.equal(A11yLib.liveMessage('done'), 'Response complete');
  assert.equal(A11yLib.liveMessage('stopped'), 'Response stopped');
  assert.equal(A11yLib.liveMessage('error'), 'Request failed');
  assert.equal(A11yLib.liveMessage('unknown'), '');
});

test('chatPinLabel: names the chat and the pin action', () => {
  assert.equal(A11yLib.chatPinLabel('Trip planning', false), 'Pin chat Trip planning');
  assert.equal(A11yLib.chatPinLabel('Trip planning', true), 'Unpin chat Trip planning');
  assert.equal(A11yLib.chatPinLabel('', false), 'Pin chat');
  assert.equal(A11yLib.chatPinLabel(null, true), 'Unpin chat');
});

// ---- ChatLib.canMutate ----

test('canMutate: allowed when idle', () => {
  assert.equal(ChatLib.canMutate(false), true);
  assert.equal(ChatLib.canMutate(undefined), true);
});

test('canMutate: blocked while a reply is streaming', () => {
  assert.equal(ChatLib.canMutate(true), false);
});

// ---- ChatLib title / filter / sort / remove ----

test('chatTitle: prefers a non-empty custom title, trimmed', () => {
  assert.equal(ChatLib.chatTitle({ title: '  Trip planning  ', messages: [{ role: 'user', content: 'hi' }] }), 'Trip planning');
});

test('chatTitle: falls back to the first user message, collapsed and capped at 60 chars', () => {
  const c = { title: '', messages: [{ role: 'assistant', content: 'greeting' }, { role: 'user', content: '  Hello\n   world  ' }] };
  assert.equal(ChatLib.chatTitle(c), 'Hello world');
  const long = { messages: [{ role: 'user', content: 'x'.repeat(80) }] };
  assert.equal(ChatLib.chatTitle(long), 'x'.repeat(60));
});

test('chatTitle: reads text parts from array content and ignores images', () => {
  const c = { messages: [{ role: 'user', content: [{ type: 'text', text: 'Describe this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] };
  assert.equal(ChatLib.chatTitle(c), 'Describe this');
});

test('chatTitle: empty or legacy-shaped chats yield "Empty chat"', () => {
  assert.equal(ChatLib.chatTitle({ messages: [] }), 'Empty chat');
  assert.equal(ChatLib.chatTitle({ title: '   ', messages: [] }), 'Empty chat');
  assert.equal(ChatLib.chatTitle({}), 'Empty chat');
  assert.equal(ChatLib.chatTitle({ messages: [{ role: 'assistant', content: 'only assistant' }] }), 'Empty chat');
  assert.equal(ChatLib.chatTitle(null), 'Empty chat');
  assert.equal(ChatLib.chatTitle(undefined), 'Empty chat');
});

test('filterChats: empty query returns all chats unchanged', () => {
  const convs = [{ id: 'a', title: 'Trip planning', messages: [] }, { id: 'b', messages: [{ role: 'user', content: 'poem' }] }];
  assert.deepEqual(ChatLib.filterChats(convs, ''), convs);
  assert.deepEqual(ChatLib.filterChats(convs, '   '), convs);
  assert.deepEqual(ChatLib.filterChats(convs, null), convs);
});

test('filterChats: matches custom title, case-insensitively', () => {
  const convs = [
    { id: 'a', title: 'Trip planning', messages: [{ role: 'user', content: 'hotels in Rome' }] },
    { id: 'b', messages: [{ role: 'user', content: 'Write a poem' }, { role: 'assistant', content: 'Roses are red' }] },
  ];
  assert.deepEqual(ChatLib.filterChats(convs, 'TRIP').map((c) => c.id), ['a']);
});

test('filterChats: matches user and assistant message text', () => {
  const convs = [
    { id: 'a', title: 'Trip planning', messages: [{ role: 'user', content: 'hotels in Rome' }] },
    { id: 'b', messages: [{ role: 'user', content: 'Write a poem' }, { role: 'assistant', content: 'Roses are red' }] },
    { id: 'c', title: '', messages: [] },
  ];
  assert.deepEqual(ChatLib.filterChats(convs, 'rome').map((c) => c.id), ['a']);
  assert.deepEqual(ChatLib.filterChats(convs, 'ROSES').map((c) => c.id), ['b']);
  assert.deepEqual(ChatLib.filterChats(convs, 'poem').map((c) => c.id), ['b']);
  assert.deepEqual(ChatLib.filterChats(convs, 'zzz'), []);
});

test('filterChats: tolerates missing messages and non-array input', () => {
  const convs = [{ id: 'legacy' }, { id: 'a', messages: [{ role: 'user', content: 'alpha' }] }];
  assert.deepEqual(ChatLib.filterChats(convs, '').map((c) => c.id), ['legacy', 'a']);
  assert.deepEqual(ChatLib.filterChats(convs, 'alpha').map((c) => c.id), ['a']);
  assert.deepEqual(ChatLib.filterChats(null, 'x'), []);
  assert.deepEqual(ChatLib.filterChats(undefined, ''), []);
});

test('sortChats: pinned chats first, then newest updatedAt, stable ties', () => {
  const old = { id: 'old', updatedAt: 100 };
  const recent = { id: 'recent', updatedAt: 300 };
  const pinOld = { id: 'pin-old', pinned: true, updatedAt: 50 };
  const pinNew = { id: 'pin-new', pinned: true, updatedAt: 200 };
  const tie = { id: 'tie', updatedAt: 300 };
  const input = [old, recent, pinOld, pinNew, tie];
  const out = ChatLib.sortChats(input);
  assert.deepEqual(out.map((c) => c.id), ['pin-new', 'pin-old', 'recent', 'tie', 'old']);
  assert.deepEqual(input.map((c) => c.id), ['old', 'recent', 'pin-old', 'pin-new', 'tie']);
});

test('sortChats: missing/invalid updatedAt sorts last while keeping legacy order', () => {
  const legacy1 = { id: 'legacy1' };
  const legacy2 = { id: 'legacy2', updatedAt: 'nope' };
  const legacy3 = { id: 'legacy3' };
  const dated = { id: 'dated', updatedAt: 10 };
  const pinnedLegacy = { id: 'pinned-legacy', pinned: true };
  const out = ChatLib.sortChats([legacy1, legacy2, dated, legacy3, pinnedLegacy]);
  assert.deepEqual(out.map((c) => c.id), ['pinned-legacy', 'dated', 'legacy1', 'legacy2', 'legacy3']);
  assert.deepEqual(ChatLib.sortChats(null), []);
});

test('removeConv: removes by id without mutating the input', () => {
  const convs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const out = ChatLib.removeConv(convs, 'b');
  assert.deepEqual(out.map((c) => c.id), ['a', 'c']);
  assert.deepEqual(convs.map((c) => c.id), ['a', 'b', 'c']);
  assert.notEqual(out, convs);
});

test('removeConv: unknown/null id returns a copy and tolerates non-arrays', () => {
  const convs = [{ id: 'a' }];
  assert.deepEqual(ChatLib.removeConv(convs, 'zzz'), [{ id: 'a' }]);
  assert.deepEqual(ChatLib.removeConv(convs, undefined), [{ id: 'a' }]);
  assert.notEqual(ChatLib.removeConv(convs, 'zzz'), convs);
  assert.deepEqual(ChatLib.removeConv(null, 'a'), []);
});

// ---- StreamLib ----

test('isPartialAnswer: true for text or reasoning, false for empty', () => {
  assert.equal(StreamLib.isPartialAnswer({ content: 'Hello', reasoning: '' }), true);
  assert.equal(StreamLib.isPartialAnswer({ content: '', reasoning: 'thinking' }), true);
  assert.equal(StreamLib.isPartialAnswer({ content: '', reasoning: '' }), false);
  assert.equal(StreamLib.isPartialAnswer({ content: '   ', reasoning: '\n' }), false);
  assert.equal(StreamLib.isPartialAnswer(null), false);
  assert.equal(StreamLib.isPartialAnswer(undefined), false);
});

test('afterStreamError: keeps a partial answer and appends an error entry', () => {
  const user = { role: 'user', content: 'hi' };
  const msg = { role: 'assistant', content: 'partial answer', reasoning: '', streaming: true };
  const messages = [user, msg];
  const out = StreamLib.afterStreamError(messages, msg, 'connection reset');
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'error']);
  assert.equal(out[1].content, 'partial answer');
  assert.equal(out[1].streaming, false);
  assert.equal(out[2].content, 'connection reset');
  // inputs are not mutated
  assert.equal(messages.length, 2);
  assert.equal(msg.streaming, true);
});

test('afterStreamError: keeps partial reasoning-only answer', () => {
  const msg = { role: 'assistant', content: '', reasoning: 'still thinking', streaming: true };
  const out = StreamLib.afterStreamError([{ role: 'user', content: 'q' }, msg], msg, 'boom');
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'error']);
  assert.equal(out[1].reasoning, 'still thinking');
});

test('afterStreamError: replaces an empty answer with the error entry', () => {
  const msg = { role: 'assistant', content: '', reasoning: '', streaming: true };
  const out = StreamLib.afterStreamError([{ role: 'user', content: 'q' }, msg], msg, 'boom');
  assert.deepEqual(out.map((m) => m.role), ['user', 'error']);
  assert.equal(out[1].content, 'boom');
});

test('afterStreamError: falls back to a default message', () => {
  const msg = { role: 'assistant', content: '', reasoning: '' };
  const out = StreamLib.afterStreamError([msg], msg, '');
  assert.equal(out.at(-1).content, 'request failed');
});

test('restoreDraft: restores saved text and images when input is empty', () => {
  const out = StreamLib.restoreDraft(
    { text: '', images: [] },
    { text: 'describe this', images: ['a.png', 'b.png'] },
  );
  assert.equal(out.text, 'describe this');
  assert.deepEqual(out.images, ['a.png', 'b.png']);
  // saved arrays are copied, not shared
  const saved = { text: 'x', images: ['a.png'] };
  const r = StreamLib.restoreDraft({ text: '', images: [] }, saved);
  r.images.push('c.png');
  assert.deepEqual(saved.images, ['a.png']);
});

test('restoreDraft: does not overwrite text the user typed meanwhile', () => {
  const out = StreamLib.restoreDraft(
    { text: 'new text', images: [] },
    { text: 'old text', images: ['a.png'] },
  );
  assert.equal(out.text, 'new text');
  assert.deepEqual(out.images, ['a.png']);
});

test('restoreDraft: keeps images the user attached meanwhile', () => {
  const out = StreamLib.restoreDraft(
    { text: '   ', images: ['new.png'] },
    { text: 'old text', images: ['old.png'] },
  );
  assert.equal(out.text, 'old text');
  assert.deepEqual(out.images, ['new.png']);
});

test('restoreDraft: tolerates missing fields', () => {
  assert.deepEqual(StreamLib.restoreDraft(null, null), { text: '', images: [] });
  assert.deepEqual(StreamLib.restoreDraft({ text: 't' }, { text: 'x' }), { text: 't', images: [] });
});

// ---- RateLib: Retry-After parsing, backoff, TTL cache ----

test('parseRetryAfter: parses seconds into milliseconds', () => {
  assert.equal(RateLib.parseRetryAfter('5'), 5000);
  assert.equal(RateLib.parseRetryAfter(' 12 '), 12000);
  assert.equal(RateLib.parseRetryAfter('0'), 0);
  assert.equal(RateLib.parseRetryAfter('1.5'), 1500);
});

test('parseRetryAfter: parses HTTP-date relative to now and clamps past dates to 0', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  assert.equal(RateLib.parseRetryAfter('Wed, 30 Dec 2026 12:00:10 GMT', now), 10000);
  assert.equal(RateLib.parseRetryAfter('Wed, 30 Dec 2026 11:00:00 GMT', now), 0);
});

test('parseRetryAfter: returns null for missing or invalid values', () => {
  assert.equal(RateLib.parseRetryAfter(null), null);
  assert.equal(RateLib.parseRetryAfter(''), null);
  assert.equal(RateLib.parseRetryAfter('soon'), null);
  assert.equal(RateLib.parseRetryAfter('-3'), null);
});

test('parseRetryAfterMessage: extracts seconds from backend error text', () => {
  assert.equal(RateLib.parseRetryAfterMessage('Rate limited — retry after 7s'), 7000);
  assert.equal(RateLib.parseRetryAfterMessage('retry after 2.5 s'), 2500);
  assert.equal(RateLib.parseRetryAfterMessage('HTTP 500'), null);
  assert.equal(RateLib.parseRetryAfterMessage(null), null);
});

test('backoffDelay: grows exponentially and applies bounded jitter', () => {
  assert.equal(RateLib.backoffDelay(0, { rand: () => 0 }), 1000);
  assert.equal(RateLib.backoffDelay(1, { rand: () => 0 }), 2000);
  assert.equal(RateLib.backoffDelay(2, { rand: () => 0 }), 4000);
  assert.equal(RateLib.backoffDelay(0, { rand: () => 1 }), 1250);
  assert.equal(RateLib.backoffDelay(10, { rand: () => 0, maxMs: 30000 }), 30000);
  assert.equal(RateLib.backoffDelay(10, { rand: () => 1, maxMs: 30000 }), 30000);
});

test('backoffDelay: tolerates missing/negative attempts and invalid rand', () => {
  assert.equal(RateLib.backoffDelay(-2, { rand: () => 0 }), 1000);
  assert.equal(RateLib.backoffDelay(undefined, { rand: () => NaN }), 1000);
});

test('retryDelayMs: honors Retry-After over backoff and caps at maxMs', () => {
  assert.equal(RateLib.retryDelayMs(0, 5000, { rand: () => 0 }), 5000);
  assert.equal(RateLib.retryDelayMs(3, 0), 0);
  assert.equal(RateLib.retryDelayMs(0, 999999, { maxMs: 120000 }), 120000);
});

test('retryDelayMs: falls back to exponential backoff without Retry-After', () => {
  assert.equal(RateLib.retryDelayMs(0, null, { rand: () => 0 }), 1000);
  assert.equal(RateLib.retryDelayMs(1, null, { rand: () => 0 }), 2000);
  assert.equal(RateLib.retryDelayMs(2, undefined, { rand: () => 1 }), 5000);
});

test('isFresh: true only inside the TTL window', () => {
  assert.equal(RateLib.isFresh(1000, 1000, 30000), true);
  assert.equal(RateLib.isFresh(1000, 30999, 30000), true);
  assert.equal(RateLib.isFresh(1000, 31000, 30000), false);
  assert.equal(RateLib.isFresh(0, 1000, 30000), false);
  assert.equal(RateLib.isFresh(5000, 4000, 30000), false);
  assert.equal(RateLib.isFresh(1000, 2000), true);
});

test('isCoolingDown: true only before the retry deadline', () => {
  assert.equal(RateLib.isCoolingDown(5000, 4999), true);
  assert.equal(RateLib.isCoolingDown(5000, 5000), false);
  assert.equal(RateLib.isCoolingDown(5000, 6000), false);
  assert.equal(RateLib.isCoolingDown(0, 1000), false);
});

test('classifyError: 429 status becomes rate_limit with Retry-After hint', () => {
  const e = MetaLib.classifyError({ message: 'HTTP 429', status: 429, retryAfterMs: 4000 }, true);
  assert.equal(e.kind, 'rate_limit');
  assert.equal(e.status, 429);
  assert.equal(e.retryAfterMs, 4000);
  assert.equal(e.retryable, true);
});

test('classifyError: rate limit text from Tauri errors is recognized', () => {
  const e = MetaLib.classifyError(new Error('Rate limited — retry after 6s'), true);
  assert.equal(e.kind, 'rate_limit');
  assert.equal(e.status, 429);
  assert.equal(e.retryAfterMs, 6000);
});

// ---- ImageLib ----

const imgFile = (name, size, type) => ({ name, size, type: type === undefined ? 'image/png' : type });
const MB = 1024 * 1024;

test('image constants: four images and 15 MB limit', () => {
  assert.equal(ImageLib.MAX_IMAGES, 4);
  assert.equal(ImageLib.MAX_BYTES, 15 * MB);
});

test('image validateFile: accepts a normal image', () => {
  assert.deepEqual(ImageLib.validateFile(imgFile('a.png', 1024)), { ok: true });
});

test('image validateFile: rejects files above the size limit', () => {
  const res = ImageLib.validateFile(imgFile('huge.png', 15 * MB + 1));
  assert.equal(res.ok, false);
  assert.match(res.message, /huge\.png/);
  assert.match(res.message, /15 MB/);
  assert.equal(ImageLib.validateFile(imgFile('edge.png', 15 * MB)).ok, true);
  const custom = ImageLib.validateFile(imgFile('x.png', 2048), { maxBytes: 1024 });
  assert.equal(custom.ok, false);
});

test('image validateFile: rejects non-image types and missing files', () => {
  const res = ImageLib.validateFile(imgFile('notes.txt', 10, 'text/plain'));
  assert.equal(res.ok, false);
  assert.match(res.message, /notes\.txt/);
  assert.equal(ImageLib.validateFile(imgFile('noext', 10, '')).ok, true);
  assert.equal(ImageLib.validateFile(null).ok, false);
});

test('image planSelection: accepts all files when slots are free', () => {
  const files = [imgFile('a.png', 10), imgFile('b.png', 20)];
  const plan = ImageLib.planSelection(files, 0);
  assert.deepEqual(plan.accepted, files);
  assert.deepEqual(plan.rejected, []);
  assert.equal(plan.skipped, 0);
});

test('image planSelection: caps accepted files at the free slots and counts skipped', () => {
  const files = ['a', 'b', 'c', 'd'].map((n) => imgFile(n + '.png', 10));
  const plan = ImageLib.planSelection(files, 2);
  assert.deepEqual(plan.accepted.map((f) => f.name), ['a.png', 'b.png']);
  assert.equal(plan.skipped, 2);
  assert.deepEqual(plan.rejected, []);
});

test('image planSelection: full quota skips every file', () => {
  const files = [imgFile('a.png', 10)];
  const plan = ImageLib.planSelection(files, 4);
  assert.deepEqual(plan.accepted, []);
  assert.equal(plan.skipped, 1);
});

test('image planSelection: oversized and non-image files are rejected per file while others pass', () => {
  const files = [
    imgFile('big.png', 16 * MB),
    imgFile('ok.png', 10),
    imgFile('doc.pdf', 10, 'application/pdf'),
  ];
  const plan = ImageLib.planSelection(files, 0);
  assert.deepEqual(plan.accepted.map((f) => f.name), ['ok.png']);
  assert.deepEqual(plan.rejected.map((r) => r.name), ['big.png', 'doc.pdf']);
  assert.match(plan.rejected[0].message, /big\.png/);
  assert.match(plan.rejected[1].message, /doc\.pdf/);
  assert.equal(plan.skipped, 0);
});

test('image planSelection: reserved slots count against the quota and tolerate bad input', () => {
  const files = ['a', 'b', 'c'].map((n) => imgFile(n + '.png', 10));
  const plan = ImageLib.planSelection(files, 3, { maxImages: 4 });
  assert.deepEqual(plan.accepted.map((f) => f.name), ['a.png']);
  assert.equal(plan.skipped, 2);
  const empty = ImageLib.planSelection(null, 0);
  assert.deepEqual(empty, { accepted: [], rejected: [], skipped: 0 });
});

// ---- FormatLib ----

// ---- EndpointLib ----

test('EndpointLib.modelKey: strips a :variant suffix', () => {
  assert.equal(EndpointLib.modelKey('author/slug:free'), 'author/slug');
  assert.equal(EndpointLib.modelKey('author/slug'), 'author/slug');
  assert.equal(EndpointLib.modelKey('  author/slug:online '), 'author/slug');
  assert.equal(EndpointLib.modelKey(null), '');
});

test('EndpointLib formatters: uptime, latency and throughput', () => {
  assert.equal(EndpointLib.fmtUptime(0.987), '98.7%');
  assert.equal(EndpointLib.fmtUptime(1), '100%');
  assert.equal(EndpointLib.fmtUptime(99.1), '99.1%');
  assert.equal(EndpointLib.fmtUptime(0), '0%');
  assert.equal(EndpointLib.fmtUptime(null), '—');
  assert.equal(EndpointLib.fmtUptime('abc'), '—');
  assert.equal(EndpointLib.fmtUptime(-1), '—');

  assert.equal(EndpointLib.fmtLatency(1.2), '1.2s');
  assert.equal(EndpointLib.fmtLatency(1), '1s');
  assert.equal(EndpointLib.fmtLatency(0.45), '450ms');
  assert.equal(EndpointLib.fmtLatency(0.0004), '1ms');
  assert.equal(EndpointLib.fmtLatency(null), '—');
  assert.equal(EndpointLib.fmtLatency('x'), '—');

  assert.equal(EndpointLib.fmtThroughput(45), '45 tok/s');
  assert.equal(EndpointLib.fmtThroughput(12.6), '13 tok/s');
  assert.equal(EndpointLib.fmtThroughput(7.5), '7.5 tok/s');
  assert.equal(EndpointLib.fmtThroughput(null), '—');
});

test('EndpointLib.summarize: formats endpoints, sorts by uptime then latency', () => {
  const data = {
    id: 'm/one',
    name: 'Model One',
    endpoints: [
      {
        name: 'Slow Provider',
        uptime_last_5m: 90.5, uptime_last_30m: 95.0, uptime_last_1d: 97.0,
        latency_last_30m: { p50: 2.5 }, throughput_last_30m: { p50: 20 },
        quantization: 'int4', context_length: 32000, max_completion_tokens: 4096,
        pricing: { prompt: 0.000001, completion: 0.000002, request: 0 },
        supported_parameters: ['temperature'],
      },
      {
        name: 'Best Provider',
        uptime_last_5m: 0.995, uptime_last_30m: 0.99, uptime_last_1d: 0.999,
        latency_last_30m: { p50: 0.45 }, throughput_last_30m: { p50: 80 },
        quantization: 'fp8', context_length: 128000, max_completion_tokens: 8192,
        pricing: { prompt: 0.000002, completion: 0.000004, request: 0 },
        supported_parameters: ['temperature', 'tools'],
      },
    ],
  };
  const sum = EndpointLib.summarize(data);
  assert.equal(sum.id, 'm/one');
  assert.equal(sum.name, 'Model One');
  assert.equal(sum.count, 2);
  assert.deepEqual(sum.endpoints.map((e) => e.name), ['Best Provider', 'Slow Provider']);
  const best = sum.endpoints[0];
  assert.equal(best.uptime30mLabel, '99%');
  assert.equal(best.uptime5mLabel, '99.5%');
  assert.equal(best.uptime1dLabel, '99.9%');
  assert.equal(best.latencyLabel, '450ms');
  assert.equal(best.throughputLabel, '80 tok/s');
  assert.equal(best.quantizationLabel, 'fp8');
  assert.equal(best.contextLabel, '128k');
  assert.equal(best.maxTokensLabel, '8.2k');
  assert.equal(best.priceLabel, '$2.00 in / $4.00 out per 1M');
  assert.deepEqual(best.supportedParameters, ['temperature', 'tools']);
});

test('EndpointLib.summarize: ties break by latency, missing fields use dashes, bad input is safe', () => {
  const sum = EndpointLib.summarize({
    endpoints: [
      { name: 'B', uptime_last_30m: 99, latency_last_30m: { p50: 1.5 } },
      { name: 'A', uptime_last_30m: 99, latency_last_30m: { p50: 0.8 } },
      { name: 'C', uptime_last_30m: 99 },
    ],
  });
  assert.deepEqual(sum.endpoints.map((e) => e.name), ['A', 'B', 'C']);
  const c = sum.endpoints[2];
  assert.equal(c.latencyLabel, '—');
  assert.equal(c.throughputLabel, '—');
  assert.equal(c.quantizationLabel, '—');
  assert.equal(c.contextLabel, '—');
  assert.equal(c.maxTokensLabel, '—');
  assert.equal(c.uptime5mLabel, '—');
  assert.deepEqual(c.supportedParameters, []);

  const empty = EndpointLib.summarize(null);
  assert.deepEqual(empty, { id: '', name: '', count: 0, endpoints: [] });
  assert.deepEqual(EndpointLib.summarize({ data: 'bad' }).endpoints, []);
});

test('FormatLib.money: formats finite values and returns dash for non-finite/missing', () => {
  assert.equal(FormatLib.money(0, 2), '$0.00');
  assert.equal(FormatLib.money(0.00123, 4), '$0.0012');
  assert.equal(FormatLib.money('1.5', 2), '$1.50');
  assert.equal(FormatLib.money(NaN), '—');
  assert.equal(FormatLib.money(Infinity), '—');
  assert.equal(FormatLib.money(-Infinity), '—');
  assert.equal(FormatLib.money('abc'), '—');
  assert.equal(FormatLib.money(undefined), '—');
  assert.equal(FormatLib.money(null), '—');
});

test('FormatLib.compactNum: formats k/M and returns dash for non-finite/missing', () => {
  assert.equal(FormatLib.compactNum(999), '999');
  assert.equal(FormatLib.compactNum(1500), '1.5k');
  assert.equal(FormatLib.compactNum(1000000), '1M');
  assert.equal(FormatLib.compactNum(2500000), '2.5M');
  assert.equal(FormatLib.compactNum(NaN), '—');
  assert.equal(FormatLib.compactNum('abc'), '—');
  assert.equal(FormatLib.compactNum(undefined), '—');
  assert.equal(FormatLib.compactNum(Infinity), '—');
});

test('FormatLib.ctxLabel: supports M and guards invalid values', () => {
  assert.equal(FormatLib.ctxLabel(8192), '8k');
  assert.equal(FormatLib.ctxLabel(128000), '128k');
  assert.equal(FormatLib.ctxLabel(1048576), '1M');
  assert.equal(FormatLib.ctxLabel(2000000), '2M');
  assert.equal(FormatLib.ctxLabel(1500000), '1.5M');
  assert.equal(FormatLib.ctxLabel(0), '');
  assert.equal(FormatLib.ctxLabel(NaN), '');
  assert.equal(FormatLib.ctxLabel(null), '');
});

test('FormatLib.logTime: shows year for other years and never NaN.NaN', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const sameYear = new Date(2026, 11, 28, 9, 5, 0).getTime();
  const otherYear = new Date(2025, 0, 3, 14, 7, 0).getTime();
  assert.equal(FormatLib.logTime(sameYear, now), '28.12 09:05');
  assert.equal(FormatLib.logTime(otherYear, now), '03.01.2025 14:07');
  for (const bad of [NaN, 'not-a-date', {}, null, undefined]) {
    const out = FormatLib.logTime(bad, now);
    assert.ok(!/NaN/.test(out), `unexpected NaN for ${String(bad)}: ${out}`);
  }
});


// ---- BudgetLib ----

const BUDGET_ROWS = [
  { date: '2026-11-30', usage: 9 },
  { date: '2026-12-01', usage: 1 },
  { date: '2026-12-02', usage: 2 },
  { date: '2026-12-10', usage: 3 },
  { date: '2026-12-11', usage: 4 },
  { date: '2026-12-12', usage: 5 },
  { date: '2026-12-20', usage: 6 },
  { date: '2026-12-21', usage: 7 },
];

test('BudgetLib.monthSpend: sums only the requested UTC month', () => {
  assert.equal(BudgetLib.monthSpend(BUDGET_ROWS, '2026-12'), 28);
  assert.equal(BudgetLib.monthSpend(BUDGET_ROWS, '2026-11'), 9);
  assert.equal(BudgetLib.monthSpend(BUDGET_ROWS, '2026-10'), 0);
});

test('BudgetLib.monthSpend: ignores invalid rows and handles non-arrays', () => {
  assert.equal(BudgetLib.monthSpend(null, '2026-12'), 0);
  assert.equal(BudgetLib.monthSpend([{ date: '2026-12-01', usage: 'x' }, { date: 'bad', usage: 5 }, null], '2026-12'), 0);
  assert.equal(BudgetLib.monthSpend(BUDGET_ROWS, 'bad'), 0);
});

test('BudgetLib.projectMonth: extrapolates month-end spend from daily pace', () => {
  assert.equal(BudgetLib.projectMonth(10, 10, 30), 30);
  assert.equal(BudgetLib.projectMonth(0, 10, 31), 0);
  assert.equal(BudgetLib.projectMonth(5, 0, 31), 0);
  assert.equal(BudgetLib.projectMonth(5, 10, 0), 0);
  assert.equal(BudgetLib.projectMonth(NaN, 10, 31), 0);
  assert.equal(BudgetLib.projectMonth(10, 31, 31), 10);
});

test('BudgetLib.trend: compares last 7 UTC days with the prior 7 days', () => {
  const rows = [
    { date: '2026-12-13', usage: 1 }, // today window
    { date: '2026-12-10', usage: 1 },
    { date: '2026-12-07', usage: 1 }, // first day of today window (today-6)
    { date: '2026-12-06', usage: 2 }, // prior window
    { date: '2026-11-30', usage: 2 }, // prior window
    { date: '2026-11-29', usage: 99 }, // too old, ignored
  ];
  const t = BudgetLib.trend(rows, '2026-12-13');
  assert.equal(t.current, 3);
  assert.equal(t.previous, 4);
  assert.equal(t.delta, -1);
  assert.ok(Math.abs(t.pct - (-25)) < 1e-9);
});

test('BudgetLib.trend: pct is null when prior week had no spend', () => {
  const t = BudgetLib.trend([{ date: '2026-12-13', usage: 2 }], '2026-12-13');
  assert.equal(t.current, 2);
  assert.equal(t.previous, 0);
  assert.equal(t.delta, 2);
  assert.equal(t.pct, null);
});

test('BudgetLib.trend: invalid inputs yield zeroed trend', () => {
  const t = BudgetLib.trend(null, '2026-12-13');
  assert.deepEqual(t, { current: 0, previous: 0, delta: 0, pct: null });
  assert.equal(BudgetLib.trend(BUDGET_ROWS, 'bad').current, 0);
});

test('BudgetLib.budgetStatus: classifies ok/warn/high/over at 50/80/100 percent', () => {
  assert.equal(BudgetLib.budgetStatus(1, 10).level, 'ok');
  assert.equal(BudgetLib.budgetStatus(5, 10).level, 'warn');
  assert.equal(BudgetLib.budgetStatus(8, 10).level, 'high');
  assert.equal(BudgetLib.budgetStatus(10, 10).level, 'over');
  assert.equal(BudgetLib.budgetStatus(12, 10).level, 'over');
  assert.equal(BudgetLib.budgetStatus(3, 10).pct, 30);
});

test('BudgetLib.budgetStatus: missing/invalid limit returns none state', () => {
  for (const lim of [0, -5, null, undefined, NaN, 'x']) {
    const s = BudgetLib.budgetStatus(4, lim);
    assert.equal(s.level, 'none');
    assert.equal(s.pct, 0);
    assert.equal(s.limit, 0);
  }
});

test('BudgetLib.crossed: returns the highest newly crossed threshold', () => {
  assert.equal(BudgetLib.crossed(0, 0), null);
  assert.equal(BudgetLib.crossed(0, 49), null);
  assert.equal(BudgetLib.crossed(0, 50), 50);
  assert.equal(BudgetLib.crossed(49, 55), 50);
  assert.equal(BudgetLib.crossed(50, 79), null);
  assert.equal(BudgetLib.crossed(50, 85), 80);
  assert.equal(BudgetLib.crossed(0, 120), 100);
  assert.equal(BudgetLib.crossed(80, 60), null);
});

test('BudgetLib.chatSpend: sums assistant message costs safely', () => {
  const msgs = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', usage: { cost: 0.02 } },
    { role: 'assistant', usage: { cost: 0.03 } },
    { role: 'assistant', usage: {} },
    { role: 'assistant', usage: { cost: 'nope' } },
  ];
  assert.ok(Math.abs(BudgetLib.chatSpend(msgs) - 0.05) < 1e-9);
  assert.equal(BudgetLib.chatSpend(null), 0);
});

// ---- FreeQuotaLib ----

test('FreeQuotaLib: counts requests in the last minute and last day', () => {
  const now = 1000000000;
  const events = [now - 61000, now - 59000, now - 1000, now - 86400001];
  const c = FreeQuotaLib.counts(events, now);
  assert.equal(c.minute, 2); // now-59000 and now-1000
  assert.equal(c.day, 3); // excludes now-86400001
});

test('FreeQuotaLib.record: prunes older than 24h and appends now', () => {
  const now = 1000000000;
  const out = FreeQuotaLib.record([now - 90000000, now - 1000], now);
  assert.deepEqual(out, [now - 1000, now]);
  assert.deepEqual(FreeQuotaLib.record(null, now), [now]);
});

test('FreeQuotaLib.status: warns at 20/min and 50/day defaults', () => {
  const now = 5000000000;
  const minuteEvents = Array.from({ length: 20 }, (_, i) => now - i * 1000);
  let s = FreeQuotaLib.status(minuteEvents, now);
  assert.equal(s.minute, 20);
  assert.equal(s.perMinute, 20);
  assert.equal(s.perDay, 50);
  assert.equal(s.minuteWarning, true);
  assert.equal(s.dayWarning, false);
  assert.equal(s.warning, true);

  const dayEvents = Array.from({ length: 50 }, (_, i) => now - i * 60000);
  s = FreeQuotaLib.status(dayEvents, now + 1); // most are >1min ago
  assert.equal(s.day, 50);
  assert.equal(s.dayWarning, true);

  s = FreeQuotaLib.status([now], now);
  assert.equal(s.warning, false);
});

test('FreeQuotaLib.status: supports custom limits', () => {
  const now = 5000000000;
  const s = FreeQuotaLib.status([now, now - 100], now, { perMinute: 2, perDay: 5 });
  assert.equal(s.perMinute, 2);
  assert.equal(s.perDay, 5);
  assert.equal(s.minuteWarning, true);
});

// ---- UsageLib ----

test('UsageLib.cacheHitRate: cached / prompt for flat and nested usage fields', () => {
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 100, cached_tokens: 25 }), 0.25);
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 200, prompt_tokens_details: { cached_tokens: 50 } }), 0.25);
  assert.equal(UsageLib.cacheHitRate(30, 60), 0.5);
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 100, cached_tokens: 0 }), 0);
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 100 }), null);
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 0, cached_tokens: 5 }), null);
  assert.equal(UsageLib.cacheHitRate(null), null);
  assert.equal(UsageLib.cacheHitRate({ prompt_tokens: 10, cached_tokens: 20 }), 1);
});

test('UsageLib.tokensPerSec: completion tokens over elapsed seconds', () => {
  assert.equal(UsageLib.tokensPerSec({ completion_tokens: 100 }, 2000), 50);
  assert.equal(UsageLib.tokensPerSec({ completion_tokens: 60, total_tokens: 100 }, 1500), 40);
  assert.equal(UsageLib.tokensPerSec({ total_tokens: 80 }, 2000), 40);
  assert.equal(UsageLib.tokensPerSec(120, 1000), 120);
  assert.equal(UsageLib.tokensPerSec({ completion_tokens: 0 }, 1000), 0);
  assert.equal(UsageLib.tokensPerSec({ completion_tokens: 10 }, 0), null);
  assert.equal(UsageLib.tokensPerSec({}, 1000), null);
  assert.equal(UsageLib.tokensPerSec(null, 1000), null);
});

test('UsageLib.sessionIdFor: deterministic hashed conv id without raw data', () => {
  assert.equal(UsageLib.sessionIdFor('abc123'), 'orbit-38b29a05');
  assert.equal(UsageLib.sessionIdFor('conv-1'), 'orbit-a8fecafd');
  assert.equal(UsageLib.sessionIdFor('abc123'), UsageLib.sessionIdFor('abc123'));
  assert.notEqual(UsageLib.sessionIdFor('abc123'), UsageLib.sessionIdFor('abc124'));
  assert.ok(!UsageLib.sessionIdFor('secret-conv').includes('secret-conv'));
  assert.equal(UsageLib.sessionIdFor(''), '');
  assert.equal(UsageLib.sessionIdFor(null), '');
  assert.equal(UsageLib.sessionIdFor('  abc123  '), 'orbit-38b29a05');
});

test('UsageLib.reasoningShare and estimateCacheSavings guard missing fields', () => {
  assert.equal(UsageLib.reasoningShare({ completion_tokens: 50, reasoning_tokens: 10 }), 0.2);
  assert.equal(UsageLib.reasoningShare({ completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 5 } }), 0.1);
  assert.equal(UsageLib.reasoningShare({ completion_tokens: 0, reasoning_tokens: 5 }), null);
  assert.equal(UsageLib.reasoningShare({ completion_tokens: 50 }), null);
  const savings = UsageLib.estimateCacheSavings({ prompt_tokens: 1000, completion_tokens: 0, cached_tokens: 500, usage: 0.01 });
  assert.ok(Math.abs(savings - 0.0025) < 1e-9);
  assert.equal(UsageLib.estimateCacheSavings({ prompt_tokens: 1000, cached_tokens: 0, usage: 0.01 }), null);
  assert.equal(UsageLib.estimateCacheSavings({ prompt_tokens: 1000, cached_tokens: 100, usage: 0 }), null);
});

test('UsageLib.numbers: extracts nested cached and reasoning tokens', () => {
  assert.deepEqual(
    UsageLib.numbers({
      prompt_tokens: 100, completion_tokens: 40, total_tokens: 140,
      prompt_tokens_details: { cached_tokens: 30 },
      completion_tokens_details: { reasoning_tokens: 12 },
    }),
    { prompt: 100, completion: 40, cached: 30, reasoning: 12, total: 140 }
  );
  assert.deepEqual(UsageLib.numbers({ cached_tokens: 7, reasoning_tokens: 3 }),
    { prompt: null, completion: null, cached: 7, reasoning: 3, total: null });
  assert.deepEqual(UsageLib.numbers(null),
    { prompt: null, completion: null, cached: null, reasoning: null, total: null });
});

// ---- OptionsLib (chat options: system profiles, snippets, params) ----

test('OptionsLib.renderTemplate: fills known placeholders and keeps unknown ones', () => {
  assert.equal(OptionsLib.renderTemplate('Hi {name}, review {code}', { name: 'Ada' }), 'Hi Ada, review {code}');
  assert.equal(OptionsLib.renderTemplate('Plain {not a placeholder}', { x: 1 }), 'Plain {not a placeholder}');
  assert.equal(OptionsLib.renderTemplate('{a} {a}', { a: 2 }), '2 2');
  assert.equal(OptionsLib.renderTemplate(null, { a: 1 }), '');
  assert.equal(OptionsLib.renderTemplate('{a}', { a: null }), '{a}');
  assert.equal(OptionsLib.renderTemplate('{a}', { a: 0 }), '0');
});

test('OptionsLib.placeholders / firstPlaceholder: names and bounds', () => {
  assert.deepEqual(OptionsLib.placeholders('{lang} {task} {lang}'), ['lang', 'task']);
  assert.deepEqual(OptionsLib.placeholders('none'), []);
  assert.equal(OptionsLib.firstPlaceholder('sum: a'), null);
  assert.deepEqual(OptionsLib.firstPlaceholder('Please {translate} this to {lang}'), {
    name: 'translate', start: 7, end: 18,
  });
});

test('OptionsLib.buildSystemMessage: trims and drops blank profiles', () => {
  assert.deepEqual(OptionsLib.buildSystemMessage('  You are terse.  '), { role: 'system', content: 'You are terse.' });
  assert.equal(OptionsLib.buildSystemMessage('   '), null);
  assert.equal(OptionsLib.buildSystemMessage(null), null);
  assert.equal(OptionsLib.buildSystemMessage(undefined), null);
});

test('OptionsLib.filterParams: keeps only valid supported parameters', () => {
  assert.deepEqual(OptionsLib.filterParams(null), {});
  assert.deepEqual(OptionsLib.filterParams({
    temperature: '0.7', top_p: '0.9', max_completion_tokens: '512', seed: '42', reasoning_effort: 'HIGH',
  }), { temperature: 0.7, top_p: 0.9, max_completion_tokens: 512, seed: 42, reasoning_effort: 'high' });
  assert.deepEqual(OptionsLib.filterParams({
    temperature: '', top_p: null, max_completion_tokens: '', seed: '', reasoning_effort: '',
  }), {});
  // out of range / wrong shape values are dropped
  assert.deepEqual(OptionsLib.filterParams({
    temperature: 2.5, top_p: 1.5, max_completion_tokens: 0, seed: 1.5, reasoning_effort: 'extreme',
  }), {});
  assert.deepEqual(OptionsLib.filterParams({ temperature: -0.1, top_p: -1, max_completion_tokens: 12.5 }), {});
  assert.deepEqual(OptionsLib.filterParams({ temperature: true, seed: 'abc' }), {});
  assert.deepEqual(OptionsLib.filterParams({ temperature: 0, top_p: 0, max_completion_tokens: 1, seed: 0 }), {
    temperature: 0, top_p: 0, max_completion_tokens: 1, seed: 0,
  });
  assert.deepEqual(OptionsLib.filterParams({ temperature: 1.5, unknown: 9 }), { temperature: 1.5 });
});

test('OptionsLib.tauriArgs: camelCase keys only for present params', () => {
  assert.deepEqual(OptionsLib.tauriArgs({}), {});
  assert.deepEqual(OptionsLib.tauriArgs({
    temperature: 0.5, top_p: 0.8, max_completion_tokens: 100, seed: 7, reasoning_effort: 'low',
  }), { temperature: 0.5, topP: 0.8, maxCompletionTokens: 100, seed: 7, reasoningEffort: 'low' });
});

test('OptionsLib.filterSnippets: matches title or text, newest order kept', () => {
  const list = [
    { id: '1', title: 'Translate', text: 'Translate {text} to {lang}' },
    { id: '2', title: 'Review', text: 'Review this code for bugs' },
  ];
  assert.deepEqual(OptionsLib.filterSnippets(list, '').map((s) => s.id), ['1', '2']);
  assert.deepEqual(OptionsLib.filterSnippets(list, 'BUG').map((s) => s.id), ['2']);
  assert.deepEqual(OptionsLib.filterSnippets(list, 'lang').map((s) => s.id), ['1']);
  assert.deepEqual(OptionsLib.filterSnippets(list, 'zzz'), []);
  assert.deepEqual(OptionsLib.filterSnippets(null, 'x'), []);
});

test('OptionsLib.insertSnippet: inserts at cursor and selects first placeholder', () => {
  const r = OptionsLib.insertSnippet('Hello world', 5, 'Hi {name}!');
  assert.equal(r.text, 'HelloHi {name}! world');
  assert.equal(r.text.slice(r.start, r.end), 'name');
  const plain = OptionsLib.insertSnippet('ab', 1, 'XY');
  assert.equal(plain.text, 'aXYb');
  assert.equal(plain.start, 3);
  assert.equal(plain.end, 3);
  const atEnd = OptionsLib.insertSnippet('abc', 999, '{x}');
  assert.equal(atEnd.text, 'abc{x}');
  assert.equal(atEnd.text.slice(atEnd.start, atEnd.end), 'x');
  const empty = OptionsLib.insertSnippet('', 0, 'x');
  assert.equal(empty.text, 'x');
  assert.deepEqual([empty.start, empty.end], [1, 1]);
});

// ---- F6 web search helpers ----

test('toolRequestBody: adds web search tools only when enabled and does not mutate base', () => {
  const base = { model: 'm/one', messages: [{ role: 'user', content: 'hi' }], stream: true };
  const on = ChatLib.toolRequestBody(base, true);
  assert.deepEqual(on.tools, [{ type: 'openrouter:web_search' }]);
  assert.equal(on.model, 'm/one');
  assert.equal(base.tools, undefined);
  const off = ChatLib.toolRequestBody({ ...base, tools: [{ type: 'other' }] }, false);
  assert.equal(off.tools, undefined);
  assert.equal(off.model, 'm/one');
});

test('modelSupportsTools: only gates when supported_parameters metadata exists', () => {
  assert.equal(ChatLib.modelSupportsTools({ id: 'a' }), true);
  assert.equal(ChatLib.modelSupportsTools({ id: 'a', supported_parameters: null }), true);
  assert.equal(ChatLib.modelSupportsTools({ id: 'a', supported_parameters: ['tools', 'temperature'] }), true);
  assert.equal(ChatLib.modelSupportsTools({ id: 'a', supported_parameters: ['temperature'] }), false);
  assert.equal(ChatLib.modelSupportsTools(null), true);
});

test('toolCost: reads extra server tool cost from usage fields', () => {
  assert.equal(ChatLib.toolCost({ cost_details: { web_search: 0.004 } }), 0.004);
  assert.equal(ChatLib.toolCost({ cost_details: { web_search_cost: '0.01' } }), 0.01);
  assert.equal(ChatLib.toolCost({ web_search_cost: 0.02 }), 0.02);
  assert.equal(ChatLib.toolCost({ total_tokens: 5 }), null);
  assert.equal(ChatLib.toolCost(null), null);
});

test('extractSources: normalizes url_citation annotations and citations, https only, deduped', () => {
  const annotations = [
    { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example A' } },
    { url: 'https://example.com/b', title: 'B' },
    { url: 'http://insecure.example', title: 'No' },
    { url: 'javascript:alert(1)', title: 'No' },
    { url: 'https://user:pass@example.com/secret' },
    { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Duplicate' } },
  ];
  assert.deepEqual(ChatLib.extractSources(annotations), [
    { url: 'https://example.com/a', title: 'Example A' },
    { url: 'https://example.com/b', title: 'B' },
  ]);
  assert.deepEqual(
    ChatLib.extractSources({ citations: ['https://c.test/x', { url: 'https://d.test', title: 'D' }] }),
    [
      { url: 'https://c.test/x', title: '' },
      { url: 'https://d.test', title: 'D' },
    ]
  );
  assert.deepEqual(ChatLib.extractSources(null), []);
});

test('parseLine: delta annotations are surfaced', () => {
  const line = 'data: {"id":"gen-1","choices":[{"delta":{"content":"Hi","annotations":[{"type":"url_citation","url_citation":{"url":"https://example.com","title":"Example"}}]}}]}';
  const ev = SseLib.parseLine(line);
  assert.equal(ev.type, 'delta');
  assert.deepEqual(ev.annotations, [
    { type: 'url_citation', url_citation: { url: 'https://example.com', title: 'Example' } },
  ]);
});

// ---- RoutingLib ----

test('RoutingLib.buildProvider: empty or blank options return null', () => {
  assert.equal(RoutingLib.buildProvider(null), null);
  assert.equal(RoutingLib.buildProvider(undefined), null);
  assert.equal(RoutingLib.buildProvider({}), null);
  assert.equal(RoutingLib.buildProvider({ sort: '', only: ' , ', ignore: '  ', max_price: '' }), null);
});

test('RoutingLib.buildProvider: sort accepts price, latency, throughput only', () => {
  assert.deepEqual(RoutingLib.buildProvider({ sort: 'price' }), { sort: 'price' });
  assert.deepEqual(RoutingLib.buildProvider({ sort: ' Latency ' }), { sort: 'latency' });
  assert.deepEqual(RoutingLib.buildProvider({ sort: 'throughput' }), { sort: 'throughput' });
  assert.equal(RoutingLib.buildProvider({ sort: 'random' }), null);
});

test('RoutingLib.buildProvider: only and ignore parse comma lists, trim, lowercase, dedupe', () => {
  assert.deepEqual(
    RoutingLib.buildProvider({ only: 'OpenAI, anthropic , openai,   google ' }),
    { only: ['openai', 'anthropic', 'google'] }
  );
  assert.deepEqual(
    RoutingLib.buildProvider({ ignore: 'deepinfra, !together, deepinfra' }),
    { ignore: ['deepinfra', 'together'] }
  );
  const v = RoutingLib.validate({ only: 'good-one, bad slug!, good_one' });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.indexOf('only') >= 0));
  assert.deepEqual(v.provider, { only: ['good-one', 'good_one'] });
});

test('RoutingLib.buildProvider: toggles become exact provider fields', () => {
  assert.deepEqual(RoutingLib.buildProvider({ allow_fallbacks: false }), { allow_fallbacks: false });
  assert.deepEqual(RoutingLib.buildProvider({ allow_fallbacks: true }), { allow_fallbacks: true });
  assert.deepEqual(RoutingLib.buildProvider({ data_collection: 'deny' }), { data_collection: 'deny' });
  assert.deepEqual(RoutingLib.buildProvider({ data_collection: 'allow' }), { data_collection: 'allow' });
  assert.deepEqual(RoutingLib.buildProvider({ zdr: true }), { zdr: true });
  assert.deepEqual(RoutingLib.buildProvider({ zdr: false }), { zdr: false });
  assert.equal(RoutingLib.buildProvider({ data_collection: 'maybe' }), null);
  assert.equal(RoutingLib.buildProvider({ allow_fallbacks: 'no' }), null);
});

test('RoutingLib.buildProvider: max_price scalar applies to prompt and completion', () => {
  assert.deepEqual(RoutingLib.buildProvider({ max_price: '2.5' }), {
    max_price: { prompt: 2.5, completion: 2.5 },
  });
  assert.deepEqual(RoutingLib.buildProvider({ max_price: 0 }), {
    max_price: { prompt: 0, completion: 0 },
  });
  assert.deepEqual(
    RoutingLib.buildProvider({ max_price: { prompt: '1', completion: 4, request: 0.1, image: 2, junk: 9 } }),
    { max_price: { prompt: 1, completion: 4, request: 0.1, image: 2 } }
  );
  assert.equal(RoutingLib.buildProvider({ max_price: 'abc' }), null);
  assert.equal(RoutingLib.buildProvider({ max_price: -1 }), null);
  assert.equal(RoutingLib.buildProvider({ max_price: { prompt: -1 } }), null);
});

test('RoutingLib.buildProvider: full combination keeps only valid fields', () => {
  assert.deepEqual(
    RoutingLib.buildProvider({
      sort: 'price',
      only: 'openai, anthropic',
      ignore: 'together',
      allow_fallbacks: false,
      data_collection: 'deny',
      zdr: true,
      max_price: '3',
      unknown: 'drop me',
    }),
    {
      sort: 'price',
      only: ['openai', 'anthropic'],
      ignore: ['together'],
      allow_fallbacks: false,
      data_collection: 'deny',
      zdr: true,
      max_price: { prompt: 3, completion: 3 },
    }
  );
});

test('RoutingLib.summary: empty when inactive, readable when active', () => {
  assert.equal(RoutingLib.summary(null), '');
  assert.equal(RoutingLib.summary({}), '');
  assert.equal(RoutingLib.summary({ sort: 'price' }), 'Sort: price');
  assert.equal(
    RoutingLib.summary({
      sort: 'latency',
      only: 'OpenAI, Anthropic',
      ignore: 'Together',
      allow_fallbacks: false,
      data_collection: 'deny',
      zdr: true,
      max_price: '2.5',
    }),
    'Sort: latency · Only: openai, anthropic · Ignore: together · No fallbacks · Data collection: deny · ZDR · Max $2.5/M'
  );
  assert.equal(RoutingLib.summary({ max_price: { prompt: 1, completion: 5 } }), 'Max $1 / $5 per M');
  assert.equal(RoutingLib.summary({ sort: 'bogus' }), '');
});

// ---- H3 AudioLib (STT/TTS) ----

test('AudioLib.parseAudioDataUrl: accepts audio data URLs and maps MIME to format', () => {
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/webm;codecs=opus;base64,QUJD'), { data: 'QUJD', format: 'webm' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/webm;base64,QUJD'), { data: 'QUJD', format: 'webm' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/mp4;base64,QUJD'), { data: 'QUJD', format: 'm4a' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/mpeg;base64,QUJD'), { data: 'QUJD', format: 'mp3' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/ogg;base64,QUJD'), { data: 'QUJD', format: 'ogg' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/wav;base64,QUJD'), { data: 'QUJD', format: 'wav' });
  assert.deepEqual(AudioLib.parseAudioDataUrl('data:audio/x-wav;base64,QUJD'), { data: 'QUJD', format: 'wav' });
});

test('AudioLib.parseAudioDataUrl: rejects non-audio, non-base64 and malformed payloads', () => {
  for (const bad of [
    '', null, undefined, 42,
    'https://example.com/a.webm',
    'data:image/png;base64,QUJD',
    'data:audio/webm,QUJD',
    'data:audio/webm;base64,',
    'data:audio/webm;base64,not base64!',
    'data:text/plain;base64,QUJD',
    'QUJD',
  ]) {
    assert.equal(AudioLib.parseAudioDataUrl(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test('AudioLib.buildSttBody: builds OpenRouter transcription JSON from a data URL', () => {
  const body = AudioLib.buildSttBody('data:audio/webm;base64,QUJD');
  assert.deepEqual(body, {
    model: 'openai/whisper-1',
    input_audio: { data: 'QUJD', format: 'webm' },
  });
  const custom = AudioLib.buildSttBody('data:audio/mpeg;base64,QUJD', { model: 'openai/whisper-large-v3-turbo' });
  assert.equal(custom.model, 'openai/whisper-large-v3-turbo');
  assert.equal(custom.input_audio.format, 'mp3');
  assert.equal(AudioLib.buildSttBody('not audio'), null);
  assert.deepEqual(AudioLib.buildSttBody({ data: 'QUJD', format: 'wav' }), {
    model: 'openai/whisper-1',
    input_audio: { data: 'QUJD', format: 'wav' },
  });
});

test('AudioLib.buildTtsBody: builds speech JSON with defaults and trims input', () => {
  assert.deepEqual(AudioLib.buildTtsBody('  Hello world  '), {
    model: 'openai/gpt-4o-mini-tts',
    voice: 'alloy',
    input: 'Hello world',
    response_format: 'mp3',
  });
  const custom = AudioLib.buildTtsBody('Hi', { model: 'mistralai/voxtral-mini-tts-2603', voice: 'en_paul_neutral', format: 'mp3' });
  assert.equal(custom.model, 'mistralai/voxtral-mini-tts-2603');
  assert.equal(custom.voice, 'en_paul_neutral');
  assert.equal(custom.response_format, 'mp3');
  assert.equal(AudioLib.buildTtsBody(''), null);
  assert.equal(AudioLib.buildTtsBody('   '), null);
  assert.equal(AudioLib.buildTtsBody(null), null);
});

test('AudioLib.audioDataUrl: builds a data URL for playback', () => {
  assert.equal(AudioLib.audioDataUrl('SUQz', 'audio/mpeg'), 'data:audio/mpeg;base64,SUQz');
  assert.equal(AudioLib.audioDataUrl('SUQz'), 'data:audio/mpeg;base64,SUQz');
  assert.equal(AudioLib.audioDataUrl('', 'audio/mpeg'), null);
  assert.equal(AudioLib.audioDataUrl(null), null);
});

// ---- ShareLib ----

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
const JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQ';

test('share: text into empty composer', () => {
  const res = ShareLib.applyShare({ text: '  hello world  ', images: [] }, { text: '', images: [] });
  assert.equal(res.text, 'hello world');
  assert.deepEqual(res.images, []);
  assert.deepEqual(res.accepted, []);
});

test('share: text appends after existing composer text', () => {
  const res = ShareLib.applyShare({ text: 'shared' }, { text: 'draft  ', images: [] });
  assert.equal(res.text, 'draft\nshared');
});

test('share: blank text keeps composer unchanged', () => {
  const res = ShareLib.applyShare({ text: '   ' }, { text: 'draft', images: [] });
  assert.equal(res.text, 'draft');
});

test('share: accepts image data urls', () => {
  const res = ShareLib.applyShare({ text: '', images: [PNG_DATA_URL, JPEG_DATA_URL] }, { text: '', images: [] });
  assert.deepEqual(res.accepted, [PNG_DATA_URL, JPEG_DATA_URL]);
  assert.deepEqual(res.images, [PNG_DATA_URL, JPEG_DATA_URL]);
  assert.equal(res.rejected, 0);
  assert.equal(res.skipped, 0);
});

test('share: rejects non-image and malformed data urls', () => {
  const res = ShareLib.applyShare(
    { images: ['https://example.com/a.png', 'data:text/plain;base64,aGk=', 'data:image/png;base64,', 'data:image/svg+xml;base64,AA==', 42] },
    { images: [] }
  );
  assert.deepEqual(res.images, []);
  assert.equal(res.rejected, 5);
});

test('share: respects remaining image quota', () => {
  const res = ShareLib.applyShare(
    { images: [PNG_DATA_URL, JPEG_DATA_URL, PNG_DATA_URL] },
    { images: [PNG_DATA_URL] }
  );
  assert.equal(res.accepted.length, 3);
  assert.equal(res.images.length, 4);
  assert.equal(res.skipped, 0);
  const full = ShareLib.applyShare({ images: [PNG_DATA_URL] }, { images: [PNG_DATA_URL, PNG_DATA_URL, PNG_DATA_URL, JPEG_DATA_URL] });
  assert.equal(full.skipped, 1);
  assert.equal(full.accepted.length, 0);
  assert.equal(full.images.length, 4);
});

test('share: handles null payload and missing fields', () => {
  const res = ShareLib.applyShare(null, { text: 'keep', images: [PNG_DATA_URL] });
  assert.equal(res.text, 'keep');
  assert.deepEqual(res.images, [PNG_DATA_URL]);
  assert.equal(res.rejected, 0);
});

test('share: rejects oversized image data url', () => {
  const huge = 'data:image/png;base64,' + 'A'.repeat(Math.ceil(ImageLib.MAX_BYTES / 3) * 4 + 2048);
  assert.equal(ShareLib.isImageDataUrl(huge), false);
  assert.equal(ShareLib.isImageDataUrl(PNG_DATA_URL), true);
});

// ---- H6 NativeLib: shortcuts + tile snapshot ----

test('NativeLib.normalizeShortcutTarget: allowlists known targets only', () => {
  for (const t of ['new_chat', 'activity', 'logs', 'credits']) {
    assert.equal(NativeLib.normalizeShortcutTarget(t), t);
  }
  assert.equal(NativeLib.normalizeShortcutTarget(' activity '), 'activity');
  assert.equal(NativeLib.normalizeShortcutTarget('delete_everything'), null);
  assert.equal(NativeLib.normalizeShortcutTarget(''), null);
  assert.equal(NativeLib.normalizeShortcutTarget(null), null);
  assert.equal(NativeLib.normalizeShortcutTarget(undefined), null);
  assert.equal(NativeLib.normalizeShortcutTarget({}), null);
});

test('NativeLib.tileSnapshot: rounds usage_daily and rejects invalid input', () => {
  assert.deepEqual(NativeLib.tileSnapshot({ usage_daily: 1.239 }), { today: 1.24 });
  assert.deepEqual(NativeLib.tileSnapshot({ usage_daily: '0.5' }), { today: 0.5 });
  assert.deepEqual(NativeLib.tileSnapshot({ usage_daily: 0 }), { today: 0 });
  assert.equal(NativeLib.tileSnapshot({ usage_daily: -1 }), null);
  assert.equal(NativeLib.tileSnapshot({ usage_daily: 'abc' }), null);
  assert.equal(NativeLib.tileSnapshot({ usage_daily: null }), null);
  assert.equal(NativeLib.tileSnapshot({}), null);
  assert.equal(NativeLib.tileSnapshot(null), null);
});

// ---- LockLib ----

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

// ---- CacheLib (offline read cache) ----

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map),
  };
}

test('lock: toggle persists in storage and is off by default', () => {
  const storage = fakeStorage();
  assert.equal(LockLib.enabled(storage), false);
  assert.equal(LockLib.setEnabled(storage, true), true);
  assert.equal(storage.getItem('orm.lock'), '1');
  assert.equal(LockLib.enabled(storage), true);
  assert.equal(LockLib.setEnabled(storage, false), true);
  assert.equal(storage.getItem('orm.lock'), null);
  assert.equal(LockLib.enabled(storage), false);
});

test('lock: only locks on resume after the hidden threshold', () => {
  assert.equal(LockLib.shouldLockOnResume(true, LockLib.RESUME_MS), true);
  assert.equal(LockLib.shouldLockOnResume(true, LockLib.RESUME_MS - 1), false);
  assert.equal(LockLib.shouldLockOnResume(false, 60000), false);
  assert.equal(LockLib.shouldLockOnResume(true, NaN), false);
  assert.equal(LockLib.shouldLockOnResume(true, -1), false);
});

test('lock: biometric plugin detection never throws', () => {
  assert.equal(LockLib.pluginAvailable(undefined), false);
  assert.equal(LockLib.pluginAvailable({}), false);
  assert.equal(LockLib.pluginAvailable({ biometric: {} }), false);
  assert.equal(LockLib.pluginAvailable({ biometric: { authenticate: () => true } }), true);
});

test('lock: corrupt storage fails closed to enabled=false without throwing', () => {
  const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(LockLib.enabled(bad), false);
  assert.equal(LockLib.setEnabled(bad, true), false);
});

// ---- H8 generation feedback, presets, keys ----

test('feedbackBody: accepts only up/down ratings', () => {
  assert.deepEqual(OptionsLib.feedbackBody('up'), { rating: 'up' });
  assert.deepEqual(OptionsLib.feedbackBody('down'), { rating: 'down' });
  assert.throws(() => OptionsLib.feedbackBody('meh'), /invalid rating/i);
  assert.throws(() => OptionsLib.feedbackBody(''), /invalid rating/i);
  assert.throws(() => OptionsLib.feedbackBody(null), /invalid rating/i);
});

test('presetModel: builds @preset/slug references', () => {
  assert.equal(OptionsLib.presetModel({ slug: 'email-copywriter' }), '@preset/email-copywriter');
  assert.equal(OptionsLib.presetModel({ name: 'n', slug: 'code-reviewer' }), '@preset/code-reviewer');
  assert.equal(OptionsLib.presetModel('@preset/ravenel-bridge'), '@preset/ravenel-bridge');
  assert.equal(OptionsLib.presetModel('plain-slug'), '@preset/plain-slug');
  assert.equal(OptionsLib.presetModel({ slug: '@preset/x' }), '@preset/x');
  assert.equal(OptionsLib.presetModel({}), '');
  assert.equal(OptionsLib.presetModel(null), '');
  assert.equal(OptionsLib.presetModel('   '), '');
});

test('summarizeKeys: normalizes /keys payloads read-only', () => {
  const payload = { data: [
    {
      hash: 'abc123', label: 'Production API Key', usage: 25.5, limit: 100,
      limit_remaining: 74.5, disabled: false, expires_at: '2027-12-31T23:59:59Z',
      name: 'My Key', extra: 'ignored',
    },
    { hash: 'def456', name: '', usage: null, limit: null, limit_remaining: null, disabled: true },
  ] };
  const summary = OptionsLib.summarizeKeys(payload);
  assert.equal(summary.total, 2);
  assert.equal(summary.disabled, 1);
  assert.deepEqual(summary.keys[0], {
    hash: 'abc123', label: 'Production API Key', usage: 25.5, limit: 100,
    limit_remaining: 74.5, disabled: false, expires: '2027-12-31T23:59:59Z',
  });
  assert.deepEqual(summary.keys[1], {
    hash: 'def456', label: 'Untitled', usage: 0, limit: null,
    limit_remaining: null, disabled: true, expires: null,
  });
  assert.deepEqual(OptionsLib.summarizeKeys(null), { total: 0, disabled: 0, keys: [] });
  assert.deepEqual(OptionsLib.summarizeKeys({ data: [] }), { total: 0, disabled: 0, keys: [] });
});

// ---- H1 compare / model duel helpers ----

test('CompareLib.targets: compare mode adds the second model once', () => {
  assert.deepEqual(CompareLib.targets('a/one', ''), ['a/one']);
  assert.deepEqual(CompareLib.targets('a/one', null), ['a/one']);
  assert.deepEqual(CompareLib.targets('a/one', 'a/one'), ['a/one']);
  assert.deepEqual(CompareLib.targets('a/one', 'b/two'), ['a/one', 'b/two']);
  assert.deepEqual(CompareLib.targets(' a/one ', ' b/two '), ['a/one', 'b/two']);
  assert.deepEqual(CompareLib.targets('', 'b/two'), []);
  assert.deepEqual(CompareLib.targets(null, 'b/two'), []);
});

test('CompareLib.active: only true when a distinct second model is set', () => {
  assert.equal(CompareLib.active('a/one', 'b/two'), true);
  assert.equal(CompareLib.active('a/one', 'a/one'), false);
  assert.equal(CompareLib.active('a/one', ''), false);
  assert.equal(CompareLib.active('', 'b/two'), false);
});

test('CompareLib.secondModelOptions: sorted, skips primary and malformed rows', () => {
  const models = [
    { id: 'z/x', name: 'Zeta' },
    { id: 'a/x', name: 'Alpha' },
    { id: 'skip/me', name: 'Alpha' },
    { id: '' },
    null,
  ];
  assert.deepEqual(CompareLib.secondModelOptions(models, 'skip/me'), [
    { id: 'a/x', name: 'Alpha' },
    { id: 'z/x', name: 'Zeta' },
  ]);
  assert.deepEqual(CompareLib.secondModelOptions(null, 'a/x'), []);
  assert.deepEqual(CompareLib.secondModelOptions([{ id: 'only' }], 'a/x'), [{ id: 'only', name: 'only' }]);
});
// ---- H5 export/share/backup helpers ----

test('exportPayload: bundles chats, logs, favs, settings with schema version and timestamp', () => {
  const now = Date.UTC(2026, 0, 2, 3, 4, 5);
  const convs = [{ id: 'c1', title: 'T', pinned: true, updatedAt: 123, messages: [{ role: 'user', content: 'hi' }] }];
  const logs = [{ id: 'g1', ts: 456, model: 'm', prompt: 'p', reply: 'r', cost: 0.01 }];
  const payload = ExportLib.exportPayload({
    convs, logs, favs: ['m1'], settings: { model: 'm1', budget: '5' }, now,
  });
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.exportedAt, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(payload.conversations, convs);
  assert.deepEqual(payload.logs, logs);
  assert.deepEqual(payload.favorites, ['m1']);
  assert.deepEqual(payload.settings, { model: 'm1', budget: '5' });
  assert.notEqual(payload.conversations, convs);
  assert.notEqual(payload.conversations[0], convs[0]);
});

test('exportPayload: never includes api or management key material', () => {
  const payload = ExportLib.exportPayload({
    convs: [],
    logs: [],
    favs: [],
    settings: {
      model: 'm1',
      token: 'secret-token',
      apiKey: 'sk-or-secret',
      mgmtKey: 'mgmt-secret',
      nested: { openrouterApiKey: 'nested-secret', ok: 1 },
      profile: { name: 'p', secret: 's3' },
    },
    now: 0,
  });
  assert.deepEqual(payload.settings, { model: 'm1', nested: { ok: 1 }, profile: { name: 'p' } });
  const text = JSON.stringify(payload);
  assert.ok(!/secret-token|sk-or-secret|mgmt-secret|nested-secret/.test(text));
});

test('importMerge: rejects malformed payloads with a message', () => {
  assert.equal(ExportLib.importMerge({ convs: [], logs: [], favs: [] }, null).ok, false);
  assert.equal(ExportLib.importMerge({ convs: [], logs: [], favs: [] }, []).ok, false);
  assert.equal(ExportLib.importMerge({ convs: [], logs: [], favs: [] }, { schemaVersion: 2, conversations: [], logs: [] }).ok, false);
  assert.equal(ExportLib.importMerge({ convs: [], logs: [], favs: [] }, { schemaVersion: 1, conversations: {}, logs: [] }).ok, false);
  assert.equal(ExportLib.importMerge({ convs: [], logs: [], favs: [] }, { schemaVersion: 1, conversations: [{ id: 'x' }], logs: [] }).ok, false);
  const bad = ExportLib.importMerge({ convs: [], logs: [], favs: [] }, { schemaVersion: 1, conversations: 'no', logs: [] });
  assert.equal(bad.ok, false);
  assert.ok(typeof bad.error === 'string' && bad.error.length > 0);
});

test('importMerge: merges logs by id/ts without duplicates and unions favorites', () => {
  const current = {
    convs: [{ id: 'c1', title: 'old', updatedAt: 10, messages: [] }],
    logs: [
      { id: 'g1', ts: 100, model: 'm', prompt: 'a' },
      { ts: 90, model: 'm', prompt: 'no-id' },
    ],
    favs: ['m1'],
  };
  const incoming = {
    schemaVersion: 1,
    conversations: [
      { id: 'c1', title: 'new', updatedAt: 20, messages: [{ role: 'user', content: 'x' }] },
      { id: 'c2', title: 'second', updatedAt: 30, messages: [] },
    ],
    logs: [
      { id: 'g1', ts: 999, model: 'm', prompt: 'dup-id' },
      { ts: 90, model: 'm', prompt: 'dup-ts' },
      { id: 'g2', ts: 200, model: 'm', prompt: 'fresh' },
      { ts: 150, model: 'm', prompt: 'fresh-no-id' },
    ],
    favorites: ['m1', 'm2'],
  };
  const res = ExportLib.importMerge(current, incoming, { mode: 'merge' });
  assert.equal(res.ok, true);
  assert.equal(res.convs.find((c) => c.id === 'c1').title, 'new');
  assert.ok(res.convs.some((c) => c.id === 'c2'));
  assert.equal(res.logs.length, 4);
  assert.deepEqual(res.logs.map((l) => l.prompt), ['fresh', 'fresh-no-id', 'a', 'no-id']);
  assert.deepEqual(res.favs, ['m1', 'm2']);
  assert.equal(res.summary.logsAdded, 2);
  assert.equal(res.summary.chatsAdded, 1);
  assert.equal(res.summary.chatsUpdated, 1);
});

test('importMerge: merge keeps existing chat when incoming is not newer', () => {
  const current = { convs: [{ id: 'c1', title: 'keep', updatedAt: 20, messages: [] }], logs: [], favs: [] };
  const incoming = { schemaVersion: 1, conversations: [{ id: 'c1', title: 'older', updatedAt: 10, messages: [] }], logs: [] };
  const res = ExportLib.importMerge(current, incoming, { mode: 'merge' });
  assert.equal(res.convs.length, 1);
  assert.equal(res.convs[0].title, 'keep');
});

test('importMerge: replace mode swaps chats and still merges logs', () => {
  const current = { convs: [{ id: 'old', title: 'old', updatedAt: 1, messages: [] }], logs: [{ id: 'g1', ts: 10 }], favs: ['m1'] };
  const incoming = { schemaVersion: 1, conversations: [{ id: 'n1', title: 'n', updatedAt: 5, messages: [] }], logs: [{ id: 'g2', ts: 20 }], favorites: ['m2'] };
  const res = ExportLib.importMerge(current, incoming, { mode: 'replace' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.convs.map((c) => c.id), ['n1']);
  assert.deepEqual(res.logs.map((l) => l.id), ['g2', 'g1']);
  assert.deepEqual(res.favs, ['m1', 'm2']);
});

test('convToMarkdown: includes title, model, messages, reasoning and cost', () => {
  const chat = {
    id: 'c1', title: 'My chat', updatedAt: 1700000000000,
    messages: [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there', reasoning: 'thinking', model: 'm/one', usage: { cost: 0.0125, total_tokens: 10 } },
      { role: 'assistant', content: [{ type: 'text', text: 'multi' }], model: 'm/one' },
    ],
  };
  const md = ExportLib.convToMarkdown(chat);
  assert.match(md, /^# My chat/);
  assert.match(md, /Model: m\/one/);
  assert.match(md, /Hello/);
  assert.match(md, /Hi there/);
  assert.match(md, /thinking/);
  assert.match(md, /multi/);
  assert.match(md, /\$0\.0125/);
  assert.ok(md.indexOf('User') < md.indexOf('Hi there'));
});

test('convToMarkdown: uses derived title and handles missing model/cost', () => {
  const md = ExportLib.convToMarkdown({ messages: [{ role: 'user', content: 'first question' }] });
  assert.match(md, /^# first question/);
  assert.match(md, /\$0\.0000/);
  assert.ok(!/undefined|null/.test(md));
});

test('toCsv: escapes quotes, commas and newlines per RFC 4180', () => {
  const csv = ExportLib.toCsv([
    ['date', 'model', 'note'],
    ['2026-01-01', 'a,b', 'line1\nline2'],
    ['2026-01-02', 'say "hi"', 'ok'],
  ]);
  assert.equal(csv, 'date,model,note\n2026-01-01,"a,b","line1\nline2"\n2026-01-02,"say ""hi""",ok');
});

test('toCsv: neutralizes formula injection in string cells but not numbers', () => {
  const csv = ExportLib.toCsv([
    ['=SUM(A1)', '+1', '-1', '@cmd', '\tx', '\rx', 5, -2],
  ]);
  assert.equal(csv, "'=SUM(A1),'+1,'-1,'@cmd,'\tx,\"'\rx\",5,-2");
});

test('toCsv: supports object rows with explicit columns and headers', () => {
  const csv = ExportLib.toCsv(
    [{ date: '2026-01-01', model: '=evil', usage: 0.25, requests: 2 }],
    { columns: ['date', 'model', 'usage', 'requests'], headers: ['Date', 'Model', 'Cost USD', 'Requests'] }
  );
  assert.equal(csv, "Date,Model,Cost USD,Requests\n2026-01-01,'=evil,0.25,2");
});

test('CacheLib.cacheSet/cacheGet: round-trips data with fetchedAt and fresh flag', () => {
  const s = memStorage();
  assert.equal(CacheLib.cacheSet(s, 'c', [{ id: 'a' }], 1000), true);
  const hit = CacheLib.cacheGet(s, 'c', 1500, 1000);
  assert.deepEqual(hit.data, [{ id: 'a' }]);
  assert.equal(hit.fetchedAt, 1000);
  assert.equal(hit.stale, false);
  assert.equal(hit.ageMs, 500);
});

test('CacheLib.cacheGet: marks entries stale at/after ttl, still returns data', () => {
  const s = memStorage();
  CacheLib.cacheSet(s, 'c', { ok: 1 }, 1000);
  assert.equal(CacheLib.cacheGet(s, 'c', 1999, 1000).stale, false);
  assert.equal(CacheLib.cacheGet(s, 'c', 2000, 1000).stale, true);
  const old = CacheLib.cacheGet(s, 'c', 999999, 1000);
  assert.deepEqual(old.data, { ok: 1 });
  assert.equal(old.stale, true);
});

test('CacheLib.cacheGet: missing, corrupt or wrong-shaped entries return null', () => {
  const s = memStorage();
  assert.equal(CacheLib.cacheGet(s, 'missing', 1000, 1000), null);
  s.setItem('bad', '{broken');
  assert.equal(CacheLib.cacheGet(s, 'bad', 1000, 1000), null);
  s.setItem('noTime', JSON.stringify({ v: [1] }));
  assert.equal(CacheLib.cacheGet(s, 'noTime', 1000, 1000), null);
  s.setItem('badTime', JSON.stringify({ v: [1], fetchedAt: 'x' }));
  assert.equal(CacheLib.cacheGet(s, 'badTime', 1000, 1000), null);
  s.setItem('arr', JSON.stringify([1, 2]));
  assert.equal(CacheLib.cacheGet(s, 'arr', 1000, 1000), null);
});

test('CacheLib.cacheSet: storage failures do not throw and return false', () => {
  const boom = { setItem: () => { throw new Error('quota'); } };
  assert.equal(CacheLib.cacheSet(boom, 'k', [1], 10), false);
  assert.equal(CacheLib.cacheSet(null, 'k', [1], 10), false);
  assert.equal(CacheLib.cacheSet(memStorage(), 'k', undefined, 10), false);
});

test('CacheLib.sanitizeKeyInfo: keeps safe usage fields and drops secrets', () => {
  const clean = CacheLib.sanitizeKeyInfo({
    label: 'my key',
    usage_daily: 1.5,
    usage_weekly: 2,
    usage_monthly: 3,
    limit: 10,
    limit_remaining: 7,
    limit_reset: 'monthly',
    expires_at: null,
    is_provisioning_key: false,
    is_management_key: false,
    is_free_tier: true,
    include_byok_in_limit: false,
    byok_usage_daily: 0.1,
    // secrets and unknown fields must never be cached
    key: 'sk-or-secret',
    api_key: 'sk-or-secret',
    token: 'secret-token',
    hash: 'deadbeef',
    name: 'internal-name',
    nested: { secret: true },
  });
  assert.equal(clean.key, undefined);
  assert.equal(clean.api_key, undefined);
  assert.equal(clean.token, undefined);
  assert.equal(clean.hash, undefined);
  assert.equal(clean.name, undefined);
  assert.equal(clean.nested, undefined);
  assert.equal(clean.label, 'my key');
  assert.equal(clean.usage_daily, 1.5);
  assert.equal(clean.limit_remaining, 7);
  assert.equal(CacheLib.sanitizeKeyInfo(null), null);
  assert.equal(CacheLib.sanitizeKeyInfo('nope'), null);
});

test('CacheLib.formatCachedTime: HH:MM for a timestamp', () => {
  const t = new Date(2026, 0, 2, 9, 5).getTime();
  assert.match(CacheLib.formatCachedTime(t), /^\d{2}:\d{2}$/);
  assert.equal(CacheLib.formatCachedTime(t), '09:05');
  assert.equal(CacheLib.formatCachedTime(null), '');
});

// ---- ChatCostLib / convCost ----

test('convCost: sums assistant usage.cost, tokens and counts answers', () => {
  const conv = {
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'a', usage: { cost: 0.0123, total_tokens: 120 } },
      { role: 'user', content: 'again' },
      { role: 'assistant', content: 'b', usage: { cost: 0.0077, prompt_tokens: 30, completion_tokens: 20 } },
    ],
  };
  assert.deepEqual(ChatCostLib.convCost(conv), { cost: 0.02, tokens: 170, answers: 2 });
  assert.deepEqual(convCost(conv), ChatCostLib.convCost(conv));
});

test('convCost: ignores non-assistant usage, invalid values and legacy shapes', () => {
  assert.deepEqual(convCost([
    { role: 'user', usage: { cost: 5, total_tokens: 100 } },
    { role: 'assistant' },
    { role: 'assistant', usage: { cost: 'x', total_tokens: 'bad' } },
    { role: 'assistant', usage: { cost: 0.5, total_tokens: 10 } },
    null,
  ]), { cost: 0.5, tokens: 10, answers: 3 });
  assert.deepEqual(convCost([]), { cost: 0, tokens: 0, answers: 0 });
  assert.deepEqual(convCost(null), { cost: 0, tokens: 0, answers: 0 });
  assert.deepEqual(convCost({}), { cost: 0, tokens: 0, answers: 0 });
});

test('ChatCostLib.sortByCost: pinned first, then cost descending, stable ties', () => {
  const mk = (id, cost, updatedAt, pinned) => ({
    id, updatedAt, pinned: !!pinned,
    messages: [{ role: 'assistant', usage: { cost } }],
  });
  const input = [mk('low', 0.01, 100), mk('high', 1, 50), mk('pin', 0.02, 10, true), mk('tie', 1, 60)];
  const inputIds = input.map((c) => c.id);
  const out = ChatCostLib.sortByCost(input);
  assert.deepEqual(out.map((c) => c.id), ['pin', 'tie', 'high', 'low']);
  assert.deepEqual(input.map((c) => c.id), inputIds);
  assert.deepEqual(ChatCostLib.sortByCost(null), []);
});

// ---- TextFileLib / isTextFile / fileToPromptBlock ----

const textFile = (name, size, type) => ({ name, size, type: type === undefined ? 'text/plain' : type });

test('isTextFile: accepts text/code extensions under 200 KB', () => {
  for (const name of ['a.txt', 'README.MD', 'data.csv', 'conf.json', 'x.js', 'app.py', 'main.rs', 't.ts', 'Dockerfile', 'Makefile', '.env']) {
    assert.equal(isTextFile(textFile(name, 1024)), true, name);
  }
  assert.equal(TextFileLib.MAX_FILES, 3);
  assert.equal(TextFileLib.MAX_BYTES, 200 * 1024);
  assert.equal(isTextFile(textFile('edge.txt', TextFileLib.MAX_BYTES)), true);
});

test('isTextFile: rejects oversized, binary and missing files', () => {
  assert.equal(isTextFile(textFile('big.txt', TextFileLib.MAX_BYTES + 1)), false);
  assert.equal(isTextFile(textFile('pic.png', 10, 'image/png')), false);
  assert.equal(isTextFile(textFile('doc.pdf', 10, 'application/pdf')), false);
  assert.equal(isTextFile(textFile('noext', 10, '')), false);
  assert.equal(isTextFile(textFile('fake.txt', 10, 'image/png')), false);
  assert.equal(isTextFile(null), false);
});

test('fileToPromptBlock: renders filename, language fence and content', () => {
  const block = fileToPromptBlock({ name: 'main.rs', text: 'fn main() {}' });
  assert.match(block, /main\.rs/);
  assert.match(block, /```rust\nfn main\(\) \{\}\n```/);
});

test('fileToPromptBlock: escapes content containing backtick fences', () => {
  const block = fileToPromptBlock({ name: 'doc.md', text: 'before\n```js\nx\n```\nafter' });
  assert.match(block, /````markdown\nbefore\n```js\nx\n```\nafter\n````/);
});

test('fileToPromptBlock: truncates long content with a notice marker', () => {
  const long = 'x'.repeat(TextFileLib.MAX_CHARS + 100);
  const block = fileToPromptBlock({ name: 'big.txt', text: long });
  assert.match(block, /truncated/i);
  assert.ok(block.length < long.length + 200);
  assert.ok(block.includes('x'.repeat(TextFileLib.MAX_CHARS)));
});

// ---- CreateLib ----

test('CreateLib: modes, labels, placeholders and chat-only flag', () => {
  assert.deepEqual(CreateLib.MODES.map((m) => m.id), ['chat', 'image', 'video', 'audio']);
  assert.equal(CreateLib.label('chat'), 'Chat');
  assert.equal(CreateLib.label('image'), 'Image');
  assert.equal(CreateLib.label('video'), 'Video');
  assert.equal(CreateLib.label('audio'), 'Audio');
  assert.equal(CreateLib.placeholder('chat'), 'Message…');
  assert.equal(CreateLib.placeholder('image'), 'Describe the image…');
  assert.equal(CreateLib.placeholder('video'), 'Describe the video…');
  assert.match(CreateLib.placeholder('audio'), /text/i);
  assert.equal(CreateLib.isChat('chat'), true);
  assert.equal(CreateLib.isChat('image'), false);
  assert.equal(CreateLib.mode('bogus').id, 'chat');
});

test('CreateLib.imageUrls: normalizes backend images and upstream data fallback', () => {
  assert.deepEqual(CreateLib.imageUrls({ images: ['https://a.example/1.png', ' data:image/png;base64,QUJD ', ''] }), [
    'https://a.example/1.png',
    'data:image/png;base64,QUJD',
  ]);
  assert.deepEqual(
    CreateLib.imageUrls({ data: [{ url: 'https://b.example/2.jpg' }, { b64_json: 'QUJD' }, { url: '' }, {}] }),
    ['https://b.example/2.jpg', 'data:image/png;base64,QUJD']
  );
  assert.deepEqual(CreateLib.imageUrls(null), []);
  assert.deepEqual(CreateLib.imageUrls({ images: [] }), []);
});

test('CreateLib.imageReferences: trims, drops blanks, dedupes in order', () => {
  assert.deepEqual(
    CreateLib.imageReferences([
      ' data:image/png;base64,QUJD ',
      '',
      '   ',
      'https://a.example/1.png',
      'data:image/png;base64,QUJD',
      null,
      42,
      'https://a.example/1.png',
    ]),
    ['data:image/png;base64,QUJD', 'https://a.example/1.png']
  );
  assert.deepEqual(CreateLib.imageReferences([]), []);
  assert.deepEqual(CreateLib.imageReferences(null), []);
});

test('CreateLib.isTerminalVideoStatus: only completed/failed/cancelled/expired are terminal', () => {
  for (const s of ['queued', 'in_progress', 'processing', 'pending', '', null]) {
    assert.equal(CreateLib.isTerminalVideoStatus(s), false, String(s));
  }
  for (const s of ['completed', 'failed', 'cancelled', 'expired', 'COMPLETED']) {
    assert.equal(CreateLib.isTerminalVideoStatus(s), true, String(s));
  }
});

test('CreateLib.audioModels: filters output_modalities audio and falls back to default TTS', () => {
  const list = [
    { id: 'm/chat', name: 'Chat', output_modalities: ['text'] },
    { id: 'm/tts', name: 'TTS', description: 'speech', output_modalities: ['text', 'audio'], extra: 1 },
    { id: 'm/tts2', output_modalities: ['audio'] },
    { id: 'm/none' },
    null,
  ];
  const out = CreateLib.audioModels(list);
  assert.deepEqual(out, [
    { id: 'm/tts', name: 'TTS', description: 'speech' },
    { id: 'm/tts2', name: 'm/tts2', description: '' },
  ]);
  const fallback = CreateLib.audioModels([{ id: 'm/chat', output_modalities: ['text'] }]);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].id, CreateLib.DEFAULT_TTS_MODEL);
  assert.equal(CreateLib.DEFAULT_TTS_MODEL, 'openai/gpt-4o-mini-tts');
  assert.equal(CreateLib.audioModels([])[0].id, CreateLib.DEFAULT_TTS_MODEL);
});

test('CreateLib.filterModels/effectiveModel: search and valid selection picker', () => {
  const list = [
    { id: 'img/one', name: 'One', description: 'cats' },
    { id: 'img/two', name: 'Two', description: 'dogs' },
  ];
  assert.deepEqual(CreateLib.filterModels(list, 'dog').map((m) => m.id), ['img/two']);
  assert.deepEqual(CreateLib.filterModels(list, 'IMG/O').map((m) => m.id), ['img/one']);
  assert.deepEqual(CreateLib.filterModels(list, '').map((m) => m.id), ['img/one', 'img/two']);
  assert.equal(CreateLib.effectiveModel(list, 'img/two'), 'img/two');
  assert.equal(CreateLib.effectiveModel(list, 'missing'), 'img/one');
  assert.equal(CreateLib.effectiveModel(list, ''), 'img/one');
  assert.equal(CreateLib.effectiveModel([], 'x'), '');
});

test('TextFileLib.planSelection: separates images, caps at 3 and rejects oversized text', () => {
  const files = [
    textFile('a.txt', 10),
    textFile('b.py', 10),
    textFile('huge.md', TextFileLib.MAX_BYTES + 1),
    textFile('c.json', 10),
    textFile('d.csv', 10),
    imgFile('pic.png', 10),
  ];
  const plan = TextFileLib.planSelection(files, 1);
  assert.deepEqual(plan.accepted.map((f) => f.name), ['a.txt', 'b.py']);
  assert.equal(plan.skipped, 2);
  assert.deepEqual(plan.rejected.map((r) => r.name), ['huge.md']);
  assert.deepEqual(plan.rest.map((f) => f.name), ['pic.png']);
  const empty = TextFileLib.planSelection(null, 0);
  assert.deepEqual(empty, { accepted: [], rejected: [], skipped: 0, rest: [] });
});
