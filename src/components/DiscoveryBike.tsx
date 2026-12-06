import Svg, { Circle, G, Path } from 'react-native-svg';

import { colors } from '@/theme';

/** Static, lightweight side profile for discovery. Decorative, not a model replica. */
export default function DiscoveryBike({ width = 280 }: { width?: number }) {
  return (
    <Svg width={width} height={width * 0.6} viewBox="0 0 320 192">
      <G fill={colors.background} stroke={colors.onSurfaceMuted} strokeWidth={2}>
        <Circle cx={65} cy={139} r={33} />
        <Circle cx={255} cy={139} r={33} />
      </G>
      <G fill="none" stroke={colors.onSurfaceVariant} strokeWidth={1.2}>
        <Circle cx={65} cy={139} r={26} />
        <Circle cx={255} cy={139} r={26} />
        <Circle cx={255} cy={139} r={12} />
        <Circle cx={65} cy={139} r={8} />
        <Path d="M65 113v18m-23 21 16-9m30 9-16-9m-7 22v-18M255 113v14m-23 25 13-8m33 8-13-8m-10 21v-14" />
      </G>
      <G strokeLinecap="round" strokeLinejoin="round">
        <Path d="m66 139 75-13 24 9-64 12Z" fill={colors.surfaceContainerHigh} stroke={colors.onSurfaceVariant} strokeWidth={1.6} />
        <Path d="m92 90 37 42 35-43m-58 2 43 47 38-53" fill="none" stroke={colors.onSurfaceMuted} strokeWidth={2.2} />
        <Path d="m116 94-19 28" stroke={colors.accentFg} strokeWidth={4} />
        <Path d="m131 105 35-4 22 17-8 21-36 3-17-18Z" fill={colors.surfaceContainerHigh} stroke={colors.onSurfaceVariant} strokeWidth={1.5} />
        <Path d="m139 111 25-2m-24 8 28-2m-26 8 29-2" stroke={colors.onSurfaceMuted} strokeWidth={1.5} />
        <Circle cx={157} cy={129} r={9} fill={colors.surfaceMuted} stroke={colors.onSurfaceMuted} strokeWidth={1.4} />
        <Path d="M183 117q15 29-10 32H99" fill="none" stroke={colors.onSurfaceMuted} strokeWidth={3} />
        <Path d="m89 138 46-2-12 12-40 4Z" fill={colors.surfaceContainerHigh} stroke={colors.onSurfaceVariant} strokeWidth={1.5} />
        <Path d="m220 72 35 67m-29-70 32 65" stroke={colors.onSurfaceVariant} strokeWidth={3} />
        <Path d="M232 112q22-13 41 3" fill="none" stroke={colors.accentFg} strokeWidth={3} />
        <Path d="m43 82 32-3 41 10-9 13-36-6Z" fill={colors.surfaceContainerHigh} stroke={colors.onSurfaceVariant} strokeWidth={1.5} />
        <Path d="m51 78 27-3 27 8 20-1 7 7-28 3-28-9Z" fill={colors.onSurfaceMuted} />
        <Path d="M119 85q9-20 33-22l28 2q18 4 30 20l-21 18-38-3Z" fill={colors.surfaceContainerHigh} stroke={colors.onSurfaceVariant} strokeWidth={1.7} />
        <Path d="M133 77q19-14 43-7l19 11" fill="none" stroke={colors.accentFg} strokeWidth={2.5} />
        <Path d="m193 89 21-15 14 9-10 22-25 13-13-9Z" fill={colors.surfaceMuted} stroke={colors.onSurfaceVariant} strokeWidth={1.5} />
        <Path d="m196 100 15-11" stroke={colors.primary} strokeWidth={2.5} />
        <Path d="m216 75-7-19-15-2m14 3 13-9 9 1" fill="none" stroke={colors.onSurfaceVariant} strokeWidth={2.2} />
        <Path d="m211 53-6-14-10-3" fill="none" stroke={colors.onSurfaceMuted} strokeWidth={1.5} />
        <Path d="m190 33 12 2 2 6-14-3Z" fill={colors.onSurfaceMuted} />
        <Path d="m223 65 18 9-6 14-12-6Z" fill={colors.accentSurface} stroke={colors.accentFg} strokeWidth={1.5} />
        <Path d="m43 84-5 10 13 2" fill="none" stroke={colors.onSurfaceMuted} strokeWidth={1.5} />
        <Path d="m42 84 9 3" stroke={colors.accentFg} strokeWidth={2} />
      </G>
      <Path d="M26 177h268" stroke={colors.outlineVariant} strokeWidth={0.7} />
    </Svg>
  );
}
