// Offline tests of Ola routing contracts. No network, credentials or GPS required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const requests = [];
let response;
let credential = 'fixture';
const mocks = {
  '@/config/keys': { getOlaApiKey: () => credential },
  '@/lib/log': { log: { info() {}, warn() {}, error() {} } },
  '@/ble/nav-packet': { readRoundaboutExit() {} },
};
const api = {};
const { outputText } = ts.transpileModule(readFileSync('src/services/routing.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
new Function('exports', 'require', 'fetch', outputText)(api, name => mocks[name], async (url, options) => {
  const { host, pathname, searchParams } = new URL(url);
  requests.push({ host, pathname, searchParams, ...options });
  if (response instanceof Error) throw response;
  if (typeof response === 'number') return { ok: false, status: response };
  return { ok: true, json: async () => response };
});
const origin = { lat: 20, lon: 70 };
const stops = [1, 2, 3].map(i => ({ lat: 20 + i, lon: 70 + i }));
const cell = { distance: 900, duration: 180 };
response = { status: 'PARTIAL', rows: [{ elements: [
  { ...cell, status: 'OK' }, { status: 'INTERNAL_SERVER_ERROR' }, { ...cell, status: 'OK', duration: -1 },
] }] };
assert.deepEqual(await api.fetchMatrix(origin, stops), [cell, null, null]);
assert.equal(requests.length, 1);
assert.equal(requests[0].method, 'GET');
assert.equal(requests[0].pathname, '/routing/v1/distanceMatrix');
assert.equal(requests[0].searchParams.get('origins'), '20,70');
assert.equal(requests[0].searchParams.get('destinations'), '21,71|22,72|23,73');
await assert.rejects(api.fetchMatrix(origin, stops.slice(1)), /Incomplete/);

response = { status: 'OK', routes: [{ waypoint_order: [0, 2, 1, 3] }] };
assert.deepEqual(await api.optimizeStops(origin, stops), [1, 0, 2]);
const optimizer = requests.at(-1);
assert.equal(optimizer.method, 'POST');
assert.equal(optimizer.pathname, '/routing/v1/routeOptimizer');
assert.equal(optimizer.searchParams.get('locations'), '20,70|21,71|22,72|23,73');
assert.equal(optimizer.searchParams.get('destination'), 'last');
for (const invalid of [[0, 2, 1], [0, 3, 1, 2], [1, 0, 2, 3], [0, 1, 1, 3], [0, -1, 1, 3]]) {
  response.routes[0].waypoint_order = invalid;
  await assert.rejects(api.optimizeStops(origin, stops), /invalid stop order/);
}

const legs = stops.map(({ lat, lon }) => ({
  ...cell, steps: ['depart', 'arrive'].map(maneuver => ({
    maneuver, start_location: { lat, lng: lon },
  })),
}));
response = { status: 'OK', routes: [{ legs, overview_polyline: '??AAEE', travel_advisory: '0,2,10' }] };
const route = await api.fetchStopRoute(origin, stops);
assert.equal(route.distance, 2700);
assert.equal(route.duration, 540);
assert.equal(route.mode, 'bike');
assert.deepEqual(route.steps.map(step => step.maneuver), ['depart', 'depart', 'depart', 'arrive']);
assert.equal(route.traffic[0].level, 10);
assert.equal(requests.at(-1).searchParams.get('waypoints'), '21,71|22,72');
assert.equal(requests.at(-1).searchParams.get('destination'), '23,73');
legs.pop();
await assert.rejects(api.fetchStopRoute(origin, stops), /Incomplete/);
response = 429;
await assert.rejects(api.fetchMatrix(origin, stops), /limit reached/);
response = new Error('provider response with sensitive data');
await assert.rejects(api.fetchStopRoute(origin, stops), /^Error: Could not reach Ola Maps. Try again.$/);
assert.ok(requests.every(r => r.host === 'api.olamaps.io' && r.searchParams.get('mode') === 'bike'));

const before = requests.length;
const controller = new AbortController();
controller.abort();
await assert.rejects(api.fetchMatrix(origin, stops, controller.signal), /Cancelled/);
await assert.rejects(api.fetchMatrix(origin, [...stops, ...stops]), /five valid stops/);
await assert.rejects(api.fetchMatrix({ lat: NaN, lon: 1 }, stops), /valid stops/);
await assert.rejects(api.optimizeStops(origin, stops.slice(1)), /two stops/);
credential = '';
await assert.rejects(api.fetchStopRoute(origin, stops), /Settings/);
assert.equal(requests.length, before);
console.log('Ola bike matrix, optimization, multi-leg navigation and error checks passed');
