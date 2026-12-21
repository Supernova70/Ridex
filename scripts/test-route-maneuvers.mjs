// Offline: node --experimental-strip-types scripts/test-route-maneuvers.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createStore } from 'zustand/vanilla';
import * as nav from '../src/ble/nav-packet.ts';

const eta = new Date(2026, 0, 1, 8, 15);
const clear = '1B00000108A15M000';
function frame(maneuver, distance = 30, exit) {
  const { dir, uturn } = nav.directionForManeuver(maneuver, distance);
  return nav.buildNavString(dir, distance, eta, uturn, exit);
}

for (const input of [
  '', '  ', null, undefined, 'unknown', 'merge', 'merge-left', 'merge_slight_right',
  'on ramp left', 'off-ramp-right', 'ramp-straight', 'ramp-uturn', 'ferry', 'fork',
  'right fork', 'fork-right', 'fork-slight-right', 'keep right at the fork',
  'exit roundabout right', 'roundabout-turn-left', 'rotary-unknown', 'recalculating',
  'no U-turn', 'turn-left-then-u-turn', 'unknown-turn-right', 'bright', 'leftover',
]) {
  for (const distance of [30, 500]) {
    assert.deepEqual(nav.directionForManeuver(input, distance), { dir: 'C', uturn: false }, String(input));
    assert.equal(frame(input, distance, 2), clear, String(input));
  }
}

for (const [input, near, far] of [
  ['straight', 'g', 'G'], ['Continue straight', 'g', 'G'], ['depart', 'g', 'G'],
  [' turn_LEFT ', 'i', 'I'], ['end of road left', 'i', 'I'], ['continue-right', 'j', 'J'],
  ['Turn right', 'j', 'J'], ['Make a U-turn', 'p', 'p'], ['uturn-left', 'p', 'p'],
  ['turn-uturn', 'p', 'p'], ['fork slight left', 'z', 'z'],
]) {
  assert.equal(frame(input, 199)[1], near, input);
  assert.equal(frame(input, 200)[1], far, input);
}
for (const [input, dir] of [
  ['turn-sharp-right', 'p'], ['turn-slight-left', 'v'], ['keep-right', 'V'],
  ['arrive-left', 'B'], ['roundabout-right', 'roundabout'],
]) {
  assert.deepEqual(nav.directionForManeuver(input, 30), { dir, uturn: false });
  assert.equal(frame(input), clear);
}
assert.equal(frame('rotary-straight', 30, 3), '1u00030108A15M030');
assert.equal(frame('roundabout-left', 30, 4), clear);

