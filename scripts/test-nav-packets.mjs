import assert from 'node:assert/strict';
import { buildNavString, buildNavPacket, buildRawNavString, directionForManeuver, kilometreField, validateDiagnosticString } from '../src/ble/nav-packet.ts';
import { baselinePayload, DIRECTION_CLEAR_PACKET, DIRECTION_TEST_GROUPS, DIRECTION_TRIALS, directionTestPayload } from '../src/ble/direction-diagnostics.ts';
import { decodeGoogleMapsNotification } from '../src/services/nav-bridge/parser.ts';

const eta = new Date(2026, 11, 11, 20, 36);
// Independently observed bike results, including both app near/far identifiers.
for (const [semantic, wire] of [['i','g'],['I','g'],['j','i'],['J','i'],['g','j'],['G','j'],['u','p'],['U','p']]) {
  assert.equal(buildNavString(semantic, 30, eta), `1${wire}00030108P36M000`);
  const farWire = wire === 'p' ? wire : wire.toUpperCase();
  assert.equal(buildNavString(semantic, 199, eta)[1], wire);
  assert.equal(buildNavString(semantic, 200, eta)[1], farWire);
  assert.equal(buildNavString(semantic, 1500, eta), `1${farWire}01500108P36M000`);
}
assert.equal(buildNavString('U', 30, eta, true), '1p00030108P36M000');
for (const instruction of ['roundabout', 'roundabout-left', 'exit-roundabout-right', 'rotary-straight']) {
  const mapped = directionForManeuver(instruction, 30);
  assert.equal(buildNavString(mapped.dir,30,eta,mapped.uturn), '1B00000108P36M000');
}
for (const unsupported of ['p','v','V','z','Z','C','B']) {
  assert.equal(buildNavString(unsupported, 30, eta), '1B00000108P36M000');
}
for (const [instruction, wire] of [['Turn left','i'],['Turn right','j'],['Continue straight','g'],['Make a U-turn','p']]) {
  const decoded = decodeGoogleMapsNotification({title:'30 m',text:instruction}, eta.getTime());
  assert.equal(decoded.ok, true);
  assert.equal(buildNavString(decoded.maneuver.dir,30,eta,decoded.maneuver.isUturn)[1], wire);
  const mapped = directionForManeuver(instruction, 500);
  assert.equal(buildNavString(mapped.dir,500,eta,mapped.uturn)[1],wire === 'p' ? wire : wire.toUpperCase());
}
const fork = directionForManeuver('fork-slight-left', 30);
assert.equal(buildNavString(fork.dir, 30, eta, fork.uturn), '1z00030108P36M000');
assert.equal(buildNavString(directionForManeuver('fork-slight-right', 30).dir, 30, eta), '1B00000108P36M000');
for (const exit of [1, 2, 3]) {
  const mapped = directionForManeuver('roundabout-left', 30);
  assert.equal(buildNavString(mapped.dir, 30, eta, mapped.uturn, exit), `1u00030108P36M0${exit}0`);
  const decoded = decodeGoogleMapsNotification({ title: '30 m', text: `At the roundabout take exit ${exit}` });
  assert.equal(decoded.ok, true);
  const maneuver = decoded.maneuver;
  assert.equal(buildNavString(maneuver.dir, maneuver.distanceM, eta, maneuver.isUturn, maneuver.roundaboutExit), `1u00030108P36M0${exit}0`);
}
for (const exit of [undefined, 0, 4, 1.5, 10]) {
  assert.equal(buildNavString('roundabout', 30, eta, false, exit), '1B00000108P36M000');
}
const longDistance = decodeGoogleMapsNotification({ title: '1.5 km', text: 'Continue straight', locale: 'en-IN' });
assert.equal(longDistance.maneuver.distanceM, 1500);
assert.equal(buildNavString(longDistance.maneuver.dir, longDistance.maneuver.distanceM, eta), '1G01500108P36M000');
assert.equal(buildNavString('i', 0, eta), '1g00000108P36M000');
const bytes = buildNavPacket('J',30,eta);
assert.equal(bytes.length,19);
assert.equal(bytes[0],10); assert.equal(bytes.at(-1),10);
assert.equal(String.fromCharCode(...bytes.slice(1,-1)),'1i00030108P36M000');
for (const [hour, expected] of [[0,'12A07'],[12,'12P07'],[20,'08P07']]) {
  assert.ok(buildNavString('I',1000,new Date(2026,11,11,hour,7)).includes(`010001${expected}M000`));
}
assert.equal(buildRawNavString('u',30,eta,'020'),'1u00030108P36M020');
assert.equal(buildRawNavString('V',30,eta),'1V00030108P36M000');
assert.throws(()=>buildRawNavString('\n',30,eta));
assert.throws(()=>buildRawNavString('g',30,eta,'20'));
assert.equal(validateDiagnosticString(' 1g00030108P37M000\n'),'1g00030108P37M000');
assert.equal(validateDiagnosticString('1e00030108P37M000'), '1e00030108P37M000');
assert.equal(validateDiagnosticString('1g01500108P37K000'), '1g01500108P37K000');
const diagnosticLetters = DIRECTION_TEST_GROUPS.flatMap(group => group.pairs.map(({ code }) => code));
assert.equal(diagnosticLetters.sort().join(''), 'abcdefghijklmnopqrstuvwxyz');
for (const lower of diagnosticLetters) {
  for (const suffix of ['000', '001', '010', '020', '030', '040', '100']) {
    const upper = lower.toUpperCase();
    assert.equal(directionTestPayload(lower, suffix), `1${lower}00030108P37M${suffix}`);
    assert.equal(directionTestPayload(upper, suffix), `1${upper}00030108P37M${suffix}`);
  }
}
assert.equal(DIRECTION_CLEAR_PACKET, '1B00000108P37M000');
assert.equal(baselinePayload({ direction: 'g', rawSuffix: '000', distanceM: 1500, etaHour: 0 }), '1g01500112A07M000');
assert.equal(baselinePayload({ direction: 'i', distanceM: 200, etaHour: 12 }), '1G00200112P07M000');
const trials = DIRECTION_TRIALS.flatMap(group => group.tests);
assert.equal(new Set(trials.map(t => t.id)).size, 32);
assert.equal(new Set(trials.map(t => t.payload)).size, trials.length);
for (const { id, payload, compare } of trials) {
  assert.equal(validateDiagnosticString(payload), payload, id);
  if (!id.startsWith('K')) assert.match(payload, /^1[a-zA-Z]\d{5}108P37M\d{3}$/, id);
  assert.notEqual(payload, DIRECTION_CLEAR_PACKET, id);
  if (compare) {
    assert.equal(validateDiagnosticString(compare), compare);
    const differences = [[1, 2], [2, 8], [8, 14], [14, 17]].filter(([start, end]) =>
      payload.slice(start, end) !== compare.slice(start, end));
    assert.equal(differences.length, 1, `${id}: vary only one field`);
  }
}
const guided = Object.fromEntries(trials.map(t => [t.id, t.payload]));
assert.equal(guided.O002, '1B00030108P37M000'); // positive B is not the clear
assert.equal(guided.O031, '1i00030108P37M001');
assert.equal(guided.T12, '1U00500108P37M020');
assert.equal(guided.K01, '1G00001k08P37M000');
assert.equal(guided.K02, '1G001.5k08P37M000');
assert.equal(trials.find(t => t.id === 'K01').compare, '1G01000108P37M000');
assert.equal(trials.find(t => t.id === 'K02').compare, '1G01500108P37M000');
for (let m = 1000; m <= 10000; m += 100) {
  const field = kilometreField(m);
  assert.equal(Number(field.slice(0, 5)) * 1000, m);
  assert.equal(validateDiagnosticString(`1G${field}08P37M000`).length, 17);
}
for (const distance of [NaN, Infinity, -1, 999, 1001, 1050, 10100]) assert.throws(() => kilometreField(distance));
for (const unverified of ['1G00001k08P37K000', '1G001.0k08P37M000', '1G001.5108P37M000', '1G00000k08P37M000', '1G00000100P00M000']) {
  assert.throws(() => validateDiagnosticString(unverified));
}
assert.throws(() => directionTestPayload('ii'));
assert.throws(() => directionTestPayload('i', '20'));
assert.throws(() => validateDiagnosticString('1g01500108P37X000'));
for (const invalid of ['1g00030100P37M000','1g00030113P37M000','1g00030108P60M000','1g00030108X37M000','1g00030108P37M00','1g00030108P37M000\n1B00000108P37M000']) {
  assert.throws(()=>validateDiagnosticString(invalid));
}
console.log('BLE wire mapping, navigation sources, framing, distance, ETA and raw diagnostics passed');
