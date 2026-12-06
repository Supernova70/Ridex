/**
 * permissions-gate.tsx — First-launch permission onboarding.
 *
 * Shown once at first launch. Walks the user through the 2 permissions the app
 * needs (Location + Bluetooth), using native OS dialogs — exactly like any
 * well-designed Android app. After completion, saves state and goes to the
 * main app tabs.
 *
 * Notification-listener access is NOT part of this flow (it requires a special
 * Settings page, not a dialog). That is handled separately in Settings →
 * "Google Maps bridge" when the user first selects that mode.
 *
 * (progress bar, technical illustration panel, key-point card, bottom CTAs).
 * The permission request logic, step state machine and navigation are unchanged.
 */

import * as Location from 'expo-location';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import RideSetupArtwork from '@/components/RideSetupArtwork';
import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import { log } from '@/lib/log';
import { useOnboarding } from '@/state/onboarding';
import { colors, fonts, radius, spacing, typography } from '@/theme';

const TAG = 'PermissionsGate';

// ─── Step definitions ─────────────────────────────────────────────────────────

type Step = 'location' | 'bluetooth' | 'done';

const STEPS: Step[] = ['location', 'bluetooth', 'done'];
const TOTAL_STEPS = 2;

interface KeyPoint {
  icon: string;
  title: string;
  sub: string;
}

interface StepConfig {
  /** Mono label stamped on the illustration panel. */
  panelLabel: string;
  /** Main glyph inside the circled target. */
  panelIcon: string;
  /** Small satellite badge glyph. */
  badgeIcon: string;
  title: string;
  body: string;
  points: KeyPoint[];
  cta: string;
  ctaIcon: string;
}

const STEP_CONFIG: Record<Exclude<Step, 'done'>, StepConfig> = {
  location: {
    panelLabel: '01 / GPS LINK',
    panelIcon: 'ph:map-pin-fill',
    badgeIcon: 'ph:bluetooth',
    title: 'Find your way.\nEnjoy the ride.',
    body:
      'Allow location to find your position on the map and record distance and speed during a ride.',
    points: [
      { icon: 'ph:speedometer', title: 'Live GPS speed', sub: 'Your pace, shown in the app' },
      { icon: 'ph:map-trifold', title: 'Dark vector map', sub: 'Glare-free routing built for night riding' },
    ],
    cta: 'Grant location access',
    ctaIcon: 'ph:crosshair-simple',
  },
  bluetooth: {
    panelLabel: '02 / BLE LINK',
    panelIcon: 'ph:bluetooth',
    badgeIcon: 'ph:map-pin-fill',
    title: 'Your next turn.\nOn your bike.',
    body:
      'Allow nearby-device access to find your Hero cluster and send turn guidance from your phone.',
    points: [
      { icon: 'ph:bluetooth', title: 'Find your cluster', sub: 'Locates the Hero instrument display' },
      { icon: 'ph:arrow-bend-up-right', title: 'Send turn arrows', sub: 'Mirrored to the dash as you ride' },
    ],
    cta: 'Grant Bluetooth access',
    ctaIcon: 'ph:crosshair-simple',
  },
};

const DONE_BODY =
  'Connect your bike when you are ready. Any permissions you skipped can be enabled when you need them.';
const GMAPS_CARD_SUB =
  'Send turn arrows from Google Maps to your Hero cluster. ~1 min setup.';

// ─── Permission helpers (UNCHANGED — pure native permission requests) ─────────

async function requestLocationPermission(): Promise<boolean> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    log.info(TAG, 'Location permission:', status);
    return status === 'granted';
  } catch (e) {
    log.error(TAG, 'Location permission request failed', e);
    return false;
  }
}

async function requestBluetoothPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    if (Platform.Version < 31) {
      // Android < 12: Bluetooth is install-time only, no runtime dialog
      log.info(TAG, 'Android < 12 — Bluetooth is install-time permission');
      return true;
    }
    // Android 12+: Nearby devices runtime permission
    const results = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ]);
    const granted =
      results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN] === PermissionsAndroid.RESULTS.GRANTED &&
      results[PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT] === PermissionsAndroid.RESULTS.GRANTED;
    log.info(TAG, 'Bluetooth permissions:', granted ? 'granted' : 'denied');
    return granted;
  } catch (e) {
    log.error(TAG, 'Bluetooth permission request failed', e);
    return false;
  }
}

// ─── Progress bar ─────────────────────────────────────────────────────────────

function ProgressBar({ current }: { current: number }) {
  return (
    <View style={s.progressRow}>
      {Array.from({ length: TOTAL_STEPS }, (_, i) => (
        <View key={i} style={[s.progressSeg, i < current && s.progressSegFill]} />
      ))}
    </View>
  );
}

