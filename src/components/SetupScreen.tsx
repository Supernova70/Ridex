import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, fonts } from '@/theme';

export default function SetupScreen({ step, title, description, children, footer, onClose }: {
  step: string; title: string; description: string; children: ReactNode; footer: ReactNode; onClose: () => void;
}) {
  return (
    <SafeAreaView edges={['top', 'bottom']} style={s.screen}>
      <View style={s.header}>
        <Text style={s.brand}>RideX <Text style={s.context}>/ SETUP</Text></Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close setup" onPress={onClose}
          style={({ pressed }) => [s.close, pressed && s.pressed]}>
          <MaterialCommunityIcons name="close" size={24} color={colors.onSurface} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.step}>{step}</Text>
        <Text style={s.title}>{title}</Text>
        <Text style={s.description}>{description}</Text>
        <View style={s.details}>{children}</View>
      </ScrollView>
      <View style={s.footer}>{footer}</View>
    </SafeAreaView>
  );
}

export function SetupRow({ index, title, description }: { index: string; title: string; description: string }) {
  return <View style={s.row}>
    <Text style={s.index}>{index}</Text>
    <View style={s.rowText}><Text style={s.rowTitle}>{title}</Text><Text style={s.rowDescription}>{description}</Text></View>
  </View>;
}

export function SetupNote({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <Text accessibilityRole={error ? 'alert' : undefined} style={[s.note, error && s.error]}>{children}</Text>;
}

export function SetupSkip({ label = 'Not now', onPress }: { label?: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.skip, pressed && s.pressed]}>
    <Text style={s.skipText}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: { minHeight: 60, paddingLeft: 24, paddingRight: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brand: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.onSurface },
  context: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.6, color: colors.onSurfaceVariant },
  close: { width: 48, height: 48, borderRadius: 24, justifyContent: 'center', alignItems: 'center' },
  pressed: { opacity: 0.6 },
  content: { padding: 24, paddingBottom: 32 },
  step: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.3, color: colors.accentFg, marginBottom: 16 },
  title: { fontFamily: fonts.displayBold, fontSize: 36, letterSpacing: -1.2, color: colors.onSurface },
  description: { fontFamily: fonts.body, fontSize: 15, lineHeight: 24, marginTop: 16, color: colors.onSurfaceVariant },
  details: { marginTop: 28 },
  row: { flexDirection: 'row', gap: 20, paddingVertical: 22, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.outlineVariant },
  index: { fontFamily: fonts.mono, fontSize: 12, color: colors.accentFg, paddingTop: 3 },
  rowText: { flex: 1, gap: 7 },
  rowTitle: { fontFamily: fonts.bodyBold, fontSize: 16, color: colors.onSurface },
  rowDescription: { fontFamily: fonts.body, fontSize: 14, lineHeight: 22, color: colors.onSurfaceVariant },
  note: { fontFamily: fonts.body, fontSize: 13, lineHeight: 21, color: colors.onSurfaceVariant, marginVertical: 16 },
  error: { color: colors.error },
  footer: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 12, gap: 8 },
  skip: { minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  skipText: { fontFamily: fonts.bodyBold, fontSize: 14, color: colors.onSurfaceVariant },
});
