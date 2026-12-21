// npm run test:direction-lab
import assert from 'node:assert/strict';
import test from 'node:test';
import asyncStoragePackage from '@react-native-async-storage/async-storage';
import { DIRECTION_CLEAR_PACKET } from '../src/ble/direction-diagnostics.ts';
import { createDirectionLab, exportResults, observedCount, trials } from '../src/state/direction-lab.ts';

// Run the installed AsyncStorage web adapter with isolated, synchronous backing
// storage. The tests use the same load/save/reset and export code as Settings.
const storage = asyncStoragePackage.default;
function fixture() {
  const disk = new Map();
  globalThis.window = { localStorage: {
    getItem: key => disk.get(key) ?? null,
    setItem: (key, value) => disk.set(key, value),
    removeItem: key => disk.delete(key),
  } };
  return disk;
}
const first = trials[0];
const km = trials.find(t => t.id === 'K02');
const actual = {
  symbol: 'split arrow', direction: 'right', blink: 'no', unit: 'km', digit: '0', notes: '1.5\nunchanged',
};

test('exact physical payload only; clear preserves proof, comparison and virtual invalidate it', async () => {
  const disk = fixture();
  const lab = createDirectionLab(storage).getState;
  await lab().load();
  const { sent, edit, save } = lab();
  sent(DIRECTION_CLEAR_PACKET, false);
  edit(first.id, actual);
  await save(first.id);
  assert.equal(disk.size, 0);
  sent(first.payload, false);
  edit(first.id, actual);
  for (const wrong of [first.compare, first.payload.slice(0, -1) + '1', km.payload, null]) {
    sent(wrong, false);
    sent(DIRECTION_CLEAR_PACKET, false);
    await save(first.id);
    assert.equal(disk.size, 0);
  }
  sent(first.payload, true);
  edit(first.id, { notes: 'virtual' });
  await save(first.id);
  assert.equal(disk.size, 0);
  sent(first.payload, false);
  sent(DIRECTION_CLEAR_PACKET, false);
  await save(first.id);
  assert.equal(lab().progress.results[first.id].notes, actual.notes);
  assert.equal(observedCount(lab().progress), 1);
});

test('a clear cannot revive an old send after reset or a changed link', async () => {
  fixture();
  const lab = createDirectionLab(storage).getState;
  await lab().load();
  const { sent, edit, reset, save } = lab();
  sent(first.payload, false);
  edit(first.id, actual);
  await reset();
  assert.equal(lab().confirmed, null);
  sent(DIRECTION_CLEAR_PACKET, false);
  edit(first.id, actual);
  assert.deepEqual(lab().drafts, {});
  sent(first.payload, false);
  edit(first.id, actual);
  sent(null, false);
  sent(DIRECTION_CLEAR_PACKET, false);
  await save(first.id);
  assert.deepEqual(lab().progress.results, {});
  assert.equal(lab().drafts[first.id].symbol, actual.symbol);
});

test('resume by stable ID, keep drafts separate, export only saved results, count only observed', async () => {
  fixture();
  const lab = createDirectionLab(storage).getState;
  const { load, sent, edit, select, save } = lab();
  await load();
  sent(first.payload, false);
  edit(first.id, { symbol: '   ' });
  await save(first.id);
  assert.equal(observedCount(lab().progress), 0);
  edit(first.id, { symbol: 'straight', status: 'uncertain' });
  await save(first.id);
  assert.equal(observedCount(lab().progress), 0);
  edit(first.id, { status: 'skipped' });
  await save(first.id);
  assert.equal(observedCount(lab().progress), 0);
  edit(first.id, { notes: 'unfinished' });
  await select(km.id);
  await save(first.id);
  sent(km.payload, false);
  edit(first.id, { notes: 'stale event' });
  assert.equal(lab().drafts[first.id].notes, 'unfinished');
  edit(km.id, actual);
  await save(km.id);
  const restored = createDirectionLab(storage).getState;
  await restored().load();
  assert.equal(restored().progress.selected, km.id);
  assert.deepEqual(restored().drafts, {});
  assert.equal(restored().confirmed, null);
  const report = JSON.parse(exportResults(restored().progress));
  assert.equal(report.total, trials.length);
  assert.equal(report.observed, 1);
  assert.equal(report.results.length, 2);
  assert.equal(report.results[0].status, 'skipped');
  assert.equal(report.results[0].notes, '');
  assert.equal(report.results[1].payload, km.payload);
  for (const [key, value] of Object.entries(actual)) assert.equal(report.results[1][key], value);
});

