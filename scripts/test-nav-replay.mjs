import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { buildNavPacket, directionForManeuver } from '../src/ble/nav-packet.ts';
import { decodeGoogleMapsNotification } from '../src/services/nav-bridge/parser.ts';

// Synthetic observations and a fixed local clock, matching the cluster's local ETA.
const now = new Date(2026, 0, 15, 20, 0).getTime();

function replay(name, title, distanceM, payload, {
  text = 'Turn left', maneuver = 'turn-left', minute = 36, exit, rejected = false,
} = {}) {
  const expected = [...Buffer.from(`\n${payload}\n`, 'ascii')];
  const eta = now + minute * 60_000;
  const result = decodeGoogleMapsNotification({
    title, text, subText: `ETA 8:${minute} PM`, locale: 'en-IN',
  }, now);

  if (rejected) {
    // The bridge rejects unsupported exits; only the route path encodes a clear here.
    assert.deepEqual(result, { ok: false, reason: 'unrecognized' }, `${name}: bridge must abstain`);
  } else {
    assert.equal(result.ok, true, `${name}: bridge rejected (${result.reason})`);
    const m = result.maneuver;
    assert.equal(m.etaAtMs, eta, `${name}: parsed ETA`);
    assert.equal(m.roundaboutExit, exit, `${name}: parsed exit`);
    assert.deepEqual(buildNavPacket(m.dir, m.distanceM, m.etaAtMs, m.isUturn, m.roundaboutExit),
      expected, `${name}: bridge frame`);
  }

  const { dir, uturn } = directionForManeuver(maneuver, distanceM);
  assert.deepEqual(buildNavPacket(dir, distanceM, eta, uturn, exit), expected, `${name}: route frame`);
}

replay('approach', '1.5 km', 1500, '1I01500108P36M000');
replay('whole kilometre', '1 km', 1000, '1I01000108P36M000');
replay('switch to metres', '950 m', 950, '1I00950108P36M000');
replay('above threshold', '210 m', 210, '1I00210108P36M000');
replay('still far at threshold', '200 m', 200, '1I00200108P36M000');
replay('near', '190 m', 190, '1i00190108P36M000');
replay('repeat near', '190 m', 190, '1i00190108P36M000');
replay('distance corrected back above threshold', '210 m', 210, '1I00210108P36M000');
replay('ETA only', '210 m', 210, '1I00210108P37M000', { minute: 37 });
replay('turn corrected at same distance', '210 m', 210, '1J00210108P37M000', {
  text: 'Turn right', maneuver: 'turn-right', minute: 37,
});

for (const [exit, payload] of [
  [1, '1u00030108P37M010'],
  [2, '1u00030108P37M020'],
  [3, '1u00030108P37M030'],
  [4, '1B00000108P37M000'],
]) {
  replay(`roundabout exit ${exit}`, '30 m', 30, payload, {
    text: `At the roundabout take exit ${exit}`, maneuver: 'roundabout-left',
    minute: 37, exit, rejected: exit === 4,
  });
}
replay('U-turn without an exit suffix', '30 m', 30, '1p00030108P37M000', {
  text: 'Make a U-turn', maneuver: 'uturn', minute: 37,
});
