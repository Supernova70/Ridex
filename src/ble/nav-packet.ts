import type { DirectionChar } from './types';

/**
 * Captures originally looked like speed because values such as 00300 were
 * divided by ten. The successful nRF test proves this field is distance:
 * 00500 rendered as "DIST 500 m" on the cluster.
 */
const NEAR_MANEUVER_THRESHOLD_M = 200;

export type EtaInput = Date | number;

/** Accept only complete navigation frames, without surrounding LF bytes. */
export function validateDiagnosticString(input: string): string {
  const payload = input.trim();
  const match = /^1([iIjJgGuUpPvVzZCB])(\d{5})1(\d{2})([AP])(\d{2})M(\d{3})$/.exec(payload);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 12 || Number(match[5]) > 59) {
    throw new Error('Use a 17-character ASCII nav packet, e.g. 1g00030108P37M000. Hour must be 01–12 and minute 00–59. Do not paste hex.');
  }
  return payload;
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function formatEta(eta: EtaInput): { hour: string; period: 'A' | 'P'; minute: string } {
  const date = eta instanceof Date ? eta : new Date(eta);
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const hour24 = validDate.getHours();
  const hour12 = hour24 % 12 || 12;

  return {
    hour: String(hour12).padStart(2, '0'),
    period: hour24 >= 12 ? 'P' : 'A',
    minute: String(validDate.getMinutes()).padStart(2, '0'),
  };
}

export function buildNavString(
  direction: DirectionChar,
  distanceM: number,
  eta: EtaInput,
  isUturn = false,
): string {
  // DirectionChar is the app's legacy maneuver vocabulary, NOT a wire code.
  // Parked-bike tests: i=left, j=right, g=straight, p=U-turn.
  // Only tested lowercase variants are emitted, at every distance. Case and
  // roundabout suffix semantics remain unverified.
  const wire = isUturn || direction === 'u' || direction === 'U' ? 'p'
    : direction === 'i' || direction === 'I' ? 'g'
    : direction === 'j' || direction === 'J' ? 'i'
    : direction === 'g' || direction === 'G' ? 'j'
    : 'B';
  // Unsupported maneuvers clear guidance; never send a guessed arrow.
  return buildRawNavString(wire, wire === 'B' ? 0 : distanceM, eta, '000');
}

/** Diagnostic-only wire encoder. Never use raw codes for normal navigation. */
export function buildRawNavString(
  direction: string,
  distanceM: number,
  eta: EtaInput,
  suffix = '000',
): string {
  if (!/^[iIjJgGuUpPvVzZCB]$/.test(direction) || !/^\d{3}$/.test(suffix)) {
    throw new Error('Invalid diagnostic direction or suffix');
  }
  const distanceStr = String(clampInteger(distanceM, 0, 99999)).padStart(5, '0');
  const { hour, period, minute } = formatEta(eta);

  return `1${direction}${distanceStr}1${hour}${period}${minute}M${suffix}`;
}

export function buildNavPacket(
  direction: DirectionChar,
  distanceM: number,
  eta: EtaInput,
  isUturn = false,
): number[] {
  const navString = buildNavString(direction, distanceM, eta, isUturn);
  const bytes: number[] = [0x0a];
  for (let i = 0; i < navString.length; i++) {
    bytes.push(navString.charCodeAt(i));
  }
  bytes.push(0x0a);
  return bytes;
}

export function directionForManeuver(
  maneuver: string,
  distanceM: number,
): { dir: DirectionChar; uturn: boolean } {
  const near = distanceM < NEAR_MANEUVER_THRESHOLD_M;
  const normalized = maneuver.toLowerCase().replace(/[\s_]+/g, '-');

  // Routing providers may include an exit-side modifier. Do not interpret that
  // as a verified left/right arrow until roundabout fields have been decoded.
  if (normalized.includes('roundabout') || normalized.includes('rotary')) {
    return { dir: 'C', uturn: false };
  }
  if (normalized.includes('recalculat')) return { dir: 'C', uturn: false };
  if (normalized.includes('arriv') || normalized.includes('waypoint')) {
    return { dir: 'B', uturn: false };
  }
  if (normalized.includes('uturn') || normalized.includes('u-turn')) {
    return { dir: near ? 'u' : 'U', uturn: true };
  }
  if (normalized.includes('sharp')) return { dir: 'p', uturn: false };
  if (normalized.includes('slight-left') || normalized.includes('keep-left')) {
    return { dir: 'v', uturn: false };
  }
  if (normalized.includes('slight-right') || normalized.includes('keep-right')) {
    return { dir: 'V', uturn: false };
  }
  if (normalized.includes('left')) return { dir: near ? 'j' : 'J', uturn: false };
  if (normalized.includes('right')) return { dir: near ? 'g' : 'G', uturn: false };

  return { dir: near ? 'i' : 'I', uturn: false };
}

export function buildUserPacket(name: string): number[] {
  const safeName = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 16);
  if (!safeName) {
    throw new Error('User packet name must contain at least one ASCII letter or digit');
  }
  const prefixes = ['314', '324', '334', '343', '344'];
  const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
  const payload = prefix + safeName;
  const bytes: number[] = [0x0a];
  for (let i = 0; i < payload.length; i++) {
    bytes.push(payload.charCodeAt(i));
  }
  bytes.push(0x0a);
  return bytes;
}
