import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useNavigation } from '@/state/navigation';
import { colors, fonts, radius, spacing } from '@/theme';

export default function RoutePicker() {
  const routes = useNavigation((s) => s.routes);
  const selectedRouteIndex = useNavigation((s) => s.selectedRouteIndex);
  const selectRoute = useNavigation((s) => s.selectRoute);

  if (routes.length < 1) return null;
  const fastestIndex = routes.reduce((best, route, index) => route.duration < routes[best]!.duration ? index : best, 0);

  return (
    <View style={pickerStyles.row}>
      {routes.map((r, i) => {
        const active = i === selectedRouteIndex;
        return (
          <Pressable
            key={i}
            onPress={() => selectRoute(i)}
            style={[pickerStyles.chip, active && pickerStyles.chipActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[pickerStyles.chipLabel, active && pickerStyles.chipLabelActive]}>
              {i === fastestIndex ? 'Fastest' : `Option ${i + 1}`}
            </Text>
            <Text style={[pickerStyles.chipValue, active && pickerStyles.chipValueActive]}>
              {Math.round(r.duration / 60)} min
            </Text>
            <Text style={pickerStyles.chipUnit}>{(r.distance / 1000).toFixed(1)} km</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const pickerStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 92,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.surfaceContainer,
    backgroundColor: colors.surfaceContainer,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  chipActive: {
    borderColor: colors.primaryMuted,
    backgroundColor: colors.accentSurface,
  },
  chipLabel: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  chipLabelActive: {
    color: colors.primary,
  },
  chipValue: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    lineHeight: 24,
    color: colors.onSurface,
  },
  chipValueActive: {
    color: colors.onSurface,
  },
  chipUnit: {
    fontFamily: fonts.mono,
    fontSize: 10,
    color: colors.onSurfaceVariant,
  },
});
