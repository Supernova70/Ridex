// BikeSilhouette — generic side-profile motorcycle line-art.
// Single SVG, no fills (just strokes), so it composites nicely on dark
// surfaces and accepts an accent color. Sized via the width prop; height
// derives from the viewBox aspect.

import Svg, { Circle, Path } from 'react-native-svg';

import { colors } from '@/theme';

type Props = {
  width?: number;
  color?: string;
  accent?: string;     // brighter color for wheels/highlight
  strokeWidth?: number;
};

// viewBox sized so the bike sits comfortably in a 200x110 box.
const VB_W = 200;
const VB_H = 110;

export function BikeSilhouette({
  width = 200,
  color = colors.outlineVariant,
  accent = colors.primary,
  strokeWidth = 1.5,
}: Props) {
  const height = (width * VB_H) / VB_W;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${VB_W} ${VB_H}`}>
      {/* Rear wheel */}
      <Circle cx={42} cy={82} r={20} stroke={accent} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={42} cy={82} r={6} stroke={accent} strokeWidth={strokeWidth} fill="none" />
      {/* Front wheel */}
      <Circle cx={162} cy={82} r={20} stroke={accent} strokeWidth={strokeWidth} fill="none" />
      <Circle cx={162} cy={82} r={6} stroke={accent} strokeWidth={strokeWidth} fill="none" />

      {/* Frame: rear shock to seat to tank to fork */}
      <Path
        d="M42 82 L 60 50 L 110 50 L 130 38 L 150 38 L 162 82"
        stroke={color}
        strokeWidth={strokeWidth}
        fill="none"
        strokeLinejoin="miter"
      />
      {/* Tank/seat top */}
      <Path
        d="M 60 50 L 78 42 L 120 42 L 130 38"
        stroke={color}
        strokeWidth={strokeWidth}
        fill="none"
      />
      {/* Front fork */}
      <Path d="M 150 38 L 162 82" stroke={color} strokeWidth={strokeWidth} />
      {/* Handlebar */}
      <Path d="M 150 38 L 156 26 L 170 26" stroke={color} strokeWidth={strokeWidth} fill="none" />
      {/* Headlight */}
      <Path d="M 170 26 L 180 30 L 180 40 L 168 36 Z" stroke={accent} strokeWidth={strokeWidth} fill="none" />
      {/* Exhaust */}
      <Path d="M 70 82 L 30 88 L 26 96 L 50 96 L 60 88" stroke={color} strokeWidth={strokeWidth} fill="none" />
      {/* Engine block */}
      <Path d="M 88 62 L 118 62 L 118 78 L 88 78 Z" stroke={color} strokeWidth={strokeWidth} fill="none" />
      {/* Ground reference tick */}
      <Path d="M 12 104 L 188 104" stroke={color} strokeWidth={0.5} strokeDasharray="2,3" />
    </Svg>
  );
}
