import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = ts.transpileModule(readFileSync('src/services/geocoding.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
let key = 'test-key';
let calls = [];
let responder;
const module = { exports: {} };
const mocks = {
  '@/config/keys': { getOlaApiKey: () => key },
  '@/lib/log': { log: { info() {}, warn() {}, error() {} } },
};
new Function('require', 'module', 'exports', 'fetch', 'setTimeout', source)(
  name => { assert.ok(name in mocks); return mocks[name]; }, module, module.exports,
  (url, options) => { calls.push(url); return responder(url, options); },
  callback => setTimeout(callback, 25),
);
const { searchPlaces } = module.exports;
const photon = { ok: true, json: async () => ({ features: [
  { properties: { name: 'Station', osm_id: 1 }, geometry: { coordinates: [73, 22] } },
  { properties: { name: 'Invalid' } },
] }) };
responder = async url => url.includes('olamaps') ? { ok: false, status: 401 } : photon;
assert.equal((await searchPlaces('railway station vadodara')).length, 1);
assert.equal(calls.length, 2, 'Primary failure should go straight to fallback');
calls = [];
key = '';
responder = async () => ({ ok: true, json: async () => ({ features: [] }) });
assert.deepEqual(await searchPlaces('unknown'), []);
assert.equal(calls.length, 1);
responder = async () => ({ ok: false, status: 503 });
await assert.rejects(searchPlaces('station'), /503/);
responder = async () => { throw new Error('offline'); };
await assert.rejects(searchPlaces('station'), /offline/);
calls = [];
const cancelled = new AbortController(); cancelled.abort();
await assert.rejects(searchPlaces('station', cancelled.signal), /cancelled/);
assert.equal(calls.length, 0);
responder = (_url, { signal }) => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});
const active = new AbortController();
const pending = searchPlaces('station', active.signal); active.abort();
await assert.rejects(pending, /aborted/);
await assert.rejects(searchPlaces('slow request'), /aborted/, 'The overall deadline aborts stalled fetches');
key = 'test-key';
responder = async () => ({ ok: true, json: async () => ({ status: 'ok', predictions: [
  { place_id: 'a', geometry: { location: { lat: 0, lng: 73 } }, description: 'Equator' },
  { place_id: 'b', geometry: { location: { lat: 22, lng: 0 } }, description: 'Meridian' },
] }) });
assert.equal((await searchPlaces('zero coordinates')).length, 2);
console.log('Search fallback, empty, failure, cancellation and coordinate regressions passed');
