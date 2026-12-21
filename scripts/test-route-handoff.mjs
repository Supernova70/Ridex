// Offline camera and store contract tests. No location provider or renderer needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createStore } from 'zustand/vanilla';

function load(file, mocks = {}, fetchMock) {
  const { outputText } = ts.transpileModule(readFileSync('src/' + file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  new Function('require', 'exports', 'fetch', outputText)(name => {
    assert.ok(name in mocks, name);
    return mocks[name];
  }, exports, fetchMock);
  return exports;
}

const queries = [];
const { parseTraffic, fetchRoutes } = load('services/routing.ts', {
  '@/config/keys': { getOlaApiKey: () => 'fixture' },
  '@/lib/log': { log: { info() {}, warn() {}, error() {} } },
  '@/ble/nav-packet': { readRoundaboutExit() {} },
}, async url => {
  queries.push(new URL(url));
  return { ok: true, json: async () => ({ status: 'OK', routes: [
    { overview_polyline: '??AAEE', travel_advisory: '0,1,5 | 1,2,10' },
    { geometry: { coordinates: [[71, 21], [74, 23]] }, travel_advisory: '0,1,15' },
    { overview_polyline: '??AAEE', legs: [] },
  ].map(r => ({ distance: 100, duration: 20, legs: [{ steps: [{ start_location: { lat: 21, lng: 71 } }] }], ...r })) }) };
});
const plans = await fetchRoutes(21, 71, 24, 75);
assert.equal(plans.length, 2, 'Do not offer a route with no instructions');
assert.equal(queries.length, 1);
assert.equal(queries[0].searchParams.get('overview'), 'full');
assert.equal(queries[0].searchParams.get('traffic_metadata'), 'true');
assert.deepEqual(plans[0].traffic.map(s => s.level), [5, 10]);
assert.equal(plans[1].traffic, undefined, 'Never use encoded polyline indices on fallback geometry');
for (const malformed of [null, '', '0,1,8', '0,1,5|2,3,10', '0,1,0', '0,4,0',
  '0,2,0|1,3,5', '1,3,10', '0,3,25', '0,3,', '0,3,15|']) {
  assert.equal(parseTraffic(malformed, 4), undefined);
}
const traffic = parseTraffic('0,1,0 | 1,3,15', 4);
assert.deepEqual(traffic, [{ start: 0, end: 1, level: 0 }, { start: 1, end: 3, level: 15 }]);
const requests = [];
const { useNavigation } = load('state/navigation.ts', {
  zustand: { create(setup) {
    const store = createStore(setup);
    return Object.assign(selector => selector(store.getState()), store);
  } },
  '@/services/place-ranking': load('services/place-ranking.ts'),
  '@/services/routing': {
    fetchStopRoute: (...args) => new Promise((resolve, reject) => requests.push({ args, resolve, reject })),
    fetchRoutes: (...args) => new Promise(resolve => requests.push({ args, resolve })),
  },
  '@/lib/log': { log: { info() {}, warn() {} } },
  '@/ble/nav-packet': {},
  '@/state/telemetry': {},
});

const element = (type, props) => ({ type, ...props });
const { default: layer } = load('components/ride/RouteLayer.tsx', {
  '@/state/navigation': { useNavigation },
  '@/components/ride/traffic-legend': load('components/ride/traffic-legend.ts'),
  '@/lib/geojson': load('lib/geojson.ts'),
  '@/theme': { colors: {} },
  'react/jsx-runtime': { jsx: element, jsxs: element },
  react: { useEffect: run => run(), useMemo: run => run() },
  'react-native': { StyleSheet: { create: styles => styles } },
  '@expo/vector-icons': {},
  '@maplibre/maplibre-react-native': { Marker: 'marker' },
});

const moves = [];
const cameraRef = { current: {
  fitBounds: (...args) => moves.push(args),
  jumpTo: options => moves.push(options),
} };
const cameraPadding = { top: 146, bottom: 200, left: 32, right: 32 };
function pins(ready = true) {
  const tree = layer({ cameraRef, cameraPadding, ready });
  return tree?.children.filter(child => child?.type === 'marker').map(child => child.lngLat) ?? [];
}

const { setDestination, loadRoute, reset } = useNavigation.getState();
const first = { name: 'Station', lat: 0, lon: 73 };
const second = { name: 'Clinic', lat: 24, lon: 75 };
setDestination({ ...first, lon: 0 });
assert.deepEqual(pins(), []);
setDestination({ name: '__PIN_DROP__', lat: 0, lon: 0 });
assert.deepEqual(pins(), []);
setDestination({ ...first, pendingPin: true });
await loadRoute(21, 71);
assert.equal(requests.length, 0);
assert.deepEqual(pins(false), [[73, 0]]);
assert.equal(moves.length, 0);
setDestination(first);
const late = loadRoute(21, 71);
assert.deepEqual(pins(), [[73, 0]]);
assert.deepEqual(moves.at(-1), { center: [73, 0], zoom: 16, padding: cameraPadding });
setDestination(second);
const current = loadRoute(21, 71);
assert.deepEqual(requests[1].args, [21, 71, 24, 75]);
requests[1].resolve([]);
await current;
assert.deepEqual(pins(), [[75, 24]]);
requests[0].resolve([{ coordinates: [[21, 71], [0, 73]] }]);
await late;
assert.equal(useNavigation.getState().status, 'error');
const retry = loadRoute(21, 71);
requests[2].resolve([
  { coordinates: [[21, 71], [22, 72], [22, 73], [23, 74]], distance: 500, duration: 120, traffic },
  { coordinates: [[21, 71], [23, 74]], distance: 600, duration: 150 },
]);
await retry;
assert.deepEqual(pins(), [[71, 21], [75, 24]]);
assert.deepEqual(moves.at(-1), [[71, 21, 75, 24], { padding: cameraPadding }]);
const overlay = () => layer({ cameraRef, cameraPadding, ready: true }).children
  .find(child => child?.id === 'routeTrafficSource');
const features = overlay().data.features;
assert.deepEqual(features.map(f => f.geometry.coordinates),
  [[[71, 21], [72, 22]], [[72, 22], [73, 22], [74, 23]]]);
assert.notEqual(features[0].properties.color, features[1].properties.color);
useNavigation.getState().selectRoute(1);
assert.equal(overlay(), undefined);
useNavigation.getState().selectRoute(0);
useNavigation.getState().startNavigation();
assert.equal(overlay(), undefined);
reset();
assert.deepEqual(pins(), []);
setDestination({ ...second, waypoints: [first] });
const multi = loadRoute(21, 71);
assert.deepEqual(requests.at(-1).args[1].map(s => s.name), ['Station', 'Clinic']);
requests.at(-1).resolve({ coordinates: [[21, 71], [24, 75]], distance: 100, duration: 20 });
await multi;
pins();
assert.deepEqual(moves.at(-1)[0], [71, 0, 75, 24]);
const cancelled = loadRoute(21, 71);
reset();
assert.ok(requests.at(-1).args[2].aborted);
requests.at(-1).reject(new Error('Cancelled'));
await cancelled;
assert.equal(useNavigation.getState().status, 'idle');
console.log('Pin visibility, preview bounds, handoff and stale route regressions passed');
