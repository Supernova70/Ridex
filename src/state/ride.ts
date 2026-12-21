/**
 * ride.ts — In-progress ride recording state.
 *
 * Tracks GPS trace, distance, speed stats for the current ride.
 * On stopRide(), flushes everything to SQLite via storage-rides.ts.
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import { create } from 'zustand';

import { log } from '@/lib/log';

const TAG = 'Ride';
let lastCheckpointAt = 0;
let saving: Promise<void> | null = null;
let checkpointPending: Promise<void> | null = null;
// Private append-only buffer: GPS ticks never copy the entire route or publish it to React.
let trace: GpsPoint[] = [];
let checkpointedCount = 0;

export type NavSource = 'ola' | 'google-maps' | 'none';

export interface GpsPoint {
  lat: number;
  lon: number;
  ts: number;           // epoch ms
  speed: number | null; // km/h, null on first fix
}

interface RideState {
  isRecording: boolean;
  startedAt: number | null;   // epoch ms
  navSource: NavSource;
  getGpsTrace: () => GpsPoint[];
  distanceM: number;          // haversine-accumulated metres
  maxSpeedKmh: number;
  /** Derived on read: distanceM / elapsedHours */
  avgSpeedKmh: number;

  startRide: (source: NavSource) => void;
  stopRide: () => Promise<void>;
  checkpoint: () => Promise<void>;
  /** Only accepted trace points may update route progress. */
  recordGpsPoint: (lat: number, lon: number, speedMs: number | null, timestamp?: number, accuracyM?: number) => boolean;
  reset: () => void;
}

/** Haversine distance in metres between two GPS coords. */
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

const DEFAULTS = {
  isRecording: false,
  startedAt: null as number | null,
  navSource: 'ola' as NavSource,
  distanceM: 0,
  maxSpeedKmh: 0,
  avgSpeedKmh: 0,
};

export const useRide = create<RideState>((set, get) => ({
  ...DEFAULTS,
  getGpsTrace: () => trace.slice(),

  startRide: (source) => {
    if (get().isRecording || saving) throw new Error('Stop and save the current ride first');
    lastCheckpointAt = 0;
    checkpointedCount = 0;
    trace = [];
    set({
      ...DEFAULTS,
      isRecording: true,
      startedAt: Date.now(),
      navSource: source,
    });
    log.info(TAG, 'Ride started, source:', source);
  },

  checkpoint: () => {
    if (checkpointPending) return checkpointPending;
    checkpointPending = (async () => {
    const { isRecording, startedAt, navSource, distanceM, maxSpeedKmh } = get();
    const gpsTrace = trace.slice(checkpointedCount);
    const endCount = trace.length;
    const now = Date.now();
    if (saving || !isRecording || !startedAt || !gpsTrace.length || now - lastCheckpointAt < 10_000) return;
    lastCheckpointAt = now;
    const endedAt = gpsTrace[gpsTrace.length - 1]!.ts;
    const durationS = Math.max(1, Math.round((endedAt - startedAt) / 1000));
    try {
      const { checkpointRide } = await import('@/services/storage-rides');
      await checkpointRide({ startedAt, endedAt, durationS, distanceM, maxSpeedKmh,
        avgSpeedKmh: distanceM * 3.6 / durationS, navSource }, gpsTrace);
      checkpointedCount = endCount;
    } catch (error) {
      lastCheckpointAt = 0;
      log.error(TAG, 'Could not checkpoint active ride', error);
    }
    })().finally(() => { checkpointPending = null; });
    return checkpointPending;
  },

  stopRide: () => {
    if (saving) return saving;
    saving = (async () => {
    if (checkpointPending) await checkpointPending;
    const { isRecording, startedAt, navSource, distanceM, maxSpeedKmh } = get();
    const gpsTrace = trace.slice();
    if (!isRecording || !startedAt) {
      log.warn(TAG, 'stopRide called but not recording');
      return;
    }

    const endedAt = Date.now();
    const durationS = Math.max(1, Math.round((endedAt - startedAt) / 1000));
    const avgSpeedKmh = (distanceM / 1000) / (durationS / 3600);

    log.info(
      TAG,
      `Ride ended: ${(distanceM / 1000).toFixed(2)} km,`,
      `${Math.round(durationS / 60)} min,`,
      `max ${maxSpeedKmh.toFixed(0)} km/h`,
    );

    // Flush to SQLite — import lazily to avoid circular dep at module load time
    try {
      const { saveRide } = await import('@/services/storage-rides');
      await saveRide(
        { startedAt, endedAt, durationS, distanceM, maxSpeedKmh, avgSpeedKmh, navSource },
        gpsTrace,
      );
      set({ isRecording: false, avgSpeedKmh });
      log.info(TAG, 'Ride flushed to SQLite');
    } catch (e) {
      log.error(TAG, 'Failed to save ride to SQLite', e);
      throw e; // Retain the trace and recording state so Stop can retry.
    }
    })().finally(() => { saving = null; });
    return saving;
  },

  recordGpsPoint: (lat, lon, speedMs, timestamp = Date.now(), accuracyM) => {
    if (saving || !get().isRecording || !Number.isFinite(lat) || !Number.isFinite(lon) ||
        Math.abs(lat) > 90 || Math.abs(lon) > 180 ||
        (accuracyM !== undefined && (!Number.isFinite(accuracyM) || accuracyM < 0 || accuracyM > 50))) return false;
    const { distanceM, maxSpeedKmh, startedAt } = get();
    const gpsTrace = trace;
    const ts = timestamp;
    if (!Number.isFinite(ts) || ts < (startedAt ?? 0) - 5000 || ts > Date.now() + 10000) return false;

    // Speed: convert m/s → km/h, null if unavailable
    const speedKmh = speedMs !== null && Number.isFinite(speedMs) && speedMs >= 0 && speedMs <= 70 ? speedMs * 3.6 : null;

    // Haversine distance from last point
    let addedM = 0;
    if (gpsTrace.length > 0) {
      const prev = gpsTrace[gpsTrace.length - 1]!;
      const raw = haversineM(prev.lat, prev.lon, lat, lon);
      const elapsedS = (ts - prev.ts) / 1000;
      if (elapsedS <= 0 || raw / elapsedS > 70) return false;
      // A missing segment is not evidence of the road actually travelled.
      if (elapsedS <= 30) addedM = raw;
    }

    const newMax = speedKmh !== null ? Math.max(maxSpeedKmh, speedKmh) : maxSpeedKmh;
    const newDist = distanceM + addedM;

    // Compute running avg
    const elapsedS = startedAt ? (ts - startedAt) / 1000 : 0;
    const avgKmh = elapsedS > 0 ? (newDist / 1000) / (elapsedS / 3600) : 0;

    trace.push({ lat, lon, ts, speed: speedKmh });
    set({
      distanceM: newDist,
      maxSpeedKmh: newMax,
      avgSpeedKmh: avgKmh,
    });
    return true;
  },

  reset: () => { trace = []; checkpointedCount = 0; set(DEFAULTS); },
}));
