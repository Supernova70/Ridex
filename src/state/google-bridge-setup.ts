/**
 * google-bridge-setup.ts — Persisted setup state for the Google Maps bridge.
 *
 * Tracks whether the user has completed the two-step bridge setup:
 *   Step 1 — Notification access (live-checked on mount, NOT persisted —
 *             can be revoked anytime from system settings)
 *   Step 2 — Battery optimization guidance (persisted — once shown, stays shown)
 *
 * Why a separate store from onboarding.ts:
 *   - Universal onboarding (Location + Bluetooth) is for all users
 *   - Bridge setup is Android-only and only for Google Maps mode users
 *   - Mixing them would make onboarding.ts harder to reason about
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { log } from '@/lib/log';

const TAG = 'GoogleBridgeSetup';
const KEY_BATTERY_PROMPT_SEEN = '@ridex/bridge_battery_prompt_seen';
const KEY_BATTERY_CONFIGURED = '@ridex/bridge_battery_configured';

interface GoogleBridgeSetupState {
  /**
   * Whether Android notification-listener access is granted.
   * NOT persisted — always live-checked from the native module.
   * Can be revoked by the user in system settings at any time.
   */
  notificationGranted: boolean;

  /**
   * Whether the user has ever seen the battery optimization screen.
   * Persisted. Once true, stays true across restarts.
   */
  batteryPromptSeen: boolean;

  /**
   * Whether the user explicitly tapped "I Changed It" on the battery screen.
   * Persisted. Soft signal — we trust the user's confirmation.
   */
  batteryConfiguredByUser: boolean;

  /**
   * True once load() has resolved. Guards against rendering before state is known.
   */
  hydrated: boolean;

  /** Load persisted fields from AsyncStorage. Call once at app boot. */
  load: () => Promise<void>;

  /** Update notification granted state (called by notification-access screen). */
  setNotificationGranted: (granted: boolean) => void;

  /** Mark that the battery optimization screen has been shown. Persists. */
  markBatteryPromptSeen: () => Promise<void>;

  /**
   * Set whether the user confirmed they changed the battery setting.
   * Persists to AsyncStorage.
   */
  setBatteryConfiguredByUser: (configured: boolean) => Promise<void>;

  /** Reset all persisted state (e.g. when user changes nav mode away from GMaps). */
  reset: () => Promise<void>;
}

// ─── Convenience selector ─────────────────────────────────────────────────────

/**
 * True if both setup steps are sufficiently complete to start a Google Maps ride.
 * Notification MUST be granted (hard requirement).
 * Battery prompt MUST have been seen (soft — skip is allowed, but screen must show).
 */
export function isBridgeFullySetUp(state: GoogleBridgeSetupState): boolean {
  return state.notificationGranted && state.batteryPromptSeen;
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useGoogleBridgeSetup = create<GoogleBridgeSetupState>((set, get) => ({
  notificationGranted: false,
  batteryPromptSeen: false,
  batteryConfiguredByUser: false,
  hydrated: false,

  load: async () => {
    try {
      const [promptSeen, configured] = await Promise.all([
        AsyncStorage.getItem(KEY_BATTERY_PROMPT_SEEN),
        AsyncStorage.getItem(KEY_BATTERY_CONFIGURED),
      ]);
      set({
        batteryPromptSeen: promptSeen === 'true',
        batteryConfiguredByUser: configured === 'true',
        hydrated: true,
      });
      log.info(TAG, `Loaded: batteryPromptSeen=${promptSeen} batteryConfigured=${configured}`);
    } catch (e) {
      log.error(TAG, 'Failed to load bridge setup state', e);
      set({ hydrated: true });
    }
  },

  setNotificationGranted: (granted) => {
    if (get().notificationGranted === granted) return; // avoid noisy re-renders
    set({ notificationGranted: granted });
    log.info(TAG, 'Notification granted:', granted);
  },

  markBatteryPromptSeen: async () => {
    if (get().batteryPromptSeen) return; // already seen — no write needed
    set({ batteryPromptSeen: true });
    try {
      await AsyncStorage.setItem(KEY_BATTERY_PROMPT_SEEN, 'true');
      log.info(TAG, 'Battery prompt marked seen');
    } catch (e) {
      log.error(TAG, 'Failed to persist battery prompt seen', e);
    }
  },

  setBatteryConfiguredByUser: async (configured) => {
    set({ batteryConfiguredByUser: configured });
    try {
      await AsyncStorage.setItem(KEY_BATTERY_CONFIGURED, configured ? 'true' : 'false');
      log.info(TAG, 'Battery configured by user:', configured);
    } catch (e) {
      log.error(TAG, 'Failed to persist battery configured', e);
    }
  },

  reset: async () => {
    set({
      notificationGranted: false,
      batteryPromptSeen: false,
      batteryConfiguredByUser: false,
    });
    try {
      await Promise.all([
        AsyncStorage.removeItem(KEY_BATTERY_PROMPT_SEEN),
        AsyncStorage.removeItem(KEY_BATTERY_CONFIGURED),
      ]);
      log.info(TAG, 'Bridge setup state reset');
    } catch (e) {
      log.error(TAG, 'Failed to reset bridge setup state', e);
    }
  },
}));