// Exercise both provider parsers: neither may turn missing data into "straight".
const mocks = {
  '@/ble/nav-packet': nav,
  '@/config/keys': { getOlaApiKey: () => 'fixture' },
  '@/lib/log': { log: { info() {}, warn() {}, error() {} } },
};
const api = {};
const { outputText } = ts.transpileModule(readFileSync('src/services/routing.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const responses = [];
new Function('exports', 'require', 'fetch', outputText)(api, name => mocks[name], async () => ({
  ok: true, json: async () => responses.shift(),
}));
const route = steps => ({
  distance: 100, duration: 20, geometry: { coordinates: [[70, 20], [71, 21]] }, legs: [{ steps }],
});
const frames = steps => steps.map(step => frame(step.maneuver, 30, step.roundaboutExit));
responses.push({ status: 'OK', routes: [route([
  {}, { maneuver: 'merge-right' }, { maneuver: { modifier: 'left' } },
  { html_instructions: 'At the roundabout take <b>exit 2</b>' }, { maneuver: 'turn-left' },
].map(step => ({ ...step, start_location: { lat: 20, lng: 70 } })))] });
const [ola] = await api.fetchRoutes(20, 70, 21, 71);
assert.equal(ola.steps[0].instruction, 'Check route');
assert.deepEqual(frames(ola.steps), [clear, clear, clear, '1u00030108A15M020', '1i00030108A15M000']);

responses.push({ status: 'OK', routes: [] }, { routes: [route([
  {}, { type: 'turn', modifier: 'uturn' }, { type: 'off ramp', modifier: 'right' },
  { type: 'roundabout', modifier: 'left', exit: 1 }, { type: 'exit roundabout', modifier: 'left', exit: 1 },
].map(maneuver => ({ maneuver: { ...maneuver, location: [70, 20] } })))] });
const [osrm] = await api.fetchRoutes(20, 70, 21, 71);
assert.equal(osrm.steps[0].instruction, 'Check route');
assert.deepEqual(frames(osrm.steps), [clear, '1p00030108A15M000', clear, '1u00030108A15M010', clear]);

// Real navigation store + recorder, with simulated location fixes and no device.
function load(path, dependencies) {
  const { outputText } = ts.transpileModule(readFileSync(`src/${path}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, name => dependencies[name]);
  return exports;
}
const zustand = { create: createStore };
const telemetry = load('state/telemetry', { zustand });
const navigation = load('state/navigation', {
  ...mocks, zustand, '@/state/telemetry': telemetry, '@/services/routing': api,
});
const progress = load('services/route-progress', mocks);
const ride = load('state/ride', { ...mocks, zustand, '@/services/storage-rides': { async checkpointRide() {} } });
let callback;
const recorder = load('services/ride-recorder', {
  ...mocks, '@/state/navigation': navigation, '@/state/telemetry': telemetry,
  '@/state/ride': ride, '@/services/route-progress': progress,
  '@/platform/ride-location': {
    async startRideLocation(profile, handler) { callback = handler; }, async stopRideLocation() {},
  },
});

const store = navigation.useNavigation;
const clock = Date.now;
let now = clock();
Date.now = () => now;
const degree = 6371000 * Math.PI / 180;
const point = (north, east = 0) => [20 + north / degree, 70 + east / (degree * Math.cos(20 * Math.PI / 180))];
function step(maneuver, [lat, lon], distance, roundaboutExit) {
  return { maneuver, instruction: maneuver, lat, lon, distance, duration: distance ? 60 : 0, roundaboutExit };
}
async function start(route) {
  await recorder.stopRecorder();
  ride.useRide.getState().reset();
  ride.useRide.getState().startRide('ola');
  store.setState({ route });
  store.getState().startNavigation();
  await recorder.startRecorder();
  navigation.pushStepToTelemetry(navigation.getCurrentStep());
  store.getState().setSessionReady(true);
}
function fix([latitude, longitude], seconds = 1, accuracy = 5, timestamp) {
  now += seconds * 1000;
  return callback({ timestamp: timestamp ?? now, coords: { latitude, longitude, speed: 4, accuracy } });
}
function expectGuidance(dir, distance, exit) {
  const current = telemetry.useTelemetry.getState();
  assert.deepEqual([current.currentDirection, current.currentDistanceM, current.roundaboutExit], [dir, distance, exit]);
}
const steps = ['depart', 'turn-left', 'roundabout', 'depart', 'turn-right', 'arrive'].map((maneuver, i) =>
  step(maneuver, point([0, 900, 1700, 2400, 3000, 3500][i]), [900, 800, 700, 600, 500, 0][i], i === 2 ? 2 : undefined));
await start({ steps, coordinates: steps.map(s => [s.lat, s.lon]) });
expectGuidance('J', 900);
const etaAtStart = telemetry.useTelemetry.getState().currentEtaAtMs;
await fix(point(0));
await fix(point(789), 20);
expectGuidance('j', 111);
assert.equal(telemetry.useTelemetry.getState().currentEtaAtMs, etaAtStart);
await fix(point(900), 3);
expectGuidance('roundabout', 800, 2);
await fix(point(1589), 15);
expectGuidance('roundabout', 111, 2);
await fix(point(1700), 3);
expectGuidance('C', 700);
assert.equal(navigation.getCurrentStep().maneuver, 'via');
await fix(point(2400), 15);
expectGuidance('G', 600);
store.getState().advanceStep();
expectGuidance('C', 500);
await fix(point(3000), 15);
await fix(point(3500), 10);
expectGuidance('B', 0);
assert.equal(store.getState().status, 'active', 'Final step waits for manual session completion');
store.getState().advanceStep();
assert.equal(store.getState().status, 'arrived');
const noArrival = navigation.getGuidanceStep({ steps: [steps[1]] }, 0);
assert.equal(frame(noArrival.maneuver), clear, 'Do not repeat the last turn when no arrival step exists');

// A hairpin ends only 12 m from the start. Stay on the outbound road even
// when an otherwise plausible GPS fix lands on the return road one second later.
const curve = {
  coordinates: [point(0), point(100), point(100), point(100, 12), point(0, 12), point(0, 112)],
  steps: [step('depart', point(0), 212), step('turn-left', point(0, 12), 100), step('arrive', point(0, 112), 0)],
};
await start(curve);
await fix(point(0));
expectGuidance('J', 212);
await fix(point(0, 12));
expectGuidance('J', 212);
await fix(point(55));
expectGuidance('j', 157);
await fix(point(48));
expectGuidance('j', 157);
await fix(point(100));
expectGuidance('j', 112);
await fix(point(100, 12));
await fix(point(60, 12));
expectGuidance('j', 60);
await fix(point(0, 12));
expectGuidance('C', 100);
await fix(point(0, 112), 3, 90);
await fix(point(0, 112), 1, 30);
expectGuidance('C', 100);
await fix(point(0, 112));
expectGuidance('B', 0);

// Real ride-store rejection must suppress both advancement and distance updates.
const straight = {
  coordinates: [point(0), point(500)],
  steps: [step('depart', point(0), 100), step('turn-left', point(100), 50),
    step('turn-right', point(150), 350), step('arrive', point(500), 0)],
};
await start(straight);
await fix(point(10));
expectGuidance('j', 90);
const acceptedTime = now;
await fix(point(100), 1); // impossible jump
for (const timestamp of [NaN, Infinity, acceptedTime, acceptedTime - 1, now + 60000]) {
  await fix(point(100), 1, 5, timestamp);
}
for (const accuracy of [-1, NaN, 100]) await fix(point(100), 1, accuracy);
assert.equal(ride.useRide.getState().getGpsTrace().length, 1);
await fix(point(100, 70), 3); // accurate but off the road
expectGuidance('j', 90);
await fix(point(200), 3); // two turns between accepted projections
assert.equal(store.getState().currentStepIndex, 2);
expectGuidance('C', 300);
await fix(point(500, 20), 6);
assert.equal(store.getState().currentStepIndex, 2, 'Projection alone cannot declare arrival');
expectGuidance('C', 300);
await fix(point(500), 35, 5, now + 1000); // valid history, too old for live guidance
expectGuidance('C', 300);
await fix(point(500));
expectGuidance('B', 0);

// The second leg starts at a stop. No premature arrival or skipping the stop.
const legs = [[step('depart', point(0), 100), step('arrive', point(100), 0)],
  [step('turn-right', point(100), 400), step('arrive', point(500), 0)]];
responses.push({ status: 'OK', routes: [{
  ...route([]), geometry: { coordinates: straight.coordinates.map(([lat, lon]) => [lon, lat]) },
  legs: legs.map(leg => ({ steps: leg.map(s => ({ ...s, start_location: { lat: s.lat, lng: s.lon } })) })),
}] });
const multi = await api.fetchStopRoute(legs[0][0], [legs[0][1], legs[1][1]]);
await start(multi);
await fix(point(0));
await fix(point(150), 3);
assert.equal(store.getState().currentStepIndex, 0);
assert.equal(navigation.getCurrentStep().maneuver, 'via');
await fix(point(100), 2);
assert.equal(store.getState().currentStepIndex, 1);
expectGuidance('C', 400);
await fix(point(500), 10);
expectGuidance('B', 0);

// A manual skip past a missing anchor must recover on the next usable segment.
await start({ ...straight, steps: [steps[0], step('turn-left', point(100, 100), 50), ...straight.steps.slice(2)] });
await fix(point(100));
expectGuidance('J', 900);
store.getState().advanceStep();
store.getState().advanceStep();
await fix(point(200), 3);
expectGuidance('C', 300);

// No arrival maneuver supplied. Count down the final road without replaying the turn.
await start({ ...straight, steps: straight.steps.slice(0, -1) });
await fix(point(200));
expectGuidance('C', 300);
await fix(point(500), 8);
expectGuidance('C', 0);
assert.equal(store.getState().status, 'active');

// A long route is indexed once. A GPS update should inspect a local window only.
let reads = 0;
const many = new Proxy(Array.from({ length: 20001 }, (_, i) => point(i)), {
  get(target, key) { reads++; return target[key]; },
});
await start({ coordinates: many, steps: [step('depart', point(0), 20000), step('turn-right', point(20000), 0)] });
await fix(point(0));
reads = 0;
await fix(point(50), 5);
expectGuidance('G', 19950);
assert.ok(reads < 400, `Read ${reads} coordinates for a single fix`);
reads = 0;
await fix(point(1200), 20);
expectGuidance('G', 18800);
assert.ok(reads < 400, `Read ${reads} coordinates after a gap`);

await recorder.stopRecorder();
Date.now = clock;
console.log('Road distances, GPS rejection, missed maneuvers, stops and manual arrival passed');
