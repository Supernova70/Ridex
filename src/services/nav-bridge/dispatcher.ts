/**
 * dispatcher.ts — Receives parsed maneuvers and pushes them to the cluster.
 *
 * Called by listener.ts on every relevant Google Maps notification.
 * Does TWO things:
 *   1. Updates useTelemetry (the BLE loop reads from here at its cadence)
 *   2. Fires ONE immediate writeNavPacket() — eliminates the 0–800ms loop tail latency
 *      so the cluster arrow updates in ~150 ms instead of up to ~1 s.
 *
 * Architecture rule: no react/react-native imports.
 */

import { log } from '@/lib/log';
import { isLoopRunning, sendNavFrameNow, startNavLoop, stopNavLoop } from '@/ble/loop';
import type { DirectionChar } from '@/ble/types';
import { useConnection } from '@/state/connection';
import { useTelemetry } from '@/state/telemetry';
import type { ParsedManeuver } from './parser';

const TAG = 'NavBridge';
const NEAR_MANEUVER_THRESHOLD_M = 200;
export const MANEUVER_FRESH_MS = 90_000;

// ─── Dispatch de-dupe ─────────────────────────────────────────────────────────
let lastFrame = '';
let dispatchGeneration = 0;
let arrivalStopTimer: ReturnType<typeof setTimeout> | null = null;

function shouldDispatch(next: ParsedManeuver): boolean {
  const frame = `${applyDistanceVariant(next.dir, next.distanceM)}:${next.distanceM}:${Math.floor((next.etaAtMs ?? 0) / 60_000)}:${next.isUturn}:${next.roundaboutExit ?? ''}`;
  if (lastFrame === frame) return false;
  lastFrame = frame;
  return true;
}

export function resetDispatchState(): void {
  dispatchGeneration++;
  lastFrame = '';
  if (arrivalStopTimer) {
    clearTimeout(arrivalStopTimer);
    arrivalStopTimer = null;
  }
}

/** An unknown/rerouting icon must not keep transmitting the previous arrow. */
export function suspendDispatch(): void {
  resetDispatchState();
  stopNavLoop();
  useTelemetry.setState({ hasManeuver: false, currentEtaAtMs: null, maneuverExpiresAt: 0 });
}

// ─── Distance-variant helper ─────────────────────────────────────────────────
/**
 * Preserve legacy app identifiers for UI/parser compatibility. These are not
 * literal wire codes: nav-packet.ts translates them to tested bike symbols.
 * The shared encoder selects the wire case based on distance.
 */
function applyDistanceVariant(base: DirectionChar, distanceM: number): DirectionChar {
  if (base === 'B' || base === 'C' || base === 'p' || base === 'v' || base === 'V' || base === 'fork-left' || base === 'roundabout') {
    return base;
  }
  return (distanceM < NEAR_MANEUVER_THRESHOLD_M
    ? base.toLowerCase()
    : base.toUpperCase()) as DirectionChar;
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function dispatchManeuver(parsed: ParsedManeuver | null): void {
  if (!parsed) return;
  // Identical fresh observations renew validity without extra immediate writes.
  useTelemetry.setState({ maneuverExpiresAt: (parsed.observedAtMs ?? Date.now()) + MANEUVER_FRESH_MS });
  if (!shouldDispatch(parsed)) return;

  const etaAtMs = parsed.etaAtMs ?? null;

  // Arrival — write arrow, then stop the ride after 3 seconds
  if (parsed.dir === 'B') {
    const dir: DirectionChar = 'B';
    useTelemetry.getState().setManeuver(dir, 0, etaAtMs, false);

    const { isVirtual, status } = useConnection.getState();
    if (!isVirtual && status === 'connected' && etaAtMs !== null) {
      sendNavFrameNow(dir, 0, etaAtMs, false, 'arrival');
    }

    log.info(TAG, 'Arrival detected — stopping ride in 3 s');
    if (arrivalStopTimer) clearTimeout(arrivalStopTimer);
    const session = dispatchGeneration;
    arrivalStopTimer = setTimeout(() => {
      arrivalStopTimer = null;
      // Lazy import to avoid circular dependency
      import('@/state/nav-source').then(({ useNavSource }) => {
        if (session === dispatchGeneration) return useNavSource.getState().stopGoogleMapsRide();
      }).catch(error => log.error(TAG, 'Failed to stop after arrival', error));
    }, 3000);
    return;
  }

  if (arrivalStopTimer) {
    dispatchGeneration++;
    clearTimeout(arrivalStopTimer);
    arrivalStopTimer = null;
  }

  // Normal maneuver
  const dir = applyDistanceVariant(parsed.dir, parsed.distanceM);

  // 1. Update telemetry store (the BLE loop will pick this up at next tick)
  useTelemetry.getState().setManeuver(dir, parsed.distanceM, etaAtMs, parsed.isUturn, parsed.roundaboutExit);

  // The loop intentionally starts only after the first validated maneuver, so
  // a newly-started ride can never transmit the telemetry defaults.
  if (!isLoopRunning()) startNavLoop();

  // Never log instruction text: it commonly contains streets/destinations.
  log.info(TAG, `Maneuver: dir=${dir} dist=${parsed.distanceM}m source=${parsed.source}`);

  // 2. Immediate write — bypass the loop tick wait
  const { isVirtual, status } = useConnection.getState();
  if (!isVirtual && status === 'connected' && etaAtMs !== null) {
    sendNavFrameNow(dir, parsed.distanceM, etaAtMs, parsed.isUturn, 'maneuver');
  } else if (isVirtual) {
    log.info(TAG, `[VIRTUAL] Would write: ${dir} @ ${parsed.distanceM} m`);
  }
}
