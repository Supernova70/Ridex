// Exercise planner callbacks against the real draft store without GPS, keys or HTTP.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const element = (type, props) => ({ type, ...props });
const slots = [], destinations = [], calls = [], routes = [];
let index = 0, granted = false, finish, blur;
const mocks = {
  react: {
    useCallback: fn => fn,
    useRef: v => slots[index++] ??= { current: v },
    useState(v) {
      const key = index++;
      if (!(key in slots)) slots[key] = v;
      return [slots[key], next => { slots[key] = next; }];
    },
  },
  'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'fragment' },
  'react-native': { StyleSheet: { create: s => s } },
  'react-native-safe-area-context': {}, '@expo/vector-icons': {},
  'expo-router': {
    router: { dismissTo: path => routes.push(path) },
    useFocusEffect: fn => { blur = fn(); },
  },
  'expo-location': {
    getForegroundPermissionsAsync: async () => ({ granted }),
    getLastKnownPositionAsync: async () => ({ coords: { latitude: 20, longitude: 70 }, timestamp: Date.now() }),
  },
  '@/components/PrimaryButton': {}, '@/components/SectionLabel': {},
  '@/services/geocoding': { freshOrigin: x => x },
  '@/state/nav-source': { useNavSource: fn => fn({ mode: 'ola' }) },
  '@/state/navigation': { useNavigation: fn => fn({ setDestination: p => destinations.push(p) }) },
  '@/theme': { spacing: {}, radius: {}, colors: {}, typography: {} },
  '@/services/routing': {
    fetchMatrix: (origin, stops, signal) => new Promise(resolve => {
      calls.push({ origin, stops, signal });
      finish = resolve;
    }),
    optimizeStops: async () => [1, 0, 2],
  },
};

function load(fileName) {
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)(
    name => name === 'zustand' ? { create: initialize => initialize } : mocks[name], exports,
  );
  return exports;
}
mocks['@/services/place-ranking'] = load('src/services/place-ranking.ts');
const draft = load('src/state/planner.ts');
const state = draft.usePlanner(next => Object.assign(state, next), () => state);
mocks['@/state/planner'] = { ...draft, usePlanner: () => state };
const render = load('src/app/planner.tsx').default;
function find(label) {
  index = 0;
  function visit(node) {
    if (Array.isArray(node)) return node.map(visit).find(Boolean);
    if (node && typeof node === 'object') return node.label === label || node.accessibilityLabel === label ? node : visit(node.children);
  }
  return visit(render());
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const click = label => find(label).onPress();
const stops = Array.from({ length: 6 }, (_, i) => ({ name: 'Stop ' + i, lat: 10 + i, lon: 70 }));
assert.ok(state.add({ ...stops[0], lat: NaN }));
state.add(stops[0]);
assert.ok(state.add(stops[0]));
for (const stop of stops.slice(1, 5)) assert.equal(state.add(stop), undefined);
assert.ok(state.add(stops[5]));
assert.equal(find('+ Add a stop'), undefined);
click('Remove Stop 4');
click('Remove Stop 3');
await click('Compare travel times');
assert.equal(calls.length, 0);
granted = true;
const pending = click('Compare travel times');
click('Compare travel times');
await tick();
assert.equal(calls.length, 1);
assert.deepEqual(calls[0].stops, stops.slice(0, 3));
blur();
assert.ok(calls[0].signal.aborted);
finish([]);
await pending;
assert.equal(find('Refresh estimates'), undefined);
const next = click('Compare travel times');
await tick();
finish([{ distance: 3000, duration: 400 }, null, { distance: 40, duration: 60 }]);
await next;
await click('Optimize order · keep destination');
assert.deepEqual(state.stops, [stops[1], stops[0], stops[2]]);
click('Preview only Stop 0');
assert.deepEqual(destinations.pop(), stops[0]);
click('Move down Stop 1');
click('Preview all 3 stops');
assert.deepEqual(destinations.pop(), { ...stops[2], waypoints: stops.slice(0, 2) });
assert.deepEqual(routes, ['/(tabs)/ride', '/(tabs)/ride']);
click('Clear');
assert.equal(state.stops.length, 0);
console.log('Planner selection, limits, stale responses, comparison, ordering and ride handoff passed');