// ─── Technical illustration panel ─────────────────────────────────────────────

// ─── Key-point row ────────────────────────────────────────────────────────────

function PointRow({
  icon,
  title,
  sub,
  last,
}: {
  icon: string;
  title: string;
  sub: string;
  last?: boolean;
}) {
  return (
    <View style={[s.pointRow, !last && s.pointRowDivider]}>
      <View style={s.pointIconBox}>
        <Icon color={colors.accentFg} name={icon} size={20} />
      </View>
      <View style={s.pointText}>
        <Text style={s.pointTitle}>{title}</Text>
        <Text style={s.pointSub}>{sub}</Text>
      </View>
    </View>
  );
}

// ─── Step view (illustration + copy + key points) ─────────────────────────────

function StepView({
  config,
  loading,
  onGrant,
  onSkip,
}: {
  config: StepConfig;
  loading: boolean;
  onGrant: () => void;
  onSkip: () => void;
}) {
  return (
    <>
      <ScrollView contentContainerStyle={s.scrollContent} showsVerticalScrollIndicator={false} style={s.scroll}>
        <RideSetupArtwork bluetooth={config.panelIcon === 'ph:bluetooth'} />

        <View style={s.intro}>
          <SectionLabel>{config.panelIcon === 'ph:bluetooth' ? 'CONNECT YOUR CLUSTER' : 'MADE FOR YOUR NEXT RIDE'}</SectionLabel>
          <Text style={s.title}>{config.title}</Text>
          <Text style={s.body}>{config.body}</Text>
        </View>

        <View style={s.pointCard}>
          {config.points.map((p, i) => (
            <PointRow
              key={p.title}
              icon={p.icon}
              last={i === config.points.length - 1}
              sub={p.sub}
              title={p.title}
            />
          ))}
        </View>
      </ScrollView>

      <View style={s.footer}>
        <PrimaryButton
          icon={config.ctaIcon}
          label={config.cta}
          loading={loading}
          onPress={onGrant}
          style={s.cta}
        />
        <Pressable
          accessibilityLabel="Skip this permission"
          accessibilityRole="button"
          disabled={loading}
          onPress={onSkip}
          style={({ pressed }) => [s.skipBtn, pressed && s.skipPressed]}
        >
          <Text style={s.skipText}>Skip for now</Text>
        </Pressable>
      </View>
    </>
  );
}

// ─── Done screen ──────────────────────────────────────────────────────────────

function DoneScreen({
  onEnter,
  onSetupGmaps,
}: {
  onEnter: () => void;
  onSetupGmaps: () => void;
}) {
  const isAndroid = Platform.OS === 'android';

  return (
    <>
      <ScrollView contentContainerStyle={s.doneScroll} showsVerticalScrollIndicator={false} style={s.scroll}>
        <View style={s.doneIcon}>
          <Icon color={colors.secondary} name="solar:check-read-bold" size={44} />
        </View>

        <Text style={s.doneTitle}>{'Make it your ride.'}</Text>
        <Text style={s.doneBody}>{DONE_BODY}</Text>

        {isAndroid ? (
          <View style={s.gmapsCard}>
            <Icon color={colors.primary} name="ph:map-trifold" size={20} />
            <View style={s.gmapsCardText}>
              <Text style={s.gmapsCardTitle}>Use Google Maps on your cluster?</Text>
              <Text style={s.gmapsCardSub}>{GMAPS_CARD_SUB}</Text>
            </View>
          </View>
        ) : null}
      </ScrollView>

      <View style={s.footer}>
        {isAndroid ? (
          <>
            <PrimaryButton
              icon="ph:navigation-arrow-fill"
              label="Set Up Google Maps Bridge"
              onPress={onSetupGmaps}
              style={s.cta}
            />
            <PrimaryButton label="Maybe Later — Open RideX" onPress={onEnter} variant="outline" />
          </>
        ) : (
          <PrimaryButton
            icon="ph:navigation-arrow-fill"
            label="Open RideX"
            onPress={onEnter}
            style={s.cta}
          />
        )}
      </View>
    </>
  );
}

// ─── Main screen ─────────────────────────────────────────────────────────────

