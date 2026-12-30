import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { MDLib, ModelLib, ActivityLib, LogLib, StorageLib, SseLib, BackLib, MetaLib, UtilLib } = require(path.join(here, '..', 'web', 'lib.js'));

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
  { id: 'a/b', name: 'Beta', prompt: 0.000002, completion: 0.000004, input_modalities: ['text'] },
  { id: 'a/a', name: 'Alpha', prompt: 0, completion: 0, input_modalities: ['text', 'image'] },
  { id: 'c/c', name: 'Gamma', prompt: 0.000001, completion: 0.000001, input_modalities: ['text', 'image'] },
  { id: 'd/d', name: 'Delta', prompt: 0, completion: 0, input_modalities: ['text'] },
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

test('filterModels: free filter needs prompt and completion both zero', () => {
  assert.deepEqual(ids(ModelLib.filterModels(models, { filter: 'free' })), ['a/a', 'd/d']);
  const halfFree = [{ id: 'x', name: 'X', prompt: 0, completion: 0.001, input_modalities: ['text'] }];
  assert.deepEqual(ModelLib.filterModels(halfFree, { filter: 'free' }), []);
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

const actRows = [
  { date: '2026-12-28', model: 'B/beta', provider_name: 'p', requests: 2, prompt_tokens: 100, completion_tokens: 50, usage: 0.01 },
  { date: '2026-12-28', model: 'A/alpha', provider_name: 'p', requests: 1, prompt_tokens: 10, completion_tokens: 5, usage: 0.001 },
  { date: '2026-12-27', model: 'A/alpha', provider_name: 'p', requests: 3, prompt_tokens: 200, completion_tokens: 100, usage: 0.02 },
  { date: '2026-12-20', model: 'A/alpha', provider_name: 'p', requests: 1, prompt_tokens: 1000, completion_tokens: 0, usage: 0.1 },
];

test('aggregate: groups by date, newest first, models sorted by name', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30 });
  assert.deepEqual(res.days.map((d) => d.date), ['2026-12-28', '2026-12-27', '2026-12-20']);
  const first = res.days[0];
  assert.equal(first.requests, 3);
  assert.equal(first.tokens, 165);
  assert.ok(Math.abs(first.usage - 0.011) < 1e-9);
  assert.deepEqual(first.models.map((r) => r.model), ['A/alpha', 'B/beta']);
  assert.equal(res.days[1].requests, 3);
  assert.equal(res.days[1].tokens, 300);
});

test('aggregate: total sums requests, tokens and usage', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30 });
  assert.deepEqual({ requests: res.total.requests, tokens: res.total.tokens }, { requests: 7, tokens: 1465 });
  assert.ok(Math.abs(res.total.usage - 0.131) < 1e-9);
});

test('aggregate: default window is 30 days from the newest row date', () => {
  const res = ActivityLib.aggregate(actRows, {});
  assert.deepEqual(res.days.map((d) => d.date), ['2026-12-28', '2026-12-27', '2026-12-20']);
});

test('aggregate: 7-day window is relative to the newest row date, not the wall clock', () => {
  const old = [
    { date: '2020-01-10', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
    { date: '2020-01-04', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
    { date: '2020-01-03', model: 'm', requests: 1, prompt_tokens: 1, completion_tokens: 1, usage: 0.5 },
  ];
  const res = ActivityLib.aggregate(old, { days: 7 });
  // window 2020-01-04 .. 2020-01-10 inclusive: 2020-01-03 is outside
  assert.deepEqual(res.days.map((d) => d.date), ['2020-01-10', '2020-01-04']);
  assert.equal(res.total.requests, 2);
  assert.equal(res.total.tokens, 4);
});

test('aggregate: model filter is a case-insensitive substring on row.model', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30, model: 'ALP' });
  assert.deepEqual(res.days.map((d) => d.date), ['2026-12-28', '2026-12-27', '2026-12-20']);
  assert.ok(res.days.every((d) => d.models.every((r) => r.model === 'A/alpha')));
  assert.equal(res.total.requests, 5);
  const beta = ActivityLib.aggregate(actRows, { days: 30, model: 'beta' });
  assert.deepEqual(beta.days.map((d) => d.date), ['2026-12-28']);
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
  const res = ActivityLib.aggregate(rows, { days: 30 });
  assert.equal(res.days.length, 1);
  assert.equal(res.days[0].date, '2026-12-28');
  assert.deepEqual(res.total.requests, 1);
  assert.equal(res.total.tokens, 5);
});

const EMPTY_AGG = {
  days: [],
  total: { requests: 0, tokens: 0, usage: 0, prompt_tokens: 0, completion_tokens: 0, avg: 0 },
  byModel: [],
};

test('aggregate: empty or non-array input gives zero totals', () => {
  assert.deepEqual(ActivityLib.aggregate([], { days: 30 }), EMPTY_AGG);
  assert.deepEqual(ActivityLib.aggregate(null, {}), EMPTY_AGG);
});

test('aggregate v2: total includes prompt, completion tokens and avg', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30 });
  assert.equal(res.total.prompt_tokens, 1310);
  assert.equal(res.total.completion_tokens, 155);
  assert.ok(Math.abs(res.total.avg - 0.131 / 7) < 1e-9);
  assert.equal(res.total.tokens, res.total.prompt_tokens + res.total.completion_tokens);
});

test('aggregate v2: days carry prompt and completion token sums', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30 });
  assert.equal(res.days[0].prompt_tokens, 110);
  assert.equal(res.days[0].completion_tokens, 55);
  assert.equal(res.days[1].prompt_tokens, 200);
  assert.equal(res.days[1].completion_tokens, 100);
  assert.equal(res.days[2].prompt_tokens, 1000);
  assert.equal(res.days[2].completion_tokens, 0);
});

test('aggregate v2: byModel sums per model sorted by usage desc then name', () => {
  const res = ActivityLib.aggregate(actRows, { days: 30 });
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
  const res = ActivityLib.aggregate(actRows, { days: 7, model: 'alpha' });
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
  const res = ActivityLib.aggregate(rows, { days: 30 });
  assert.deepEqual(res.byModel.map((m) => m.model), ['(unknown)', 'm/one']);
  assert.equal(res.byModel[0].requests, 2);
  assert.equal(res.byModel[0].tokens, 7);
  assert.ok(Math.abs(res.byModel[0].usage - 0.03) < 1e-9);
});

test('aggregate v2: avg is zero when there are no requests', () => {
  const rows = [{ date: '2026-12-28', model: 'm', requests: 0, prompt_tokens: 1, completion_tokens: 2, usage: 0.01 }];
  const res = ActivityLib.aggregate(rows, { days: 30 });
  assert.equal(res.total.avg, 0);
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
