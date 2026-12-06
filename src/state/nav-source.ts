/**
 * nav-source.ts — Persistent navigation mode choice + Google Maps bridge control.
 *
 * User picks once in Settings. Survives app restarts via AsyncStorage.
 * Three modes:
 *   'ola'          — in-app OLA Maps (default, works on iOS + Android)
 *   'google-maps'  — notification bridge (Android only)
 *   'none'         — just record GPS, no navigation UI
 *
 * Also exposes startGoogleMapsRide() / stopGoogleMapsRide() for the ride screen
 * to start/stop the notification bridge + GPS recorder when in Google Maps mode.
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { log } from '@/lib/log';
import { suspendDispatch } from '@/services/nav-bridge/dispatcher';
import { activateBridge, checkBridgeHealth, getBridgeHealth, getNotificationPermissionStatus, isBridgeRunning, isNativeBridgeAvailable } from '@/services/nav-bridge/listener';
import { useConnection } from '@/state/connection';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { useRide } from '@/state/ride';

const TAG = 'NavSource';
const STORAGE_KEY = '@ridex/nav_source';
// Poll listener connection and permission independently of mounted screens.
const PERMISSION_POLL_MS = 5_000;
// Google Maps re-posts its nav notification every few seconds during active
// guidance. If the bridge claims to be running with permission granted but no
// event has arrived in this window, the native listener was likely killed.
const FIRST_MANEUVER_TIMEOUT_MS = 120_000;
const BRIDGE_LIVENESS_STALE_MS = 90_000;

export type NavMode = 'ola' | 'google-maps' | 'none';

/**
 * Result from startGoogleMapsRide().
 * Use the 'reason' field to route the user to the appropriate setup screen.
 */
export type GmapsRideResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'bridge-unavailable'
        | 'notification-not-granted'
        | 'battery-setup-required'
        | 'bike-not-connected'
        | 'start-failed';
    };

interface NavSourceState {
  mode: NavMode;
  /** Whether Android notification-access permission is granted. */
  notificationAccessGranted: boolean;
  /** True while Google Maps bridge + recorder is running. */
  isGoogleMapsRiding: boolean;
  /** Hydrated from AsyncStorage — false until loadPersistedMode() resolves. */
  hydrated: boolean;

  setMode: (mode: NavMode) => Promise<void>;
  setNotificationAccess: (granted: boolean) => void;
  /** Call once at app boot (e.g. in root _layout.tsx). */
  loadPersistedMode: () => Promise<void>;
  /** Start GPS recorder + notification bridge for Google Maps mode. */
  startGoogleMapsRide: () => Promise<GmapsRideResult>;
  /** Stop GPS recorder + notification bridge. Flushes ride to SQLite. */
  stopGoogleMapsRide: () => Promise<void>;
}

let startTask: Promise<GmapsRideResult> | null = null;
let stopTask: Promise<void> | null = null;
let rideGeneration = 0;

let permissionTimer: ReturnType<typeof setInterval> | null = null;

function startPermissionWatchdog(stopRide: () => Promise<void>) {
  stopPermissionWatchdog();
  permissionTimer = setInterval(async () => {
    try {
    const granted = getNotificationPermissionStatus();
    if (!granted) {
      log.warn(TAG, 'Permission revoked mid-ride, stopping bridge');
      await stopRide();
      return;
    }

    // Liveness: permission granted + bridge running but no events for too long
    // means the native listener was silently killed. Stop so the rider isn't
    // left with a frozen arrow on the cluster.
    if (isBridgeRunning()) {
      checkBridgeHealth();
      const bridge = getBridgeHealth();
      const referenceAt = Math.max(bridge.lastNotificationAt || 0, bridge.lastManeuverAt || 0) || bridge.startedAt;
      const staleAfterMs = bridge.lastNotificationAt || bridge.lastManeuverAt
        ? BRIDGE_LIVENESS_STALE_MS
        : FIRST_MANEUVER_TIMEOUT_MS;
      if (referenceAt > 0 && Date.now() - referenceAt > staleAfterMs) {
        // Maps can remain quiet on a long straight or while recalculating.
        // Withhold stale directions, but keep the GPS ride and listener alive.
        suspendDispatch();
      }
    }
    } catch (error) {
      log.error(TAG, 'Bridge watchdog failed', error);
    }
  }, PERMISSION_POLL_MS);
}

function stopPermissionWatchdog() {
  if (permissionTimer) {
    clearInterval(permissionTimer);
    permissionTimer = null;
  }
}