export default function PermissionsGate() {
  const [stepIndex, setStepIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const markDone = useOnboarding((s) => s.markDone);

  const currentStep: Step = STEPS[stepIndex]!;
  const isDone = currentStep === 'done';
  const config = isDone
    ? null
    : STEP_CONFIG[currentStep as Exclude<Step, 'done'>];

  const advance = useCallback(() => {
    setStepIndex((i) => i + 1);
  }, []);

  // Native permission request, then advance — logic preserved as-is.
  const handleCta = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    try {
      if (currentStep === 'location') {
        await requestLocationPermission();
      } else if (currentStep === 'bluetooth') {
        await requestBluetoothPermissions();
      }
    } finally {
      setLoading(false);
      advance();
    }
  }, [currentStep, loading, advance]);

  const handleFinish = useCallback(async () => {
    await markDone();
    router.replace('/(tabs)');
  }, [markDone]);

  // Android: mark onboarding done, then go to bridge setup
  const handleSetupGmaps = useCallback(async () => {
    await markDone();
    router.replace('/notification-access?next=battery');
  }, [markDone]);

  return (
    <SafeAreaView edges={['top', 'bottom']} style={s.screen}>
      <View style={s.brandHeader}>
        <Text style={s.brand}>RideX<Text style={s.brandAccent}> /</Text></Text>
        <Text style={s.brandNote}>COMPANION</Text>
      </View>

      {/* Two-segment progress — reflects the REAL current step */}
      <View style={s.progressBlock}>
        <ProgressBar current={isDone ? TOTAL_STEPS : stepIndex + 1} />
        <Text style={s.stepLabel}>
          {isDone ? 'SETUP COMPLETE' : `STEP ${stepIndex + 1} OF ${TOTAL_STEPS}`}
        </Text>
      </View>

      {config ? (
        <Animated.View
          key={currentStep}
          entering={FadeIn.duration(300)}
          exiting={FadeOut.duration(150)}
          style={s.stepWrap}
        >
          <StepView
            config={config}
            loading={loading}
            onGrant={handleCta}
            onSkip={advance}
          />
        </Animated.View>
      ) : (
        <Animated.View entering={FadeIn.duration(400)} style={s.stepWrap}>
          <DoneScreen onEnter={handleFinish} onSetupGmaps={handleSetupGmaps} />
        </Animated.View>
      )}
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  brandHeader: { flexDirection: 'row', alignItems: 'baseline', gap: 10, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 8 },
  brand: { fontFamily: fonts.displayBold, fontSize: 26, color: colors.onSurface, letterSpacing: -1 },
  brandAccent: { color: colors.primary },
  brandNote: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 2, color: colors.onSurfaceVariant },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },

  // Progress
  progressBlock: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  progressRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  progressSeg: {
    flex: 1,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.outlineVariant,
  },
  progressSegFill: {
    backgroundColor: colors.primary,
  },
  stepLabel: {
    ...typography.eyebrow,
    color: colors.onSurfaceVariant,
    textTransform: 'uppercase',
    marginTop: spacing.sm,
  },

  stepWrap: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  doneScroll: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xl,
    alignItems: 'center',
  },

  // Copy block
  intro: {
    marginTop: spacing.sm,
  },
  title: {
    fontFamily: fonts.displayBold,
    fontSize: 36,
    lineHeight: 42,
    letterSpacing: -0.5,
    color: colors.onSurface,
    marginTop: spacing.xs,
  },
  body: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 22,
    color: colors.onSurfaceVariant,
    marginTop: spacing.sm,
  },

  // Key-point card
  pointCard: {
    marginTop: spacing.lg,
    backgroundColor: colors.background,
    borderWidth: 0,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  pointRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingHorizontal: 0,
    paddingVertical: spacing.md,
  },
  pointRowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.outlineVariant,
  },
  pointIconBox: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.accentSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pointText: {
    flex: 1,
    gap: 2,
  },
  pointTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    color: colors.onSurface,
  },
  pointSub: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 16,
    color: colors.onSurfaceVariant,
  },

  // Footer actions
  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  cta: {
    minHeight: 56,
  },
  skipBtn: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipPressed: {
    opacity: 0.5,
  },
  skipText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.onSurfaceVariant,
  },

  // Done screen
  doneIcon: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 1,
    borderColor: `${colors.secondary}40`,
    backgroundColor: `${colors.secondary}14`,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  doneTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 36,
    lineHeight: 42,
    letterSpacing: -0.5,
    color: colors.onSurface,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  doneBody: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 22,
    color: colors.onSurfaceVariant,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  gmapsCard: {
    flexDirection: 'row',
    gap: spacing.sm,
    alignSelf: 'stretch',
    marginTop: spacing.lg,
    backgroundColor: `${colors.primary}0F`,
    borderWidth: 1,
    borderColor: `${colors.primary}33`,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  gmapsCardText: {
    flex: 1,
    gap: spacing.xs,
  },
  gmapsCardTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.onSurface,
  },
  gmapsCardSub: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 17,
    color: colors.onSurfaceVariant,
  },
});
