import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import { Alert, Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { useStore } from 'zustand';

import { DIRECTION_CLEAR_PACKET, DIRECTION_TRIALS } from '@/ble/direction-diagnostics';
import {
  blank, createDirectionLab, exportResults, limits, observedCount, statuses, trials, validFields,
} from '@/state/direction-lab';
import { colors, fonts, radius, spacing, typography } from '@/theme';

const store = createDirectionLab(AsyncStorage);
// All packet tabs share one send history, including while Guided is unmounted.
export const recordDirectionSend = store.getState().sent;

function distanceLabel(packet: string) {
  return `${Number(packet.slice(2, 7))} ${packet[7] === 'k' ? 'km' : 'm'}`;
}

type Props = {
  busy: boolean;
  preview?: (label: string, payload: string) => void;
  isVirtual: boolean;
};

export default function DirectionLab({ busy, preview, isVirtual }: Props) {
  const lab = useStore(store);
  const { load, progress, phase, error } = lab;
  useEffect(() => { void load(); }, [load]);

  const locked = busy || phase === 'writing';
  const button = (text: string, action: () => void, disabled = false, active = false) => (
    <Pressable key={text} accessibilityRole="button" accessibilityState={{ disabled: locked || disabled, selected: active }}
      disabled={locked || disabled} onPress={action}
      style={({ pressed }) => [styles.button, active && styles.active, (pressed || locked || disabled) && styles.dim]}>
      <Text style={[styles.buttonText, active && styles.activeText]}>{text}</Text>
    </Pressable>
  );
  const reset = () => Alert.alert('Reset direction tests?', 'Delete all saved results, notes and progress on this device?', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Reset', style: 'destructive', onPress: () => void lab.reset() },
  ]);
  if (phase === 'idle' || phase === 'loading') return <Text style={styles.help}>Loading direction tests…</Text>;
  if (phase === 'unavailable') return (
    <View style={styles.lab}>
      <Text style={styles.error}>{error}</Text>
      <View style={styles.row}>{button('Retry', load)}{button('Reset', reset)}</View>
    </View>
  );

  const group = DIRECTION_TRIALS.find(g => g.tests.some(t => t.id === progress.selected))!;
  const { tests } = group;
  const index = tests.findIndex(t => t.id === progress.selected);
  const { id, code, suffix, observe, payload, compare } = tests[index];
  const label = `${id} · ${code} / ${suffix} · ${distanceLabel(payload)}`;
  const saved = progress.results[id];
  const draft = lab.drafts[id];
  const fields = draft ?? saved ?? blank;
  const matched = !!preview && !isVirtual && lab.confirmed === payload;
  const input = (key: keyof typeof limits, title: string, hint: string) => (
    <View style={styles.field}>
      <Text style={styles.help}>{title}</Text>
      <TextInput accessibilityLabel={title} value={fields[key]} onChangeText={value => lab.edit(id, { [key]: value })}
        placeholder={hint} placeholderTextColor={colors.onSurfaceVariant} editable={matched && !locked}
        maxLength={limits[key]} multiline={key === 'notes'} style={styles.input} />
    </View>
  );
  const share = async () => {
    try {
      await Share.share({ title: 'RideX direction tests', message: exportResults(progress) });
    } catch {
      Alert.alert('Could not share results', 'Your results are still saved on this device.');
    }
  };

  return (
    <View style={styles.lab}>
      <Text style={styles.title}>DIRECTION MAPPING · {observedCount(progress)}/{trials.length} observed</Text>
      {preview && <Text style={styles.help}>Clear first and between tests. Confirm the arrow disappears. All tests use 8:37 PM.</Text>}
      <View style={styles.row}>
        {DIRECTION_TRIALS.map(g => button(g.title, () => lab.select(g.tests[0].id), false, group === g))}
      </View>
      <Text style={styles.title}>{index + 1} / {tests.length}  ·  {label}</Text>
      <Text selectable style={styles.payload}>{payload}</Text>
      {preview && <Text style={styles.help}>{observe}</Text>}
      {preview && <View style={styles.row}>
        {button('Clear · 0 m', () => preview('T00 · Clear guidance · B / 0 m', DIRECTION_CLEAR_PACKET))}
        {compare && button(`Compare ${compare[1]} / ${compare.slice(-3)} · ${distanceLabel(compare)}`,
          () => preview(`Comparison for ${id} · ${distanceLabel(compare)}`, compare))}
        {button(`Preview ${id}`, () => preview(label, payload), false, true)}
      </View>}
      <View style={styles.row}>
        {button('Previous', () => lab.select(tests[index - 1].id), index === 0)}
        {button('Next', () => lab.select(tests[index + 1].id), index === tests.length - 1)}
      </View>
      <Text style={styles.help}>
        {!preview ? 'Connect to the bike to send tests and record results.'
          : isVirtual ? 'Virtual preview only. Connect to the bike to record results.'
          : matched ? `${id} sent. Record what the cluster showed, even if cleared.`
          : `Preview and send ${id} to the bike to record a result.`}
      </Text>
      {(matched || draft || saved) && (
        <View key={id} style={styles.form}>
          <Text style={styles.title}>{id} · {draft ? 'Unsaved changes' : saved ? `Saved · ${saved.status}` : 'Actual display'}</Text>
          <View style={styles.row}>
            {statuses.map(status => button(status[0].toUpperCase() + status.slice(1),
              () => lab.edit(id, { status }), !matched, fields.status === status))}
          </View>
          <View style={styles.row}>
            {input('symbol', fields.status === 'observed' ? 'Symbol (required)' : 'Symbol', 'Shape or “none”')}
            {input('direction', 'Direction', 'Left, up…')}
          </View>
          <View style={styles.row}>
            {input('blink', 'Blink', 'Yes, no…')}
            {input('unit', 'Unit', 'm, km…')}
            {input('digit', 'Digit', '0–9…')}
          </View>
          <View style={styles.row}>{input('notes', 'Notes', 'Displayed value, timing, changes…')}</View>
          {matched && button(`Save ${id}`, () => lab.save(id), !draft || !validFields(fields), true)}
        </View>
      )}
      {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <Text style={styles.help}>Stored on this device. Export includes saved notes.</Text>
      <View style={styles.row}>
        {button('Export JSON', share, !Object.keys(progress.results).length)}
        {button('Reset', reset)}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  lab: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, gap: spacing.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  form: { gap: spacing.sm },
  title: { fontFamily: fonts.monoBold, color: colors.onSurface, fontSize: 12 },
  payload: { ...typography.mono, color: colors.primary, fontFamily: fonts.monoBold },
  help: { ...typography.bodySmall, color: colors.onSurfaceVariant, lineHeight: 17 },
  error: { ...typography.bodySmall, color: colors.warning },
  button: {
    minHeight: 44, paddingHorizontal: spacing.sm, justifyContent: 'center', alignItems: 'center',
    borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.outline,
    backgroundColor: colors.background,
  },
  active: { backgroundColor: colors.primary },
  dim: { opacity: 0.45 },
  buttonText: { ...typography.bodySmall, color: colors.onSurface },
  activeText: { color: colors.onPrimary, fontFamily: fonts.bodyBold },
  field: { flex: 1, gap: spacing.xs },
  input: {
    ...typography.body, color: colors.onSurface, minHeight: 44, maxHeight: 120, padding: spacing.sm,
    borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.outline,
    backgroundColor: colors.surfaceContainerHigh,
  },
});
