// Exercise the screen's actual JSX callbacks with a manual hook and timer runner.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(readFileSync('src/app/search.tsx', 'utf8'), {
  fileName: 'search.tsx',
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const flush = () => new Promise(resolve => setImmediate(resolve));
const element = (type, props) => ({ type, ...props });
const requests = [], details = [], destinations = [], history = [], dismissed = [], links = [];
let granted = false, fixes = 0, mode = 'ola', picking = false;
const draft = [];

function mount() {
  const slots = [], timers = new Map(), cleanup = [];
  let index = 0, first = true, timerId = 0;
  function effect(run) {
    if (first) cleanup.push(run());
  }
  const mocks = {
    react: {
      useCallback: fn => fn, useEffect: effect,
      useState(value) {
        const key = index++;
        if (first) slots[key] = value;
        return [slots[key], next => { slots[key] = next; }];
      },
      useRef: value => slots[index++] ??= { current: value },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': {
      StyleSheet: { create: x => x }, Keyboard: { dismiss() {} }, Platform: { OS: 'android' },
      Linking: { canOpenURL: async () => true, openURL: async url => links.push(url) },
    },
    'react-native-safe-area-context': {}, '@expo/vector-icons': {},
    'expo-router': {
      useLocalSearchParams: () => picking ? { pickStop: '1' } : {},
      useFocusEffect: effect,
      router: { dismissTo: path => dismissed.push(path), canGoBack: () => true, back() {} },
    },
    'expo-location': {
      getForegroundPermissionsAsync: async () => ({ granted }),
      getLastKnownPositionAsync: async () => {
        fixes++;
        return { timestamp: Date.now(), coords: { latitude: 10, longitude: 70, accuracy: 20 } };
      },
    },
    '@/services/geocoding': {
      nearbyCategories: ['Petrol pumps'],
      freshOrigin: sample => sample,
      searchPlaces: (q, signal, source, fix, previous) => new Promise(resolve =>
        requests.push({ q, signal, source, fix, previous, resolve })),
      resolvePlace: (item, signal) => new Promise((resolve, reject) =>
        details.push({ item, signal, resolve, reject })),
    },
    '@/services/storage': {
      getSearchHistory: async () => [], getSavedPlaces: async () => [],
      pushSearchHistory: async place => history.push(place),
    },
    '@/state/navigation': { useNavigation: select => select({ setDestination: p => destinations.push(p) }) },
    '@/state/nav-source': { useNavSource: select => select({ mode }) },
    '@/state/planner': { usePlanner: { getState: () => ({ add: p => { draft.push(p); } }) } },
    '@/lib/log': {}, '@/components/Icon': {}, '@/components/PrimaryButton': {},
    '@/components/SectionLabel': {}, '@/theme': { colors: {}, fonts: {}, radius: {}, spacing: {} },
  };
  const exports = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(
    name => { assert.ok(name in mocks, name); return mocks[name]; }, exports,
    (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; }, id => timers.delete(id),
  );
  function find(predicate) {
    index = 0;
    const root = exports.default();
    first = false;
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (node && typeof node === 'object') return predicate(node) ? node : visit(node.children);
    }
    return visit(root);
  }
  const input = () => find(node => !!node.onChangeText);
  input();
  return {
    find, input, edit: text => input().onChangeText(text),
    async tick(ms) {
      for (const [id, timer] of timers) {
        timer.delay -= ms;
        if (timer.delay <= 0) { timers.delete(id); timer.fn(); }
      }
      await flush();
    },
    unmount: () => cleanup.forEach(fn => fn?.()),
  };
}

const screen = mount();
await flush();
assert.equal(fixes, 0, 'No GPS access when permission denied');
screen.edit('g');
screen.edit('gs');
await screen.tick(200);
screen.edit('gsfc');
await screen.tick(399);
assert.equal(requests.length, 0);
await screen.tick(1);
assert.equal(requests.length, 1);
assert.equal(requests[0].fix, undefined);
screen.edit('Riverdale University');
assert.ok(requests[0].signal.aborted);
await screen.tick(400);
const weak = { id: 'town', name: 'Riverdale Township', weak: true };
requests[1].resolve([weak]);
await flush();
requests[0].resolve([{ id: 'old', name: 'Late result' }]);
await flush();
assert.equal(screen.find(n => n.title === weak.name).accent, false);
assert.equal(screen.find(n => n.title === 'Late result'), undefined);
screen.edit(' Riverdale University ');
await screen.tick(400);
assert.equal(requests.length, 2);
const more = n => n.label?.startsWith('More results');
screen.find(more).onPress();
await screen.tick(0);
assert.equal(requests[2].source, 'textsearch');
assert.equal(requests[2].q, 'Riverdale University');
assert.deepEqual(requests[2].previous, [weak]);
const campus = { id: 'uni', providerId: 'uni', name: 'Riverdale University', displayName: 'Riverdale University' };
requests[2].resolve([campus, weak]);
await flush();
assert.equal(screen.find(more), undefined);
screen.input().onSubmitEditing();
await screen.tick(400);
assert.equal(requests.length, 3);
const select = () => screen.find(n => n.title === campus.name).onPress;
const tap = select();
tap();
tap();
assert.equal(details.length, 1);
details[0].reject(new Error('No verified pin'));
await flush();
assert.equal(destinations.length + history.length + dismissed.length, 0);
select()();
screen.edit('new query');
assert.ok(details[1].signal.aborted);
details[1].resolve({ lat: 10, lon: 70 });
await flush();
assert.equal(destinations.length + history.length + dismissed.length, 0);
screen.unmount();
await screen.tick(400);
assert.equal(requests.length, 3);

granted = true;
const nearby = mount();
await flush();
nearby.edit('rly stn');
await nearby.tick(400);
assert.equal(requests[3].fix.lat, 10);
granted = false;
nearby.edit('clinic');
await nearby.tick(400);
assert.equal(requests[4].fix, undefined, 'Revocation removes bias');
requests[4].resolve([]);
await flush();
nearby.find(n => n.label === 'Search with Photon').onPress();
await nearby.tick(0);
assert.equal(requests[5].source, 'photon');
assert.equal(requests[5].fix, undefined);
nearby.unmount();
assert.ok(requests[5].signal.aborted);

granted = true;
const point = { lat: 10, lon: 70 };
for (mode of ['ola', 'google-maps']) {
  const current = mount();
  await flush();
  assert.equal(current.find(n => !!n.onValueChange), undefined);
  current.edit(campus.name);
  await current.tick(400);
  assert.equal(requests.at(-1).fix.lat, 10);
  requests.at(-1).resolve([campus]);
  await flush();
  current.find(n => n.title === campus.name).onPress();
  details.at(-1).resolve(point);
  await flush();
  current.unmount();
}
assert.deepEqual(destinations, [{ name: campus.name, ...point }]);
assert.deepEqual(links, ['google.navigation:q=10,70']);
assert.deepEqual(dismissed, ['/(tabs)/ride', '/(tabs)/ride']);
assert.deepEqual(history, []);
mode = 'ola';
picking = true;
const picker = mount();
assert.equal(picker.find(n => n.title === 'Drop a pin on map'), undefined);
picker.edit(campus.name);
await picker.tick(400);
requests.at(-1).resolve([campus]);
await flush();
picker.find(n => n.title === campus.name).onPress();
details.at(-1).resolve(point);
await flush();
assert.deepEqual(draft, [{ name: campus.name, displayName: campus.displayName, ...point }]);
assert.equal(destinations.length, 1);
assert.equal(history.length, 0);
picker.unmount();
console.log('Search screen debounce, stale edits, privacy, enrichment and selection checks passed');
