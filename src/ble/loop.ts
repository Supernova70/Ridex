/**
 * loop.ts — Configurable BLE nav-packet write loop.
 *
 * Interval is set by useBleSettings store (default 800 ms).
 * Changing the interval restarts the loop automatically if it's running.
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import { log } from '@/lib/log';
import { writeNavPacket } from '@/ble/client';
import { useConnection } from '@/state/connection';
import { useTelemetry } from '@/state/telemetry';
import type { DirectionChar } from './types';

const TAG = 'BLELoop';
const LOG_EVERY_N = 10; // log every Nth tick to keep console readable

let loopHandle: ReturnType<typeof setInterval> | null = null;
let tickCount = 0;
let currentIntervalMs = 800;
let writeInFlight = false;

// ─── Public API ───────────────────────────────────────────────────────────────

export function startNavLoop(intervalMs = currentIntervalMs): void {
  if (loopHandle !== null) {
    log.warn(TAG, 'Loop already running — stop first');
    return;
  }

  currentIntervalMs = intervalMs;
  tickCount = 0;
  log.info(TAG, `BLE nav loop started @ ${intervalMs} ms`);

  loopHandle = setInterval(_tick, intervalMs);
}

export function stopNavLoop(): void {
  if (loopHandle === null) return;
  clearInterval(loopHandle);
  loopHandle = null;
  log.info(TAG, `Loop stopped after ${tickCount} ticks (was ${currentIntervalMs} ms)`);
  tickCount = 0;
}

/**
 * Change interval on-the-fly.
 * If the loop is running it restarts immediately with the new cadence.
 * Safe to call from Settings UI — no render side-effects.
 */
export function setNavLoopInterval(intervalMs: number): void {
  currentIntervalMs = intervalMs;
  log.info(TAG, `Interval changed to ${intervalMs} ms`);

  if (loopHandle !== null) {
    // Restart with new interval
    clearInterval(loopHandle);
    loopHandle = null;
    tickCount = 0;
    loopHandle = setInterval(_tick, intervalMs);
    log.info(TAG, `Loop restarted @ ${intervalMs} ms`);
  }
}

export function isLoopRunning(): boolean {
  return loopHandle !== null;
}

export function getCurrentIntervalMs(): number {
  return currentIntervalMs;
}

/**
 * Send one nav frame if the radio is idle. Immediate notification writes and
 * cadence writes share this gate, so neither can create an unbounded queue.
 */
export function sendNavFrameNow(
  direction: DirectionChar,
  distanceM: number,
  etaAtMs: number,
  isUturn: boolean,
  reason: 'cadence' | 'maneuver' | 'arrival',
): boolean {
  if (writeInFlight) return false;
  const connection = useConnection.getState();
  const telemetry = useTelemetry.getState();
  if (connection.isVirtual || connection.status !== 'connected' || !telemetry.hasManeuver) return false;
  if (telemetry.maneuverExpiresAt != null && Date.now() >= telemetry.maneuverExpiresAt) return false;
  if (!Number.isFinite(etaAtMs)) return false;

  writeInFlight = true;
  Promise.resolve().then(() => {
    // Stop/suspend can happen before this microtask starts. Recheck validity.
    const current = useTelemetry.getState();
    const link = useConnection.getState();
    if (!current.hasManeuver || link.isVirtual || link.status !== 'connected' ||
        (current.maneuverExpiresAt != null && Date.now() >= current.maneuverExpiresAt)) return;
    // Coalesce a newer notification that arrived while the radio was busy.
    if (current.currentEtaAtMs == null) return;
    return writeNavPacket(current.currentDirection, current.currentDistanceM, current.currentEtaAtMs, current.isUturn, current.roundaboutExit);
  })
    .catch((error) => log.error(TAG, `${reason} write failed`, error))
    .finally(() => {
      writeInFlight = false;
    });
  return true;
}

// ─── Internal tick ────────────────────────────────────────────────────────────

function _tick(): void {
  tickCount++;

  const { currentDirection, currentDistanceM, currentEtaAtMs, isUturn, hasManeuver } =
    useTelemetry.getState();
  const { isVirtual, status } = useConnection.getState();

  if (tickCount % LOG_EVERY_N === 0) {
    log.info(
      TAG,
      `tick=${tickCount} interval=${currentIntervalMs}ms` +
        ` dir=${currentDirection} dist=${currentDistanceM}m eta=${currentEtaAtMs == null ? 'unknown' : new Date(currentEtaAtMs).toLocaleTimeString()} uturn=${isUturn}`,
    );
  }

  if (isVirtual) return;          // virtual mode — log only
  if (status !== 'connected') return; // not connected
  if (!hasManeuver) return;       // never send a fabricated/default maneuver
  if (currentEtaAtMs == null) return; // Hero unknown-ETA representation is unverified.
  sendNavFrameNow(currentDirection, currentDistanceM, currentEtaAtMs, isUturn, 'cadence');
}
