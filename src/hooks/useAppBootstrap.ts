/**
 * useAppBootstrap.ts — unified app boot readiness.
 *
 * Triggers all persisted-state hydration once and reports a single readiness
 * signal plus the onboarding redirect decision. Keeps RootLayout focused on
 * rendering instead of fragmented startup orchestration.
 */

import { useFonts } from 'expo-font';
import { SpaceGrotesk_500Medium, SpaceGrotesk_700Bold } from '@expo-google-fonts/space-grotesk';
import { Inter_400Regular, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { GeistMono_400Regular, GeistMono_500Medium } from '@expo-google-fonts/geist-mono';
import { useEffect } from 'react';

import { log } from '@/lib/log';
import { useNavSource } from '@/state/nav-source';
import { useOnboarding } from '@/state/onboarding';
import { useSettingsStore } from '@/state/settings';

export interface AppBootstrap {
  /** True once fonts are resolved and all persisted state is hydrated. */
  ready: boolean;
  /** True when first-launch onboarding should be shown. Valid only when ready. */
  shouldShowOnboarding: boolean;
}

export function useAppBootstrap(): AppBootstrap {
  const [fontsLoaded, fontError] = useFonts({
    SpaceGrotesk_500Medium,
    SpaceGrotesk_700Bold,
    Inter_400Regular,
    Inter_600SemiBold,
    GeistMono_400Regular,
    GeistMono_500Medium,
  });

  const loadPersistedMode = useNavSource((s) => s.loadPersistedMode);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const loadOnboarding = useOnboarding((s) => s.load);

  const navSourceHydrated = useNavSource((s) => s.hydrated);
  const settingsHydrated = useSettingsStore((s) => s.hydrated);
  const onboardingHydrated = useOnboarding((s) => s.hydrated);
  const onboardingDone = useOnboarding((s) => s.done);

  useEffect(() => {
    loadPersistedMode();
    loadSettings();
    loadOnboarding();
  }, [loadPersistedMode, loadSettings, loadOnboarding]);

  useEffect(() => {
    if (fontError) log.error('fonts', 'Font load failed', fontError);
  }, [fontError]);

  const fontsReady = fontsLoaded || !!fontError;
  const ready = fontsReady && navSourceHydrated && settingsHydrated && onboardingHydrated;

  return {
    ready,
    shouldShowOnboarding: ready && !onboardingDone,
  };
}
