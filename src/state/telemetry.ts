/**
 * telemetry.ts — single source of truth for what gets sent to the bike.
 *
 * Whichever nav source is active (Ola in-app, Google Maps notification bridge,
 * or none) writes into this store. The BLE write loop reads from here ONLY.
 * That keeps the loop ignorant of where the maneuver came from.
 *
 * Architecture rule: no react/react-native imports here.
 */

import { create } from 'zustand';

import type { DirectionChar } from '@/ble/types';

interface TelemetryState {
  /** Current maneuver direction char (see protocol). 'i' = straight slow by default. */
  currentDirection: DirectionChar;
  /** Live GPS speed in km/h. Used by the UI and ride recording, not the nav packet. */
  currentSpeedKmh: number;
  /** Distance to the active maneuver in metres. */
  currentDistanceM: number;
  /** Destination ETA as an epoch timestamp in milliseconds. */
  currentEtaAtMs: number | null;
  /** Bridge data expires independently of GPS updates. Null for in-app routing. */
  maneuverExpiresAt: number | null;
  /** True only for a U-turn; encoder emits verified wire p / suffix 000. */
  isUturn: boolean;
  roundaboutExit?: number;
  /** False until a navigation source has supplied a real maneuver. */
  hasManeuver: boolean;
  /** Epoch ms of the last telemetry write. 0 until the first GPS tick. */
  lastUpdatedAt: number;

  /** Set the maneuver — called by whichever nav source is active. */
  setManeuver: (dir: DirectionChar, distanceM: number, etaAtMs: number | null, isUturn: boolean, roundaboutExit?: number) => void;
  /** Update live GPS speed every tick. */
  setSpeed: (kmh: number) => void;
  /** Reset to defaults — call on ride end. */
  reset: () => void;
}

const DEFAULTS = {
  currentDirection: 'i' as DirectionChar,
  currentSpeedKmh: 0,
  currentDistanceM: 0,
  currentEtaAtMs: null as number | null,
  maneuverExpiresAt: null as number | null,
  isUturn: false,
  roundaboutExit: undefined as number | undefined,
  hasManeuver: false,
  lastUpdatedAt: 0,
};

export const useTelemetry = create<TelemetryState>((set) => ({
  ...DEFAULTS,

  setManeuver: (dir, distanceM, etaAtMs, isUturn, roundaboutExit) => set({
    currentDirection: dir,
    currentDistanceM: Math.max(0, Math.round(distanceM)),
    currentEtaAtMs: etaAtMs,
    isUturn,
    roundaboutExit,
    hasManeuver: true,
    lastUpdatedAt: Date.now(),
  }),
  setSpeed: (kmh) => set({ currentSpeedKmh: Math.max(0, Math.round(kmh)), lastUpdatedAt: Date.now() }),
  reset: () => set({ ...DEFAULTS }),
}));
