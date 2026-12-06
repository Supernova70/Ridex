/**
 * settings.ts — App-wide settings persisted in AsyncStorage.
 *
 * Stores user-entered API keys for OLA Maps and Protomaps.
 * Keys are entered in the Settings screen and hydrated on app boot.
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { log } from '@/lib/log';

const TAG = 'Settings';
const STORAGE_KEY = '@ridex/settings';

interface SettingsState {
  /** OLA Maps API key (user enters in Settings) */
  olaApiKey: string;
  /** Protomaps API key (user enters in Settings) */
  protomapsApiKey: string;
  /** Whether settings have been loaded from AsyncStorage */
  hydrated: boolean;

  setOlaApiKey: (key: string) => Promise<void>;
  setProtomapsApiKey: (key: string) => Promise<void>;
  /** Call once at app boot. */
  loadSettings: () => Promise<void>;
}

async function persist(state: Partial<{ olaApiKey: string; protomapsApiKey: string }>) {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    log.error(TAG, 'Failed to persist settings', e);
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  olaApiKey: '',
  protomapsApiKey: '',
  hydrated: false,

  setOlaApiKey: async (key) => {
    set({ olaApiKey: key });
    await persist({ olaApiKey: key, protomapsApiKey: get().protomapsApiKey });
  },

  setProtomapsApiKey: async (key) => {
    set({ protomapsApiKey: key });
    await persist({ olaApiKey: get().olaApiKey, protomapsApiKey: key });
  },

  loadSettings: async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        set({
          olaApiKey: data.olaApiKey ?? '',
          protomapsApiKey: data.protomapsApiKey ?? '',
          hydrated: true,
        });
        log.info(TAG, 'Settings loaded');
      } else {
        set({ hydrated: true });
      }
    } catch (e) {
      log.error(TAG, 'Failed to load settings', e);
      set({ hydrated: true });
    }
  },
}));

// ─── Convenience getters (for service files that can't use hooks) ─────────────

export function getOlaApiKey(): string {
  return useSettingsStore.getState().olaApiKey;
}

export function getProtomapsApiKey(): string {
  return useSettingsStore.getState().protomapsApiKey;
}
