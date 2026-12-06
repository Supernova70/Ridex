import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import PrimaryButton from '@/components/PrimaryButton';
import SetupScreen, { SetupNote, SetupRow, SetupSkip } from '@/components/SetupScreen';
import { openBatteryOptimizationSettings } from '@/services/android/battery-settings';
import { log } from '@/lib/log';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';

export default function BatteryOptimizationScreen() {
  const { next } = useLocalSearchParams<{ next?: string }>();
  const markSeen = useGoogleBridgeSetup((s) => s.markBatteryPromptSeen);
  const setConfigured = useGoogleBridgeSetup((s) => s.setBatteryConfiguredByUser);
  const configured = useGoogleBridgeSetup((s) => s.batteryConfiguredByUser);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const opening = useRef(false);
  useEffect(() => {
    void markSeen().catch((e) => log.error('BatterySetup', 'Could not save prompt state', e));
  }, [markSeen]);
  const close = useCallback(() => {
    if (next === 'done' || !router.canGoBack()) router.replace('/(tabs)');
    else router.back();
  }, [next]);
  const openSettings = useCallback(async () => {
    if (opening.current) return;
    opening.current = true;
    setError(null);
    try {
      await openBatteryOptimizationSettings();
    } catch (e) {
      log.error('BatterySetup', 'Could not open battery settings', e);
      setError('Could not open settings. Open Android Settings → Apps → RideX → Battery manually.');
    } finally { opening.current = false; }
  }, []);
  const confirm = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await setConfigured(true);
      close();
    } catch (e) {
      log.error('BatterySetup', 'Could not save battery confirmation', e);
      setError('Could not save your confirmation. Please try again.');
    } finally { setSaving(false); }
  }, [saving, setConfigured, close]);
  const android = Platform.OS === 'android';
  return (
    <SetupScreen step="02 / BACKGROUND ACCESS" title="Keep your ride connected."
      description={android ? 'Allow RideX to keep working when you lock your phone. Battery settings can help prevent Android from interrupting turn updates.' : 'This battery setting is specific to Android. You can continue without changing it.'}
      onClose={close}
      footer={<>
        {android ? <><PrimaryButton label="Open battery settings" onPress={openSettings} />
          <PrimaryButton label={configured ? 'Keep my settings' : 'I’ve changed the setting'} onPress={confirm} variant="outline" loading={saving} />
          <SetupSkip label="Skip for now" onPress={close} /></> : <PrimaryButton label="Done" onPress={close} />}
      </>}
    >
      <SetupRow index="01" title="Open RideX app info" description="The button below opens RideX’s Android settings page." />
      <SetupRow index="02" title="Find Battery or Battery usage" description="Choose Unrestricted, Allow background activity, or Don’t optimize. The wording depends on your phone." />
      <SetupRow index="03" title="Return to RideX" description="Confirm below after you change the setting. RideX cannot verify this choice automatically." />
      <SetupNote>{configured ? 'You previously confirmed this setting. You can review it again if background updates stop.' : 'This helps background reliability, but some phones apply additional power-saving restrictions.'}</SetupNote>
      {error ? <SetupNote error>{error}</SetupNote> : null}
    </SetupScreen>
  );
}
