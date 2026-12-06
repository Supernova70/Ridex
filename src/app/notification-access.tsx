import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import PrimaryButton from '@/components/PrimaryButton';
import SetupScreen, { SetupNote, SetupRow, SetupSkip } from '@/components/SetupScreen';
import { getNotificationPermissionStatus, isNativeBridgeAvailable, openNotificationSettings } from '@/services/nav-bridge/listener';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { useNavSource } from '@/state/nav-source';

export default function NotificationAccessScreen() {
  const { next } = useLocalSearchParams<{ next?: string }>();
  const [granted, setGranted] = useState(() => getNotificationPermissionStatus());
  const nativeAvailable = isNativeBridgeAvailable();
  const setNotificationAccess = useNavSource((s) => s.setNotificationAccess);
  const setNotificationGranted = useGoogleBridgeSetup((s) => s.setNotificationGranted);
  const checkStatus = useCallback(() => {
    const enabled = getNotificationPermissionStatus();
    setGranted(enabled);
    setNotificationAccess(enabled);
    setNotificationGranted(enabled);
  }, [setNotificationAccess, setNotificationGranted]);
  useEffect(() => {
    const enabled = getNotificationPermissionStatus();
    setNotificationAccess(enabled);
    setNotificationGranted(enabled);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') checkStatus();
    });
    return () => subscription.remove();
  }, [checkStatus, setNotificationAccess, setNotificationGranted]);
  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/settings');
  }, []);
  return (
    <SetupScreen
      step="01 / GOOGLE MAPS CONNECTION"
      title={!nativeAvailable ? 'Install the full app.' : granted ? 'Permission enabled.' : 'Your turns. On your bike.'}
      description={!nativeAvailable
        ? 'Notification access is available in the installed Android app. This preview cannot connect Google Maps to your bike.'
        : granted
          ? 'RideX can receive Google Maps turn notifications. Connect your bike and start a bridge ride when you’re ready.'
          : 'Let RideX use Google Maps turn notifications to send directions to your instrument cluster.'}
      onClose={close}
      footer={<>
        <PrimaryButton
          label={!nativeAvailable ? 'Back to Settings' : granted ? (next === 'battery' ? 'Continue to battery setup' : 'Done') : 'Open notification settings'}
          onPress={!nativeAvailable ? () => router.replace('/(tabs)/settings') : granted
            ? next === 'battery' ? () => router.replace('/battery-optimization?next=done') : close
            : openNotificationSettings}
        />
        {!granted && nativeAvailable ? <SetupSkip onPress={close} /> : null}
      </>}
    >
      <SetupRow index="01" title={granted ? 'Ready for turn instructions' : 'Enable RideX in Android settings'}
        description={granted ? 'Permission is enabled. Guidance starts only when you begin a bridge ride.' : 'Choose RideX in the notification access list, enable it, then return here.'} />
      <SetupRow index="02" title="Directions at a glance"
        description="Turn arrows and distance to the next manoeuvre appear on the connected cluster." />
      <SetupRow index="03" title="Google Maps only"
        description="RideX filters for Google Maps navigation. Other app notifications are ignored." />
      <SetupNote>You can turn this permission off at any time in Android settings.</SetupNote>
    </SetupScreen>
  );
}
