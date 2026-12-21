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
import { savedMapStyle, type MapStyle } from '@/services/map-style';

const TAG = 'Settings';
const STORAGE_KEY = '@ridex/settings';

interface SettingsState {
  /** OLA Maps API key (user enters in Settings) */
  olaApiKey: string;
  /** Protomaps API key (user enters in Settings) */
  protomapsApiKey: string;
  protomapsBackup: boolean;
  mapStyle: MapStyle;
  setMapStyle: (style: MapStyle) => Promise<void>;
  setProtomapsBackup: (enabled: boolean) => Promise<void>;
  /** Whether settings have been loaded from AsyncStorage */
  hydrated: boolean;

  setOlaApiKey: (key: string) => Promise<void>;
  setProtomapsApiKey: (key: string) => Promise<void>;
  /** Call once at app boot. */
  loadSettings: () => Promise<void>;
}

async function persist({ olaApiKey, protomapsApiKey, protomapsBackup, mapStyle }: SettingsState) {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ olaApiKey, protomapsApiKey, protomapsBackup, mapStyle }));
  } catch {
    log.error(TAG, 'Failed to persist settings');
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  olaApiKey: '',
  protomapsApiKey: '',
  protomapsBackup: false,
  mapStyle: 'dark',
  setMapStyle: async (mapStyle) => {
    set({ mapStyle });
    await persist(get());
  },
  setProtomapsBackup: async (protomapsBackup) => {
    set({ protomapsBackup });
    await persist(get());
  },
  hydrated: false,

  setOlaApiKey: async (key) => {
    set({ olaApiKey: key });
    await persist(get());
  },

  setProtomapsApiKey: async (key) => {
    set({ protomapsApiKey: key });
    await persist(get());
  },

  loadSettings: async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        set({
          olaApiKey: typeof data.olaApiKey === 'string' ? data.olaApiKey : '',
          protomapsApiKey: typeof data.protomapsApiKey === 'string' ? data.protomapsApiKey : '',
          protomapsBackup: data.protomapsBackup === true,
          mapStyle: savedMapStyle(data.mapStyle),
          hydrated: true,
        });
        log.info(TAG, 'Settings loaded');
      } else {
        set({ hydrated: true });
      }
    } catch {
      log.error(TAG, 'Failed to load settings');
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
