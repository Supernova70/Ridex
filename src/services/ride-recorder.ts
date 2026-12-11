/**
 * ride-recorder.ts — GPS subscription owner + auto-step advance.
 *
 * Single responsibility: own ONE foreground-service location task for
 * the entire app lifetime while recording. Fans out to:
 *   1. useTelemetry.setSpeed()  — drives BLE nav-packet speed field
 *   2. useRide.recordGpsPoint() — builds GPS trace for history
 *   3. setSearchOrigin()        — keeps search results geographically biased
 *   4. auto-advance             — calls advanceStep() when within 25 m of next
 *                                  step's maneuver coordinate (Phase B)
 *
 * startRecorder() / stopRecorder() are called by navigation.ts and by the
 * Google Maps bridge (Phase C) — never directly by UI components.
 *
 * Native location APIs live behind src/platform/ride-location.ts.
 * This service owns ride and maneuver logic without UI imports.
 */

import { startRideLocation, stopRideLocation } from '@/platform/ride-location';

import { directionForManeuver } from '@/ble/nav-packet';
import { log } from '@/lib/log';
import { setSearchOrigin } from '@/services/geocoding';
import { useNavigation } from '@/state/navigation';
import { useRide } from '@/state/ride';
import { useTelemetry } from '@/state/telemetry';

const TAG = 'RideRecorder';

// Auto-advance threshold: if GPS is within this many metres of the next step's
// maneuver coordinate, automatically advance to the next step.
const AUTO_ADVANCE_THRESHOLD_M = 25;

let recording = false;
let startPromise: Promise<void> | null = null;
let startGeneration = 0;
let activeProfile: RecorderProfile | null = null;

export type RecorderProfile = 'navigation' | 'logging';

/** Haversine distance in metres. */
function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function startRecorder(profile: RecorderProfile = 'navigation'): Promise<void> {
  if (recording) {
    log.warn(TAG, `Recorder already running with ${activeProfile ?? 'unknown'} profile`);
    return;
  }

  if (startPromise) {
    await startPromise;
    return;
  }

  const generation = ++startGeneration;

  startPromise = (async () => {
    try {
      await startRideLocation(profile,
        async (loc) => {
          if (generation !== startGeneration) return;
          const { latitude, longitude, speed } = loc.coords;
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
          const speedKmh = speed != null && Number.isFinite(speed) && speed >= 0 && speed <= 70 ? speed * 3.6 : 0;
          useTelemetry.getState().setSpeed(speedKmh);

          if (useRide.getState().isRecording) {
            useRide.getState().recordGpsPoint(latitude, longitude, speed, loc.timestamp, loc.coords.accuracy ?? undefined);
            await useRide.getState().checkpoint();
          }

          if (generation !== startGeneration) return;

          setSearchOrigin(latitude, longitude);

          // A previous in-app route must never overwrite Maps bridge guidance.
          if (profile !== 'navigation') return;
          const nav = useNavigation.getState();
          if (nav.status !== 'active' || !nav.route || !nav.sessionReady) {
            return;
          }

          const nextIdx = nav.currentStepIndex + 1;
          if (nextIdx >= nav.route.steps.length) {
            return;
          }

          const nextStep = nav.route.steps[nextIdx]!;
          if (nextStep.lat == null || nextStep.lon == null) {
            return;
          }

          const dist = haversineM(latitude, longitude, nextStep.lat, nextStep.lon);
          const activeStep = nav.route.steps[nav.currentStepIndex];
          if (activeStep) {
            const telemetry = useTelemetry.getState();
            const { dir, uturn } = directionForManeuver(activeStep.maneuver, dist);
            telemetry.setManeuver(dir, dist, telemetry.currentEtaAtMs, uturn, activeStep.roundaboutExit);
          }

          if (dist < AUTO_ADVANCE_THRESHOLD_M) {
            log.info(TAG, `Auto-advancing step (${dist.toFixed(0)} m to maneuver)`);
            nav.advanceStep();
          }
        },
      );

      if (generation !== startGeneration) {
        await stopRideLocation();
        return;
      }

      recording = true;
      activeProfile = profile;
      log.info(TAG, `GPS recorder started (${profile})`);
    } catch (e) {
      log.error(TAG, 'Failed to start GPS recorder', e);
      recording = false;
      activeProfile = null;
      throw e;
    } finally {
      startPromise = null;
    }
  })();

  await startPromise;
}

export async function stopRecorder(): Promise<void> {
  startGeneration++;
  recording = false;
  activeProfile = null;
  // A pending start checks its generation and stops its own newly-created task.
  try { if (startPromise) await startPromise; } finally { await stopRideLocation(); }
  log.info(TAG, 'GPS recorder stopped');
}
export function isRecorderRunning(): boolean { return recording; }
