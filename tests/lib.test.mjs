import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { MDLib, ModelLib, ActivityLib, LogLib, UtilLib } = require(path.join(here, '..', 'web', 'lib.js'));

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
