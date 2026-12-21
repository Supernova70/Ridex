import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Run the actual services offline with a deterministic clock and mock transport.
const calls = [];
const logs = [];
let key = 'fixture-key';
let now = 1000000000000;
let responder;
const mocks = {
  '@/config/keys': { getOlaApiKey: () => key },
  '@/lib/log': { log: { info: capture, warn: capture, error: capture } },
};
function capture(...args) { logs.push(args); }
function load(file) {
  const source = ts.transpileModule(readFileSync('src/services/' + file + '.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', 'fetch', 'setTimeout', 'Date', source)(
    name => { assert.ok(name in mocks); return mocks[name]; }, exports,
    async (url, options) => { calls.push(new URL(url)); return responder(url, options); },
    callback => setTimeout(callback, 50), { now: () => now, parse: Date.parse },
  );
  return exports;
}
mocks['./place-ranking'] = load('place-ranking');
const { searchPlaces, resolvePlace, freshOrigin } = load('geocoding');
const signal = new AbortController().signal;
const respond = data => { responder = () => ({ ok: true, json: async () => data }); };
const point = { lat: 10, lon: 70 };
const fix = { ...point, timestamp: now, accuracy: 1000 };
const geometry = { location: { lat: 10, lng: 70 } };
const clinic = {
  place_id: 'clinic', types: ['doctor', 'health'],
  structured_formatting: { main_text: 'આશા Clinic', secondary_text: 'East' },
};
const query = 'આશા Clinic East 123456';
assert.deepEqual(freshOrigin(fix), point);
for (const invalid of [undefined, { ...fix, timestamp: now - 300001 }, { ...fix, timestamp: now + 1 },
  { ...fix, accuracy: null }, { ...fix, accuracy: -1 }, { ...fix, accuracy: 1001 }, { ...fix, lat: 91 }]) {
  assert.equal(freshOrigin(invalid), undefined);
}
assert.deepEqual(await searchPlaces(' x ', signal), []);
await assert.rejects(searchPlaces(query, AbortSignal.abort()), /cancel/i);
key = '';
await assert.rejects(searchPlaces(query, signal), /key/i);
assert.equal(calls.length, 0);
key = 'fixture-key';
respond({ status: 'ok', predictions: [null, clinic, {}, { description: 'bad', geometry: { location: { lat: 99, lng: 70 } } }] });
const suggestions = await searchPlaces(' ' + query + ' ', signal, 'autocomplete', fix);
assert.equal(suggestions.length, 1);
assert.equal(suggestions[0].name, 'આશા Clinic');
assert.equal(suggestions[0].point, undefined);
assert.equal(calls.length, 1);
assert.equal(calls[0].searchParams.get('input'), query);
assert.equal(calls[0].origin + calls[0].pathname, 'https://api.olamaps.io/places/v1/autocomplete');
assert.equal(calls[0].searchParams.get('api_key'), key);
assert.equal(calls[0].searchParams.has('location'), false, 'PIN overrides GPS');

respond({ status: 'OK', predictions: [
  { ...clinic, geometry }, { name: 'Another', formatted_address: 'Another, West', geometry },
] });
const merged = await searchPlaces(query, signal, 'textsearch', fix, suggestions);
assert.equal(calls.length, 2);
assert.equal(calls.at(-1).pathname, '/places/v1/textsearch');
assert.equal(calls.at(-1).searchParams.get('size'), '10');
assert.equal(calls.at(-1).searchParams.has('radius'), false);
assert.equal(calls.at(-1).searchParams.has('location'), false);
assert.equal(calls.at(-1).searchParams.get('input'), query);
assert.equal(merged.length, 2);
assert.deepEqual(await resolvePlace(merged[0], signal), point);
assert.equal(calls.length, 2);
respond({ result: { place_id: 'clinic', geometry } });
assert.deepEqual(await resolvePlace(suggestions[0], signal), point);
assert.equal(calls.length, 3);
assert.equal(calls.at(-1).pathname, '/places/v1/details');
assert.equal(calls.at(-1).searchParams.get('place_id'), 'clinic');
assert.deepEqual([...calls.at(-1).searchParams.keys()].sort(), ['api_key', 'place_id']);
for (const result of [{ place_id: 'other', geometry }, {}, { geometry: { location: { lat: 0, lng: 0 } } },
  { geometry: { location: { lat: '10', lng: 70 } } }, { geometry: { location: { lat: 10, lng: 181 } } }]) {
  respond({ result });
  await assert.rejects(resolvePlace(suggestions[0], signal), /pin/i);
}
respond({ status: 'ZERO_RESULTS', result: { geometry } });
await assert.rejects(resolvePlace(suggestions[0], signal));
respond({ status: 'ZERO_RESULTS' });
const beforeEmpty = calls.length;
assert.deepEqual(await searchPlaces(query, signal, 'autocomplete', { ...fix, timestamp: now - 300001 }), []);
assert.equal(calls.length, beforeEmpty + 1);
assert.equal(calls.at(-1).searchParams.has('location'), false);
responder = () => ({ ok: false, status: 400, json: async () => ({ status: 'zero_results' }) });
assert.deepEqual(await searchPlaces(query, signal, 'textsearch'), []);
assert.equal(calls.at(-1).searchParams.has('location'), false);
assert.equal(calls.at(-1).searchParams.has('radius'), false);
respond({ features: [
  { properties: { name: 'Asha', city: 'East' }, geometry: { coordinates: [70, 10] } },
  { properties: { name: 'Invalid' } },
] });
const photon = await searchPlaces(query, signal, 'photon', fix, suggestions);
assert.equal(photon.length, 1);
assert.deepEqual(photon[0].point, point);
assert.equal(calls.at(-1).hostname, 'photon.komoot.io');
assert.deepEqual([...calls.at(-1).searchParams.keys()].sort(), ['countrycode', 'limit', 'q']);
respond({ predictions: [
  { description: 'Equator', geometry: { location: { lat: 0, lng: 73 } } },
  { description: 'Meridian', geometry: { location: { lat: 22, lng: 0 } } },
  { description: '__PIN_DROP__', geometry },
] });
assert.equal((await searchPlaces(query, signal)).length, 2);
for (const data of [null, {}, { predictions: {} }, { predictions: [null, {}] }, { status: 'DENIED', predictions: [] }]) {
  respond(data);
  await assert.rejects(searchPlaces(query, signal), /data|access/i);
}
for (const status of [401, 403, 500, 503]) {
  responder = () => ({ ok: false, status });
  const before = calls.length;
  await assert.rejects(searchPlaces(query, signal), status < 500 ? new RegExp(String(status)) : /unavailable/i);
  assert.equal(calls.length, before + 1);
}
for (const [hint, expected] of [['INVALID_API_KEY', /invalid or expired/], ['IP not allowed', /restriction/],
  ['Quota exceeded', /usage or account/], ['Forbidden', /Check API permissions/]]) {
  responder = url => ({ ok: false, status: 403, text: async () => hint + ' ' + url });
  await assert.rejects(searchPlaces(query, signal), e => expected.test(e.message) &&
    !e.message.includes(key) && !e.message.includes('https:'));
}
responder = url => { throw new Error(url); };
await assert.rejects(searchPlaces(query, signal), { message: 'Check your connection and try again.' });
// Some fetch implementations ignore abort. Late success still must not reach the caller.
for (const run of [s => searchPlaces(query, s), s => resolvePlace(suggestions[0], s)]) {
  let finish;
  responder = () => new Promise(resolve => { finish = resolve; });
  const controller = new AbortController();
  const pending = run(controller.signal);
  controller.abort();
  finish({ ok: true, json: async () => ({ predictions: [clinic], result: { geometry } }) });
  await assert.rejects(pending, /cancel/i);
}
responder = (_, options) => new Promise((_, reject) => {
  options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});
await assert.rejects(searchPlaces(query, signal), /timed out/i);
for (const retry of ['5', new Date(now + 10000).toUTCString()]) {
  responder = () => ({ ok: false, status: 429, headers: { get: () => retry } });
  await assert.rejects(searchPlaces(query, signal), /limit/i);
  const before = calls.length;
  now += 4000;
  await assert.rejects(searchPlaces(query, signal, 'textsearch'), /limit/i);
  assert.equal(calls.length, before);
  now += 1000;
  respond({ predictions: [] });
  assert.deepEqual(await searchPlaces(query, signal), []);
}
respond({ status: 'OK', predictions: [] });
for (const q of ['Ahmedabad City Mall', 'City Mall Ahmedabad', 'અમદાવાદ સિટી મોલ', 'सिटी मॉल अहमदाबाद',
  'Northport City Mall', 'City Mall Northport', 'Clinic, Northport', 'ક્લિનિક ૩૯૦૦૦૧']) {
  for (const endpoint of ['autocomplete', 'textsearch']) {
    const before = calls.length;
    await searchPlaces(q, signal, endpoint, fix);
    assert.equal(calls.length, before + 1);
    const params = calls.at(-1).searchParams;
    assert.equal(params.get('input'), q);
    assert.ok(!params.has('location') && !params.has('radius'), q);
  }
}
for (const q of ['Mangal Bazaar', 'મંગળ બજાર', 'Riverdale University', 'railway station']) {
  await searchPlaces(q, signal, 'autocomplete', fix);
  assert.equal(calls.at(-1).searchParams.get('location'), '10,70');
}
await searchPlaces('railway station', signal, 'textsearch', fix);
assert.equal(calls.at(-1).searchParams.get('radius'), '25000');
await searchPlaces('Northport Clinic', signal, 'textsearch', fix);
assert.equal(calls.at(-1).searchParams.has('location'), false);
assert.deepEqual(logs, []);
console.log('Offline place transport, privacy, quota, parsing, resolution and cancellation checks passed');
const beforeNearby = calls.length;
await assert.rejects(searchPlaces('Petrol pumps', signal, 'nearbysearch'), /recent location/);
assert.equal(calls.length, beforeNearby);
respond({ status: 'ok', predictions: [{ description: 'Fuel station', geometry }] });
const nearby = await searchPlaces('Petrol pumps', signal, 'nearbysearch', fix);
assert.equal(nearby[0].distanceKm, 0);
assert.equal(nearby[0].weak, false);
const near = calls.at(-1);
assert.equal(near.pathname, '/places/v1/nearbysearch');
assert.equal(near.searchParams.get('types'), 'gas_station');
assert.equal(near.searchParams.get('rankBy'), 'distance');
assert.equal(near.searchParams.get('withCentroid'), 'true');
assert.equal(near.searchParams.has('input'), false);
const { roadAtPin } = load('geocoding');
const snap = { originalIndex: 0, location: { latitude: 10, longitude: 70 } };
respond({ status: 'SUCCESS', snappedPoints: [snap], speedLimits: [{ originalIndex: 0, speedLimit: 60 }] });
assert.deepEqual(await roadAtPin(point, signal), { road: point, metres: 0, speed: 60 });
assert.equal(calls.at(-1).searchParams.get('snapStrategy'), 'nearestroad');
assert.equal(await roadAtPin({ ...point, lon: 71 }, signal), undefined);
respond({ status: 'PARTIAL', snappedPoints: [snap], speedLimits: [{ originalIndex: 1, speedLimit: 50 }] });
assert.equal((await roadAtPin(point, signal)).speed, undefined);
assert.equal(await roadAtPin(point, AbortSignal.abort()), undefined);
