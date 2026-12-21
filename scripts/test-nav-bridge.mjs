import assert from 'node:assert/strict';

import {
  decodeGoogleMapsNotification,
  extractDistanceM,
  extractEtaAtMs,
} from '../src/services/nav-bridge/parser.ts';

const NOW = new Date(2026, 10, 4, 17, 0, 0, 0).getTime();

function maneuver(notification) {
  const result = decodeGoogleMapsNotification({title: '170 m', ...notification}, NOW);
  assert.equal(result.ok, true, `Expected maneuver, received ${JSON.stringify(result)}`);
  return result.maneuver;
}

assert.equal(maneuver({ title: 'In 170 m', text: 'Turn left onto MG Road' }).dir, 'J');
assert.equal(maneuver({ title: '200 m', text: 'Turn right towards Station Road' }).dir, 'G');
assert.equal(maneuver({ title: 'In 50 m', text: 'Make a U-turn' }).dir, 'U');
assert.equal(maneuver({ text: 'Keep left to stay on NH 48' }).dir, 'v');
assert.equal(maneuver({ text: 'Keep left at the fork' }).dir, 'fork-left');
assert.equal(maneuver({ text: 'Keep right at the fork' }).dir, 'V');
assert.equal(maneuver({ text: 'Continue straight for 1 km' }).dir, 'I');
assert.equal(maneuver({ text: 'बाएँ मुड़ें' }).dir, 'J');
assert.equal(maneuver({ text: 'જમણે વળો' }).dir, 'G');
assert.equal(maneuver({ text: 'You have arrived at your destination' }).dir, 'B');

const mixed = maneuver({
  locale: 'en-IN', title: ' १70\u200e मीटर ', text: 'Turn\t left onto માર્ગ',
  subText: ' ૧2 min ', bigText: 'NH 48', summaryText: ' 10 km remaining ',
});
assert.equal(mixed.dir, 'J');
assert.equal(mixed.distanceM, 170);
assert.equal(mixed.etaAtMs, NOW + 12 * 60_000);
assert.equal(mixed.instruction, '१70 मीटर · Turn left onto માર્ગ · ૧2 min · NH 48 · 10 km remaining');

assert.equal(extractDistanceM('In 1.2 km'), 1200);
assert.equal(extractDistanceM('Continue for 500 m'), 500);
assert.equal(extractDistanceM('In 1 mi'), 1609);
assert.equal(extractDistanceM('In 300 ft'), 91);
assert.equal(extractDistanceM('No distance'), 0);

const eta = extractEtaAtMs('ETA 6:24 PM', NOW);
assert.ok(eta);
assert.equal(new Date(eta).getHours(), 18);
assert.equal(new Date(eta).getMinutes(), 24);

const durationEta = extractEtaAtMs('12 min remaining', NOW);
assert.equal(durationEta, NOW + 12 * 60_000);
for (const duration of ['१२ मिनट', '૧૨ મિનિટ']) {
  assert.equal(extractEtaAtMs(duration, NOW), NOW + 12 * 60_000);
}
assert.equal(extractEtaAtMs('12 मिनटextra', NOW), undefined);

assert.deepEqual(decodeGoogleMapsNotification({}, NOW), { ok: false, reason: 'empty' });
assert.deepEqual(
  decodeGoogleMapsNotification({ title: '170 m', text: 'L&T Service Road' }, NOW),
  { ok: false, reason: 'unrecognized' },
);

const bounded = maneuver({ text: `turn left ${'x'.repeat(5000)}` });
assert.ok(bounded.instruction.length <= 2048);

console.log('Google Maps bridge parser: all assertions passed');

assert.equal(extractDistanceM('170 m · 12 km remaining'), 170);
assert.equal(extractDistanceM('1,2 km'), 1200);
assert.equal(extractDistanceM('૧,૨ km'), 1200);
assert.equal(extractDistanceM('1,200 m'), 1200);

assert.equal(decodeGoogleMapsNotification({text: 'At the roundabout take exit 3'}, NOW).ok, false);
assert.equal(decodeGoogleMapsNotification({title:'30 m', text: 'At the roundabout take exit 4'}, NOW).ok, false);
assert.equal(maneuver({ title: '30 m', text: 'At the roundabout, take the 2nd exit' }).roundaboutExit, 2);

// A labelled icon takes priority over text, independent of instruction language.
const { ICON_HASHES } = await import('../src/services/nav-bridge/icon-hashes.ts');
ICON_HASHES.set('0123456789abcdef', 'J');
try {
  assert.equal(maneuver({ title: '170 m', text: 'Tournez à droite', iconHash: '0123456789abcdef' }).dir, 'J');
  assert.equal(maneuver({ title: '170 m', text: '右折', iconHash: '0123456789abcdef' }).source, 'icon');
} finally {
  ICON_HASHES.delete('0123456789abcdef');
}

// Rerouting status wins over a retained, otherwise valid arrow and distance.
ICON_HASHES.set('0123456789abcdef', 'J');
try {
  for (const status of ['Rerouting...', 'Recalculating route…', 'Finding the best route']) {
    assert.equal(decodeGoogleMapsNotification({title:'170 m',text:status,iconHash:'0123456789abcdef'},NOW).reason,'rerouting');
  }
} finally { ICON_HASHES.delete('0123456789abcdef'); }
for (const text of ['Towards Left Road', 'Continue Cafe', 'Road to turn left', 'Turnabout Street']) {
  assert.equal(decodeGoogleMapsNotification({title:'170 m',text},NOW).ok,false,text);
}
assert.equal(maneuver({text:'Turn right onto Sharp Left Road'}).dir,'G');
assert.equal(maneuver({text:'Turn slightly left onto Right Road'}).dir,'v');
assert.equal(maneuver({text:'Turn sharply right onto Left Road'}).dir,'p');
for (const [title, text] of [['Turn left', 'Turn right'], ['Turn left', 'જમણે વળો'], ['बाएँ मुड़ें', 'Turn right']]) {
  assert.deepEqual(decodeGoogleMapsNotification({ title, text, bigText: '170 m' }, NOW),
    { ok: false, reason: 'unrecognized' });
}
assert.equal(decodeGoogleMapsNotification({title:'Turn left',text:'NH 5 km Road',bigText:'12 km remaining'},NOW).reason,'missing-distance');
assert.equal(decodeGoogleMapsNotification({title:'12 km remaining',text:'Turn left'},NOW).reason,'missing-distance');
assert.equal(maneuver({title:'0 m',text:'Turn left'}).distanceM,0);
for (const [title, text] of [
  ['170 m, Turn left', 'જમણે વળો'],
  ['170 m, Turn left', '170 m, Turn right'],
  ['170 m', '900 m, Turn right'],
  ['In 170 m, at the roundabout take exit 2', 'Turn left'],
  ['Turn left', '१७० मीटर — दाएँ मुड़ें'],
  ['170 m, Turn right', 'At the roundabout take exit 4'],
]) {
  for (const iconMask of [undefined, '1234'.repeat(144)]) {
    assert.equal(decodeGoogleMapsNotification({ title, text, iconMask }, NOW).ok, false, title);
  }
}
assert.equal(maneuver({title:'170 m, Turn left',text:'બાજુનો માર્ગ'}).dir, 'J');
assert.equal(maneuver({text:'Turn left'}).etaAtMs,undefined,'Missing ETA must stay unknown');
assert.equal(maneuver({title:'',text:'You have arrived at your destination'}).dir,'B');
console.log('Reroute precedence, road-name isolation, zero distance and missing ETA passed');
