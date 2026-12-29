import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { MDLib, ModelLib } = require(path.join(here, '..', 'web', 'lib.js'));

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
