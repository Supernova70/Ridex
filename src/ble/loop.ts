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

const TAG = 'BLELoop';
const LOG_EVERY_N = 10; // log every Nth tick to keep console readable

let loopHandle: ReturnType<typeof setInterval> | null = null;
let tickCount = 0;
let currentIntervalMs = 800;
let writeInFlight = false;
let pendingWrite: (() => Promise<void> | void) | null = null;
let bridgeArrow: { deviceId: string | null; generation: number; etaAtMs: number } | null = null;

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

// At most one radio write and one replacement. Recovery supersedes a waiting
// clear, but cannot overtake one already submitted to the native client.
function enqueueWrite(write: () => Promise<void> | void): void {
  pendingWrite = write;
  if (writeInFlight) return;
  writeInFlight = true;
  void Promise.resolve().then(async () => {
    while (pendingWrite) {
      const next = pendingWrite;
      pendingWrite = null;
      try { await next(); }
      catch (error) { log.error(TAG, 'Navigation write failed', error); }
    }
    writeInFlight = false;
  });
}

/** A new bridge session must not inherit an earlier session's queued clear. */
export function resetBridgeArrow(): void {
  bridgeArrow = null;
}

export function clearBridgeArrow(ownsRide: () => boolean): void {
  const arrow = bridgeArrow;
  if (!arrow) return;
  const link = useConnection.getState();
  if (link.isVirtual || link.status !== 'connected' || link.deviceId !== arrow.deviceId || link.linkGeneration !== arrow.generation) {
    bridgeArrow = null;
    return;
  }
  enqueueWrite(() => {
    const current = useTelemetry.getState();
    if (bridgeArrow !== arrow || !ownsRide()) return;
    if (current.hasManeuver && current.currentDirection !== 'B' && current.currentEtaAtMs != null) return;
    bridgeArrow = null;
    const connection = useConnection.getState();
    if (connection.isVirtual || connection.status !== 'connected' || connection.deviceId !== arrow.deviceId ||
        connection.linkGeneration !== arrow.generation) return;
    return writeNavPacket('B', 0, arrow.etaAtMs, false);
  });
}

/** Cadence never queues behind a busy radio. Only a new observation can replace pending work. */
export function sendNavFrameNow(reason: 'cadence' | 'maneuver' | 'arrival'): boolean {
  if (writeInFlight && reason === 'cadence') return false;
  const connection = useConnection.getState();
  const telemetry = useTelemetry.getState();
  if (connection.isVirtual || connection.status !== 'connected' || !telemetry.hasManeuver) return false;
  if (telemetry.maneuverExpiresAt != null && Date.now() >= telemetry.maneuverExpiresAt) return false;
  if (!Number.isFinite(telemetry.currentEtaAtMs)) return false;

  const idle = !writeInFlight;
  const scheduledLoop = loopHandle;
  enqueueWrite(() => {
    // Stop/suspend can happen before this microtask starts. Recheck validity.
    if (reason === 'cadence' && scheduledLoop !== loopHandle) return;
    const current = useTelemetry.getState();
    const link = useConnection.getState();
    if (!current.hasManeuver || link.isVirtual || link.status !== 'connected' || link.deviceId !== connection.deviceId ||
        link.linkGeneration !== connection.linkGeneration ||
        (current.maneuverExpiresAt != null && Date.now() >= current.maneuverExpiresAt)) return;
    // Coalesce a newer notification that arrived while the radio was busy.
    if (current.currentEtaAtMs == null || !Number.isFinite(current.currentEtaAtMs)) return;
    // Remember what reached the client, including cadence-only sends after a
    // reconnect. In-app navigation has no bridge expiry and never owns a clear.
    bridgeArrow = current.maneuverExpiresAt != null && current.currentDirection !== 'B'
      ? { deviceId: link.deviceId, generation: link.linkGeneration, etaAtMs: current.currentEtaAtMs } : null;
    return writeNavPacket(current.currentDirection, current.currentDistanceM, current.currentEtaAtMs, current.isUturn, current.roundaboutExit);
  });
  return idle;
}

// ─── Internal tick ────────────────────────────────────────────────────────────

function _tick(): void {
  if (loopHandle === null) return;
  tickCount++;

  if (tickCount % LOG_EVERY_N === 0) {
    const { currentDirection, currentDistanceM, isUturn } = useTelemetry.getState();
    log.info(
      TAG,
      `tick=${tickCount} interval=${currentIntervalMs}ms` +
        ` dir=${currentDirection} dist=${currentDistanceM}m uturn=${isUturn}`,
    );
  }

  sendNavFrameNow('cadence');
}
