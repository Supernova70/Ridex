import { memo, useMemo } from 'react';
import { StyleProp, ViewStyle } from 'react-native';
import { SvgXml } from 'react-native-svg';

import { log } from '@/lib/log';
import { iconSvgs } from './icon-svgs';

export const iconNames = Object.keys(iconSvgs);

interface IconProps {
  /** Iconify name, e.g. 'solar:route-linear' or 'ph:map-pin'. mdi:* is not supported here. */
  name: string;
  /** Size in dp (square). */
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}

/**
 * Renders an embedded Iconify SVG (solar:/ph: sets) at a solid color.
 * The SVG templates use currentColor; this swaps it for the requested color.
 */
const Icon = memo(function Icon({ name, size = 20, color = '#f2eee9', style }: IconProps) {
  const xml = useMemo(() => {
    const raw = iconSvgs[name];
    if (!raw) {
      log.error('Icon', `Missing icon template: ${name}`);
      return null;
    }
    return raw.replace('width="1em" height="1em"', '').replace(/currentColor/g, color);
  }, [name, color]);

  if (!xml) return null;
  return <SvgXml xml={xml} width={size} height={size} style={style} />;
});

export default Icon;
