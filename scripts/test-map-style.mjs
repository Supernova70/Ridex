import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createStore } from 'zustand/vanilla';

function load(file, mocks = {}) {
  const { outputText } = ts.transpileModule(readFileSync('src/' + file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function('require', 'exports', outputText)(id => mocks[id], result);
  return result;
}

const styles = load('services/map-style.ts');
const { mapSources, mapStyles, savedMapStyle } = styles;
for (const input of ['__proto__', 'constructor', 'bogus', null, 1]) {
  assert.equal(savedMapStyle(input), 'dark');
}
for (const style of Object.keys(mapStyles)) {
  const [primary, backup] = mapSources(style, ' fixture ', true, 'backup');
  assert.ok(primary.auth.match.test(primary.url));
  assert.ok(backup.auth.match.test(backup.url));
  assert.equal(primary.auth.value, 'fixture');
  assert.ok(!primary.url.includes('fixture'));
  assert.ok(!backup.url.includes('backup'));
  assert.ok(!primary.auth.match.test(backup.url));
  assert.ok(!backup.auth.match.test(primary.url));
  const variant = style === 'dark' || style === 'light' ? style + '-standard' : 'light-standard-' + style;
  assert.ok(primary.url.endsWith('/default-' + variant + '/style.json'));
  for (const malicious of [
    'http://api.olamaps.io/tiles/', 'https://api.olamaps.io.example.org/tiles/',
    'https://api.olamaps.io@other.org/tiles/', 'https://other.org/?url=' + primary.url,
    'https://api.olamaps.io:8443/tiles/', 'https://api.olamaps.io/places/v1/',
  ]) assert.ok(!primary.auth.match.test(malicious));
  for (const path of ['sprites/foo.png', 'fonts/font/0-255.pbf', 'data/1/1/1.pbf']) {
    assert.ok(primary.auth.match.test('https://api.olamaps.io/tiles/vector/v1/' + path));
  }
}
assert.deepEqual(mapSources('dark', '', false, 'backup'), []);
assert.equal(mapSources('dark', 'fixture', false, 'backup').length, 1);
assert.equal(mapSources('dark', 'fixture', true, '  ').length, 1);
assert.equal(mapSources('dark', '', true, 'backup')[0].auth.id, 'ridex-protomaps');

let stored = JSON.stringify({ olaApiKey: 'fixture', protomapsApiKey: 'backup' });
const store = () => load('state/settings.ts', {
  '@/services/map-style': styles,
  '@/lib/log': { log: { info() {}, error() { assert.fail(); } } },
  zustand: { create: createStore },
  '@react-native-async-storage/async-storage': { __esModule: true, default: {
    getItem: async () => stored,
    setItem: async (_, json) => { stored = json; },
  } },
}).useSettingsStore;
const before = store();
await before.getState().loadSettings();
assert.equal(before.getState().protomapsBackup, false);
assert.equal(before.getState().mapStyle, 'dark');
await before.getState().setProtomapsBackup(true);
await before.getState().setMapStyle('gu');
await before.getState().setOlaApiKey('replacement');
const after = store();
await after.getState().loadSettings();
assert.equal(after.getState().protomapsBackup, true);
assert.equal(after.getState().mapStyle, 'gu');
assert.equal(after.getState().olaApiKey, 'replacement');
assert.equal(after.getState().protomapsApiKey, 'backup');
console.log('Map styles, scoped resource auth, backup gating and settings migration passed');
