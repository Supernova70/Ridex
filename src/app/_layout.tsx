import '@/platform/ride-location';
import { router, Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, View } from 'react-native';

import { colors } from '@/theme';
import { subscribeToLifecycle } from '@/ble/client';
import { linkDiagnostics } from '@/ble/diagnostics';
import { log } from '@/lib/log';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { useAppBootstrap } from '@/hooks/useAppBootstrap';

SplashScreen.preventAutoHideAsync().catch((e) => {
  log.error('splash', 'preventAutoHideAsync failed', e);
});

SplashScreen.setOptions({
  duration: 350,
  fade: true,
});

export default function RootLayout() {
  const { ready, shouldShowOnboarding } = useAppBootstrap();
  useEffect(() => subscribeToLifecycle(event => linkDiagnostics.record(event)), []);

  // Hydrate google-bridge-setup persisted state at boot
  // (notificationGranted is NOT persisted — live-checked on each screen mount)
  useEffect(() => {
    useGoogleBridgeSetup.getState().load().catch((e) =>
      log.error('layout', 'GoogleBridgeSetup.load failed', e),
    );
  }, []);

  // ── Splash screen ─────────────────────────────────────────────────────────
  // Keep the native splash visible until both boot work and the first real app
  // frame are ready. Hiding from onLayout prevents a blank frame between the
  // native launch screen and React Native content.

  const handleRootLayout = useCallback(() => {
    if (!ready) return;
    SplashScreen.hideAsync().catch((e) => log.error('splash', 'hideAsync failed', e));
  }, [ready]);

  // ── Onboarding redirect ───────────────────────────────────────────────────
  // After full readiness, redirect to the permissions gate if the user hasn't
  // completed onboarding yet. router.replace() is safe here because the Stack
  // is already mounted when this effect runs.

  useEffect(() => {
    if (!ready) return;
    if (shouldShowOnboarding) {
      router.replace('/permissions-gate');
    }
  }, [ready, shouldShowOnboarding]);

  // Don't render anything until boot is complete
  if (!ready) return null;

  return (
    <View style={styles.root} onLayout={handleRootLayout}>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="permissions-gate" options={{ animation: 'fade' }} />
        <Stack.Screen name="scan" options={{ presentation: 'modal' }} />
        <Stack.Screen name="search" options={{ presentation: 'modal' }} />
        <Stack.Screen
          name="notification-access"
          options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
        />
        <Stack.Screen
          name="battery-optimization"
          options={{ presentation: 'modal', animation: 'slide_from_bottom' }}
        />
        <Stack.Screen name="ride-detail/[id]" />
      </Stack>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
});