test('both experimental kilometre trials retain the exact wire field and cannot be confused', async () => {
  fixture();
  const lab = createDirectionLab(storage).getState;
  await lab().load();
  const { sent, edit, select, save } = lab();
  const kmTrials = trials.filter(test => test.payload[7] === 'k');
  assert.deepEqual(kmTrials.map(test => test.metres), [1000, 1500]);
  for (const trial of kmTrials) {
    await select(trial.id);
    sent(trial.payload, false);
    edit(trial.id, actual);
    sent(trial.payload.replace('k', '1'), false);
    await save(trial.id);
    assert.equal(lab().progress.results[trial.id], undefined);
    sent(trial.payload, false);
    await save(trial.id);
  }
  const report = JSON.parse(exportResults(lab().progress));
  assert.deepEqual(report.results.map(row => row.payload), kmTrials.map(trial => trial.payload));
});

test('corrupt or outdated results never attach to a different packet or leak extra fields', async () => {
  const disk = fixture();
  const lab = createDirectionLab(storage).getState;
  await lab().load();
  await lab().select(km.id);
  const [key] = disk.keys();
  const rows = trials.slice(0, 7).map(({ id, payload }) => ({
    ...actual, id, payload, status: 'observed', savedAt: new Date().toISOString(), extra: 'not for export',
  }));
  rows[1].payload = rows[0].payload;
  rows[2].status = 'invalid';
  rows[3].digit = 42;
  rows[4].notes = 'x'.repeat(501);
  rows[5].savedAt = 'invalid';
  rows[6].savedAt = '2024-02-31T00:00:00.000Z';
  const results = Object.fromEntries(rows.map(row => [row.id, row]));
  await storage.setItem(key, JSON.stringify({ selected: 'obsolete', results: { ...results, obsolete: rows[0] } }));
  const restored = createDirectionLab(storage).getState;
  await restored().load();
  assert.equal(restored().progress.selected, first.id);
  const report = JSON.parse(exportResults(restored().progress));
  assert.deepEqual(report.results.map(r => r.id), [first.id]);
  assert.equal(report.results[0].extra, undefined);
});

test('remounts and duplicate taps cannot overlap hydration, save or reset', async () => {
  const disk = fixture();
  let reads = 0, writes = 0;
  const lab = createDirectionLab({
    ...storage,
    getItem(key) { reads++; return storage.getItem(key); },
    setItem(key, value) { writes++; return storage.setItem(key, value); },
  }).getState;
  const { load, select, save, reset, sent, edit } = lab();
  await Promise.all([load(), load(), select(km.id), reset()]);
  assert.equal(reads, 1);
  assert.equal(writes, 0);
  sent(first.payload, false);
  edit(first.id, actual);
  await Promise.all([save(first.id), save(first.id), load(), reset(), select(km.id)]);
  assert.equal(writes, 1);
  assert.equal(reads, 1);
  assert.equal(lab().progress.selected, first.id);
  assert.equal(disk.size, 1);
  await Promise.all([reset(), select(km.id)]);
  assert.equal(disk.size, 0);
  assert.equal(observedCount(lab().progress), 0);
});

test('broken reads block mutations; failed saves and resets retain the previous state', async () => {
  const disk = fixture();
  const lab = createDirectionLab(storage).getState;
  const { load, sent, edit, save, reset } = lab();
  await load();
  sent(first.payload, false);
  edit(first.id, actual);
  const local = window.localStorage;
  const fail = () => { throw Error('storage unavailable'); };
  window.localStorage = { ...local, setItem: fail };
  await save(first.id);
  assert.ok(lab().error);
  assert.equal(lab().drafts[first.id].symbol, actual.symbol);
  assert.equal(observedCount(lab().progress), 0);
  window.localStorage = local;
  await save(first.id);
  assert.equal(lab().error, null);
  window.localStorage = { ...local, removeItem: fail };
  await reset();
  assert.equal(observedCount(lab().progress), 1);
  assert.equal(lab().confirmed, first.payload);
  const [key] = disk.keys();
  await storage.setItem(key, '{');
  const restored = createDirectionLab(storage).getState;
  await restored().load();
  await restored().reset();
  assert.equal(restored().phase, 'unavailable');
  await restored().select(km.id);
  assert.equal(disk.get(key), '{');
  window.localStorage = local;
  await restored().reset();
  assert.equal(restored().phase, 'ready');
  assert.equal(disk.size, 0);
});
