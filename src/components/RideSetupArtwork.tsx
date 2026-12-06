import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect, Circle, G } from 'react-native-svg';
import { colors, fonts } from '@/theme';

/** An illustrative road and cluster, never presented as live navigation data. */
function RideSetupArtwork({ bluetooth }: { bluetooth: boolean }) {
  return (
    <View style={styles.art} accessible accessibilityLabel={bluetooth ? 'Illustration of turn guidance reaching the motorcycle display' : 'Illustration of a road leading to your next turn'}>
      <Svg width="100%" height="100%" viewBox="0 0 360 230">
        <Path d="M-30 220 C95 190 42 82 162 94 S257 166 390 20" fill="none" stroke={colors.surfaceContainerHigh} strokeWidth={64} />
        <Path d="M-30 220 C95 190 42 82 162 94 S257 166 390 20" fill="none" stroke={colors.outline} strokeWidth={1} strokeDasharray="5 9" />
        <Path d="M15 205 C87 180 64 105 137 95" fill="none" stroke={colors.primary} strokeWidth={4} strokeLinecap="round" />
        <Circle cx={16} cy={204} r={6} fill={colors.onSurface} />
        <G transform="translate(155 42)">
          <Rect width={180} height={118} rx={22} fill={colors.background} stroke={colors.outline} strokeWidth={1.5} />
          <Rect x={7} y={7} width={166} height={104} rx={17} fill={colors.surfaceContainer} />
          <Path d="M35 79 V44 Q35 34 45 34 H71 M59 22 L72 34 L59 46" fill="none" stroke={colors.primary} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M95 34 H148 M95 47 H130 M95 78 H141 M95 87 H118" stroke={colors.onSurfaceVariant} strokeWidth={3} strokeLinecap="round" />
          <Circle cx={152} cy={94} r={3} fill={bluetooth ? colors.secondary : colors.primary} />
        </G>
        {bluetooth ? <Path d="M115 40 L131 54 L115 68 V27 L131 40 L115 54 L105 64 M105 31 L115 40" fill="none" stroke={colors.primary} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /> : null}
      </Svg>
      <Text style={styles.caption}>{bluetooth ? 'PHONE → BIKE' : 'YOUR NEXT TURN. AT A GLANCE.'}</Text>
    </View>
  );
}
export default memo(RideSetupArtwork);
const styles = StyleSheet.create({
  art: { height: 240, marginVertical: 16 },
  caption: { position: 'absolute', bottom: 0, right: 0, fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.5, color: colors.onSurfaceMuted },
});
