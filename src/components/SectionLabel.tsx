import { StyleSheet, Text, View } from 'react-native';

import { colors, typography } from '@/theme';

interface SectionLabelProps {
  children: string;
  trailingText?: string;
}

/** Uppercase mono index label — "01 / BIKE CONNECTION". */
export default function SectionLabel({ children, trailingText }: SectionLabelProps) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{children}</Text>
      {trailingText ? <Text style={styles.trailing}>{trailingText}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 16,
  },
  label: {
    ...typography.eyebrow,
    color: colors.onSurfaceVariant,
    textTransform: 'uppercase',
  },
  trailing: {
    ...typography.eyebrowSmall,
    color: colors.primary,
    textTransform: 'uppercase',
  },
});
