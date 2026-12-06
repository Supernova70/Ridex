import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, withSpring, withTiming } from 'react-native-reanimated';

import Icon from '@/components/Icon';
import { useNavigation } from '@/state/navigation';
import { useSettingsStore } from '@/state/settings';
import { colors, fonts, radius, spacing } from '@/theme';

export default function RideTopBar({ onOpenSearch }: { onOpenSearch: () => void }) {
  const navStatus = useNavigation((s) => s.status);
  const destination = useNavigation((s) => s.destination);
  const olaKeySet = useSettingsStore((s) => s.olaApiKey.length > 0);

  const hasDestination = !!(destination && destination.name !== '__PIN_DROP__');
  const isLoading = navStatus === 'loading';

  // Press animation — plain state drives the animated style (Reanimated 3 rules).
  const [pressed, setPressed] = useState(false);
  const pressStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale: pressed
          ? withTiming(0.98, { duration: 80 })
          : withSpring(1, { damping: 18, stiffness: 300 }),
      },
    ],
  }));

  return (
    <View style={styles.searchArea} pointerEvents="box-none">
      <Animated.View style={pressStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Search destination"
          onPress={onOpenSearch}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          pointerEvents="auto"
          style={styles.bar}
        >
          <View style={styles.iconWrap}>
            <Icon color={colors.onSurfaceVariant} name="solar:magnifer-linear" size={20} />
          </View>

          <View style={styles.textBlock}>
            {hasDestination ? (
              <Text style={styles.destinationText} numberOfLines={1}>
                {destination!.name}
              </Text>
            ) : (
              <Text style={styles.placeholderText}>Search destination</Text>
            )}
          </View>

          {isLoading ? (
            <View style={styles.loadingDot} />
          ) : (
            <Text style={styles.indexHint}>03</Text>
          )}
        </Pressable>
      </Animated.View>

      {/* API key missing notice */}
      {!olaKeySet && (
        <Pressable
          onPress={() => router.push('/(tabs)/settings')}
          style={styles.apiKeyNotice}
          pointerEvents="auto"
        >
          <Text style={styles.apiKeyNoticeText}>
            Add OLA API key in Settings to enable search
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  searchArea: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    gap: spacing.xs,
    pointerEvents: 'box-none',
  },

  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 56,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
  },

  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },

  textBlock: {
    flex: 1,
  },

  placeholderText: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.onSurfaceVariant,
  },

  destinationText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.primary,
  },

  loadingDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
    marginRight: spacing.xs,
  },

  indexHint: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    color: colors.onSurfaceVariant,
    marginRight: spacing.xs,
  },

  apiKeyNotice: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.statusIdle,
    borderWidth: 1,
    borderColor: colors.primaryMuted,
    borderRadius: radius.md,
  },

  apiKeyNoticeText: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 0.5,
    color: colors.primary,
  },
});
