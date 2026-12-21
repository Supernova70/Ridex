import { buildNavString, buildRawNavString, kilometreField, validateDiagnosticString } from './nav-packet.ts';
import type { DirectionChar } from './types';

// Parked-bike diagnostics only. None of these entries adds a production mapping.
const OBSERVED_PAIRS = [
  ['g', 'Straight'], ['i', 'Left turn'], ['j', 'Right turn'],
  ['p', 'U-turn (lowercase tested)'], ['z', 'Left fork (lowercase tested)'],
  ['u', 'Roundabout family — compare suffixes below'],
  ['v', 'Loop symbol — maneuver unknown'], ['x', 'Captured — maneuver unknown'],
  ['e', 'Lowercase captured — maneuver unknown'],
  ['b', 'Uppercase at 0 m clears guidance'], ['c', 'Existing diagnostic — unverified'],
] as const;

export function directionTestPayload(code: string, suffix = '000', clear = false): string {
  if (!/^[A-Za-z]$/.test(code) || !/^\d{3}$/.test(suffix)) {
    throw new Error('Use one ASCII direction letter and a three-digit suffix');
  }
  return validateDiagnosticString(`1${code}${clear ? '00000' : '00030'}108P37M${suffix}`);
}

export const DIRECTION_CLEAR_PACKET = directionTestPayload('B', '000', true);

export function baselinePayload({ direction, distanceM, isUturn, rawSuffix, etaHour }: {
  direction: DirectionChar; distanceM: number; isUturn?: boolean; rawSuffix?: string; etaHour?: number;
}) {
  const eta = new Date(Date.now() + 10 * 60_000);
  if (etaHour !== undefined) eta.setHours(etaHour, 7, 0, 0);
  return rawSuffix === undefined
    ? buildNavString(direction, distanceM, eta, isUturn)
    : buildRawNavString(direction, distanceM, eta, rawSuffix);
}

// The worksheet compares one variable at a time. The ID stays stable if tests move.
function trial(id: string, code: string, observe: string, suffix = '000', metres = 30, compare?: string) {
  const payload = validateDiagnosticString(`1${code}${String(metres).padStart(5, '0')}108P37M${suffix}`);
  return { id, code, suffix, metres, observe, payload, compare };
}

const raw = directionTestPayload;
function kilometreTrial(id: string, metres: number) {
  const payload = validateDiagnosticString(`1G${kilometreField(metres)}08P37M000`);
  const compare = validateDiagnosticString(`1G${String(metres).padStart(5, '0')}108P37M000`);
  return { id, code: 'G', suffix: '000', metres, payload, compare,
    observe: 'Experimental km input. Check the decimal point, number, unit and arrow. Record the exact display.' };
}
export const DIRECTION_TRIALS = [
  {
    title: 'Priority',
    tests: [
      trial('O008', 'G', 'Compare with g. Does the straight arrow change shape or stop blinking?', '000', 30, raw('g')),
      trial('O016', 'J', 'Compare with j. Check right arrow shape and blink.', '000', 30, raw('j')),
      trial('O026', 'Z', 'Compare with z. Which branch lights up?', '000', 30, raw('z')),
      trial('O031', 'i', 'Does 001 add a digit or change the left arrow?', '001', 30, raw('i')),
      trial('T02', 'U', 'Compare against lowercase u. Record loop direction and any digit.', '000', 30, raw('u')),
      trial('O018', 'U', 'Compare with u 010. Record arrowhead, digit and blink.', '010', 30, raw('u', '010')),
      trial('O021', 'U', 'Compare with u 020. Distinguish a loop from a U-turn.', '020', 30, raw('u', '020')),
      trial('T03', 'U', 'Compare with u 030. Does the digit stay the same?', '030', 30, raw('u', '030')),
      trial('O029', 'g', 'Does 020 change the straight arrow or add a digit?', '020', 30, raw('g')),
      trial('O010', 'G', 'Compare G with and without 020. Record shape and digit.', '020', 30, raw('G')),
      trial('O038', 'x', 'Unknown symbol. Record its shape and which way it points.'),
      trial('O025', 'X', 'Compare with x. Record any change in shape or blink.', '000', 30, raw('x')),
      trial('O002', 'B', 'Positive B is experimental. Does it clear, show a symbol or leave the previous arrow?'),
      trial('T01', 'C', 'Record any symbol, text and duration. If rerouting appears, clear and repeat.'),
    ],
  },
  {
    title: 'Follow-up',
    tests: [
      trial('O017', 'P', 'Compare with p. Record the arrowhead and blink.', '000', 30, raw('p')),
      trial('O037', 'v', 'Record the loop shape, branch and blink.'),
      trial('O022', 'V', 'Compare against v. Does only the blink change?', '000', 30, raw('v')),
      trial('T04', 'u', 'Is there a digit 4, another symbol or no change?', '040', 30, raw('u', '030')),
      trial('T05', 'e', 'Record any shape or message. Meaning unknown.'),
      trial('T06', 'g', 'Start the distance comparison. Record blink and unit.', '000', 199),
      trial('T07', 'g', 'Compare with 199 m using the same lowercase g.', '000', 200),
      trial('T08', 'G', 'Compare with lowercase g at the same 200 m.', '000', 200),
      trial('T09', 'G', 'Compare with G at 200 m. Record blink and unit.', '000', 500),
      trial('T10', 'g', 'Record the displayed value and unit below 1 km.', '000', 999),
      trial('T11', 'g', 'Metre input. Does the displayed unit change?', '000', 1000),
      trial('T12', 'U', 'Compare with U 020 at 30 m. Check loop vs U-turn.', '020', 500, raw('U', '020')),
    ],
  },
  {
    title: 'Optional',
    tests: [
      trial('O027', 'f', 'Unverified. Record any shape without assuming a turn.'),
      trial('O005', 'F', 'Compare with f. Record arrow shape and blink.', '000', 30, raw('f')),
      trial('T13', 'v', 'If v shows a loop, does 020 add a digit?', '020', 30, raw('v')),
      trial('T14', 'V', 'If V shows a loop, does 020 add a digit?', '020', 30, raw('V')),
    ],
  },
  {
    title: 'Km tests',
    tests: [kilometreTrial('K01', 1000), kilometreTrial('K02', 1500)],
  },
];

export const DIRECTION_TEST_GROUPS = [
  {
    title: 'START HERE',
    help: 'Known symbols and candidates from earlier tests or captures. A label is not confirmation of both cases.',
    pairs: OBSERVED_PAIRS.map(([code, note]) => ({ code, note })),
  },
  {
    title: 'OTHER LETTERS · UNVERIFIED',
    help: 'These are diagnostic candidates, not supported navigation arrows.',
    pairs: Array.from('abcdefghijklmnopqrstuvwxyz')
      .filter(code => !OBSERVED_PAIRS.some(([observed]) => observed === code))
      .map(code => ({ code, note: 'Unverified' })),
  },
];
