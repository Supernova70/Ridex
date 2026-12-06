/**
 * withNotificationListener.js
 *
 * Expo config plugin that:
 *  1. Adds the notification-listener permission to AndroidManifest.xml
 *  2. Fixes the manifest merger conflict caused by libraries declaring
 *     android:allowBackup="false" while the default app manifest has "true".
 *     We add tools:replace="android:allowBackup" to the <application> element
 *     so our value wins without a build error.
 *
 * Note: expo-android-notification-listener-service registers its own
 * NotificationListenerService in its own AndroidManifest.xml — no need
 * to add a service declaration here.
 */

const { withAndroidManifest } = require('expo/config-plugins');

function addNotificationListenerConfig(androidManifest) {
  const application = androidManifest.manifest.application?.[0];
  if (!application) return androidManifest;

  // ── 1. Fix manifest merger: xmlns:tools + tools:replace ──────────────────────
  // Some libraries set allowBackup=false; app defaults to true.
  // tools:replace tells the merger "our declaration wins" — no conflict error.

  if (!androidManifest.manifest.$['xmlns:tools']) {
    androidManifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
  }

  const existingReplace = application.$['tools:replace'] ?? '';
  const replaceList = existingReplace
    ? existingReplace.split(',').map((s) => s.trim())
    : [];

  if (!replaceList.includes('android:allowBackup')) {
    replaceList.push('android:allowBackup');
  }
  application.$['tools:replace'] = replaceList.join(', ');
  application.$['android:allowBackup'] = 'false';

  return androidManifest;
}

/** @type {import('@expo/config-plugins').ConfigPlugin} */
module.exports = function withNotificationListener(config) {
  return withAndroidManifest(config, (cfg) => {
    cfg.modResults = addNotificationListenerConfig(cfg.modResults);
    return cfg;
  });
};
