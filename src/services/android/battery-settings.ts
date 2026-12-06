/**
 * battery-settings.ts — Android battery optimization intent helpers.
 *
 * Uses expo-intent-launcher (already installed) to deep-link into
 * Android's battery optimization settings. Three strategies tried in order:
 *
 *   1. APPLICATION_DETAILS_SETTINGS — Opens RideX's App Info page where
 *      the user taps Battery → Unrestricted. Works on every OEM and API
 *      level. This is the primary path.
 *
 *   2. IGNORE_BATTERY_OPTIMIZATION_SETTINGS — Shows all apps' battery
 *      optimization status. Always works, less targeted.
 *
 * NOTE: REQUEST_IGNORE_BATTERY_OPTIMIZATIONS is intentionally skipped.
 * On Android 12+ and Indian OEM ROMs (Realme UI, MIUI, Samsung OneUI)
 * this intent is dispatched without error but never shows a dialog —
 * the user sees nothing and thinks the button is broken.
 *
 * Architecture rule: no react/react-native UI imports here.
 */

import { Platform } from 'react-native';

import { log } from '@/lib/log';

const TAG = 'BatterySettings';
const PACKAGE = 'com.ridex.companion';

/**
 * Open the battery settings for this app.
 *
 * On success the user lands on RideX's App Info page.
 * They should tap Battery → Unrestricted.
 * On iOS: no-op.
 */
export async function openBatteryOptimizationSettings(): Promise<void> {
  if (Platform.OS !== 'android') return;

  // Lazy import to avoid module-load-time crashes on iOS / Expo Go
  let IntentLauncher: typeof import('expo-intent-launcher');
  try {
    IntentLauncher = await import('expo-intent-launcher');
  } catch (e) {
    log.error(TAG, 'expo-intent-launcher not available', e);
    throw e;
  }

  // Strategy 1 — App Info page (Battery → Unrestricted)
  // Reliable on every OEM — Realme, Redmi, Samsung, Pixel, etc.
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.APPLICATION_DETAILS_SETTINGS,
      { data: `package:${PACKAGE}` },
    );
    log.info(TAG, 'Opened APPLICATION_DETAILS_SETTINGS (App Info → Battery → Unrestricted)');
    return;
  } catch (e) {
    log.warn(TAG, 'APPLICATION_DETAILS_SETTINGS failed, trying battery list', e);
  }

  // Strategy 2 — Battery optimization list (all apps) — universal fallback
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.IGNORE_BATTERY_OPTIMIZATION_SETTINGS,
    );
    log.info(TAG, 'Opened IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
    return;
  } catch (e) {
    log.error(TAG, 'All battery settings intents failed', e);
    throw e;
  }
}

/**
 * Cannot check PowerManager.isIgnoringBatteryOptimizations() without a
 * custom native module in managed Expo. Always returns null.
 * The battery-optimization screen relies on user confirmation instead.
 */
export function isBatteryOptimizationDisabled(): null {
  return null;
}
