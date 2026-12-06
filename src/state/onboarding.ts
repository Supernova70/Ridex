/**
 * onboarding.ts — Tracks whether the user has completed the first-launch
 * permission onboarding flow.
 *
 * Persists to AsyncStorage so it survives app restarts.
 * Architecture rule: no react/react-native UI imports here.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { log } from '@/lib/log';

const TAG = 'Onboarding';
const KEY = '@ridex/onboarding_v1_done';

interface OnboardingState {
  done: boolean;
  hydrated: boolean;
  /** Call once at boot — reads AsyncStorage and sets hydrated = true. */
  load: () => Promise<void>;
  /** Mark onboarding as finished and persist. */
  markDone: () => Promise<void>;
}

export const useOnboarding = create<OnboardingState>((set) => ({
  done: false,
  hydrated: false,

  load: async () => {
    try {
      const val = await AsyncStorage.getItem(KEY);
      set({ done: val === 'true', hydrated: true });
    } catch (e) {
      log.error(TAG, 'Failed to read onboarding state', e);
      set({ hydrated: true }); // assume first-launch — show onboarding
    }
  },

  markDone: async () => {
    set({ done: true });
    try {
      await AsyncStorage.setItem(KEY, 'true');
      log.info(TAG, 'Onboarding marked complete');
    } catch (e) {
      log.error(TAG, 'Failed to persist onboarding done', e);
    }
  },
}));
