import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { ActivityIndicator, Pressable, StyleSheet, Text, ViewStyle } from 'react-native';

import Icon from '@/components/Icon';
import { colors, fonts, radius, spacing } from '@/theme';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type Variant = 'primary' | 'outline' | 'destructive';

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  /** Iconify icon name, e.g. 'solar:play-bold'. */
  icon?: string;
  variant?: Variant;
  loading?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
}

export default function PrimaryButton({
  label,
  onPress,
  icon,
  variant = 'primary',
  loading = false,
  disabled = false,
  style,
}: PrimaryButtonProps) {
  const isDisabled = disabled || loading;
  const palette = variants[variant];
  const scale = useSharedValue(1);
  const pressStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  return (
      <AnimatedPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: isDisabled, busy: loading }}
        disabled={isDisabled}
        onPress={onPress}
        onPressIn={() => { scale.set(withTiming(0.98, { duration: 90 })); }}
        onPressOut={() => { scale.set(withTiming(1, { duration: 160 })); }}
        style={[
          styles.button,
          palette.container,
          isDisabled && !loading && styles.disabled,
          style,
          pressStyle,
        ]}
      >
        {loading ? (
          <>
            <ActivityIndicator color={palette.foreground} />
            <Text style={[styles.label, { color: palette.foreground }]}>{label}</Text>
          </>
        ) : (
          <>
            {icon ? <Icon color={palette.foreground} name={icon} size={18} /> : null}
            <Text style={[styles.label, { color: palette.foreground }]}>{label}</Text>
          </>
        )}
      </AnimatedPressable>
  );
}

const variants: Record<Variant, { container: ViewStyle; foreground: string }> = {
  primary: {
    container: { backgroundColor: colors.primary, borderColor: colors.primary },
    foreground: colors.onPrimary,
  },
  outline: {
    container: {
      backgroundColor: 'transparent',
      borderColor: colors.outlineVariant,
      borderWidth: 1,
    },
    foreground: colors.onSurface,
  },
  destructive: {
    container: {
      backgroundColor: 'transparent',
      borderColor: colors.error,
      borderWidth: 1,
    },
    foreground: colors.error,
  },
};

const styles = StyleSheet.create({
  button: {
    minHeight: 54,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  disabled: {
    opacity: 0.45,
  },
  label: {
    flexShrink: 1,
    textAlign: 'center',
    fontFamily: fonts.bodyBold,
    fontSize: 15,
    letterSpacing: 0,
  },
});