export const useNavSource = create<NavSourceState>((set, get) => ({
  mode: 'ola',
  notificationAccessGranted: false,
  isGoogleMapsRiding: false,
  hydrated: false,

  setMode: async (mode) => {
    if (useRide.getState().isRecording || startTask || stopTask) {
      log.warn(TAG, 'Stop the current ride before changing navigation mode');
      return;
    }
    set({ mode });
    try {
      await AsyncStorage.setItem(STORAGE_KEY, mode);
      log.info(TAG, 'Nav mode saved:', mode);
    } catch (e) {
      log.error(TAG, 'Failed to persist nav mode', e);
    }
  },

  setNotificationAccess: (granted) => {
    set({ notificationAccessGranted: granted });
  },

  loadPersistedMode: async () => {
    try {
      const saved = await AsyncStorage.getItem(STORAGE_KEY);
      if (saved === 'ola' || saved === 'google-maps' || saved === 'none') {
        set({ mode: saved, hydrated: true });
        log.info(TAG, 'Loaded persisted nav mode:', saved);
      } else {
        set({ hydrated: true }); // use default 'ola'
      }
    } catch (e) {
      log.error(TAG, 'Failed to load nav mode', e);
      set({ hydrated: true });
    }
  },

  startGoogleMapsRide: () => {
    if (startTask) return startTask;
    const session = ++rideGeneration;
    startTask = (async (): Promise<GmapsRideResult> => {
    if (stopTask) await stopTask;
    if (session !== rideGeneration) return { ok: false, reason: 'start-failed' };
    if (get().isGoogleMapsRiding) {
      log.warn(TAG, 'Already riding in Google Maps mode');
      return { ok: true }; // already riding
    }

    // ── Pre-flight checks ────────────────────────────────────────────────
    // Check 1: native module loaded (fails in Expo Go)
    if (!isNativeBridgeAvailable()) {
      log.warn(TAG, 'Bridge unavailable — native module not loaded (Expo Go?)');
      return { ok: false, reason: 'bridge-unavailable' } satisfies GmapsRideResult;
    }

    // Check 2: notification-listener permission granted
    if (!getNotificationPermissionStatus()) {
      log.warn(TAG, 'Cannot start: notification permission not granted');
      return { ok: false, reason: 'notification-not-granted' } satisfies GmapsRideResult;
    }
    if (!useGoogleBridgeSetup.getState().batteryPromptSeen) {
      log.warn(TAG, 'Cannot start: battery/background guidance has not been shown');
      return { ok: false, reason: 'battery-setup-required' } satisfies GmapsRideResult;
    }
    const connection = useConnection.getState();
    if (connection.status !== 'connected') {
      log.warn(TAG, 'Cannot start: bike is not connected');
      return { ok: false, reason: 'bike-not-connected' } satisfies GmapsRideResult;
    }
    // ─────────────────────────────────────────────────────────────────────

    log.info(TAG, 'Starting Google Maps ride');
    let recorderStarted = false;
    let rideStarted = false;

    try {
      // Start the native listener/foreground service while the app is visibly
      // handling the user's button tap (Android background-start safe).
      const { startBridge } = await import('@/services/nav-bridge/listener');
      await startBridge();
      if (session !== rideGeneration) throw new Error('Google Maps start cancelled');

      const { useTelemetry } = await import('@/state/telemetry');
      useTelemetry.getState().reset();

      const { useRide } = await import('@/state/ride');
      if (session !== rideGeneration) throw new Error('Google Maps start cancelled');
      useRide.getState().startRide('google-maps');
      rideStarted = true;

      const { startRecorder } = await import('@/services/ride-recorder');
      await startRecorder('logging');
      recorderStarted = true;
      if (session !== rideGeneration) throw new Error('Google Maps start cancelled');

      set({ isGoogleMapsRiding: true });
      activateBridge();
      startPermissionWatchdog(get().stopGoogleMapsRide);
      log.info(TAG, 'Google Maps ride started; waiting for first valid maneuver');
      return { ok: true };
    } catch (error) {
      log.error(TAG, 'Failed to start Google Maps ride; rolling back', error);
      stopPermissionWatchdog();
      const { stopBridge } = await import('@/services/nav-bridge/listener');
      stopBridge();
      const { stopNavLoop } = await import('@/ble/loop');
      stopNavLoop();
      if (recorderStarted) {
        const { stopRecorder } = await import('@/services/ride-recorder');
        try { await stopRecorder(); }
        catch (cleanupError) { log.error(TAG, 'Recorder rollback failed', cleanupError); }
      }
      if (rideStarted) {
        const { useRide } = await import('@/state/ride');
        useRide.getState().reset();
      }
      set({ isGoogleMapsRiding: false });
      return { ok: false, reason: 'start-failed' } satisfies GmapsRideResult;
    }
    })().finally(() => { startTask = null; });
    return startTask;
  },

  stopGoogleMapsRide: () => {
    rideGeneration++;
    if (stopTask) return stopTask;
    stopTask = (async () => {
    if (!get().isGoogleMapsRiding) return;

    log.info(TAG, 'Stopping Google Maps ride');
    set({ isGoogleMapsRiding: false });

    // Stop permission watchdog
    stopPermissionWatchdog();

    // Stop notification bridge
    const { stopBridge } = await import('@/services/nav-bridge/listener');
    stopBridge();

    // Stop BLE loop
    const { stopNavLoop } = await import('@/ble/loop');
    stopNavLoop();

    // Stop GPS recorder
    const { stopRecorder } = await import('@/services/ride-recorder');
    try {
      await stopRecorder();
    } finally {
      // A native stop failure must not prevent saving the captured ride.
      const { useRide } = await import('@/state/ride');
      try { await useRide.getState().stopRide(); }
      catch (error) {
        set({ isGoogleMapsRiding: true }); // Keep Stop available for a save retry.
        log.error(TAG, 'Ride save failed; trace retained for retry', error);
        throw error;
      }
      const { useTelemetry } = await import('@/state/telemetry');
      useTelemetry.getState().reset();
    }

    log.info(TAG, 'Google Maps ride stopped, flushed to SQLite');
    })().finally(() => { stopTask = null; });
    return stopTask;
  },
}));
