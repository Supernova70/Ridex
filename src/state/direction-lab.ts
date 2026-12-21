import { createStore } from 'zustand/vanilla';
import { DIRECTION_CLEAR_PACKET, DIRECTION_TRIALS } from '../ble/direction-diagnostics.ts';

const KEY = '@ridex/direction-lab/v1';
export const trials = DIRECTION_TRIALS.flatMap(group => group.tests);
export const statuses = ['observed', 'uncertain', 'skipped'] as const;
export const limits = { symbol: 80, direction: 48, blink: 32, unit: 16, digit: 16, notes: 500 };
type Fields = Record<keyof typeof limits, string> & { status: typeof statuses[number] };
type Result = Fields & { id: string; payload: string; savedAt: string };
type Progress = { selected: string; results: Record<string, Result> };
type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export const blank: Fields = {
  status: 'observed', symbol: '', direction: '', blink: '', unit: '', digit: '', notes: '',
};
const initial: Progress = { selected: trials[0].id, results: {} };

export function validFields(fields: Fields) {
  return statuses.includes(fields.status) &&
    (Object.keys(limits) as (keyof typeof limits)[]).every(key =>
      typeof fields[key] === 'string' && fields[key].length <= limits[key]) &&
    (fields.status !== 'observed' || fields.symbol.trim() !== '');
}

// Whitelist worksheet fields, including on restore. Never share arbitrary stored objects.
function result(id: string, payload: string, savedAt: string, fields: Fields): Result {
  const { status, symbol, direction, blink, unit, digit, notes } = fields;
  return { id, payload, savedAt, status, symbol, direction, blink, unit, digit, notes };
}

function restore(raw: string | null): Progress {
  if (raw === null) return initial;
  const data = JSON.parse(raw);
  if (!data?.results || typeof data.results !== 'object' || Array.isArray(data.results)) {
    throw new Error('Invalid worksheet');
  }
  const selected = trials.find(test => test.id === data.selected)?.id ?? initial.selected;
  const results: Progress['results'] = {};
  for (const { id, payload } of trials) {
    const row = data.results[id];
    if (row?.id === id && row.payload === payload && typeof row.savedAt === 'string' &&
        row.savedAt.length === 24 && Number.isFinite(Date.parse(row.savedAt)) &&
        new Date(row.savedAt).toISOString() === row.savedAt && validFields(row)) {
      results[id] = result(id, payload, row.savedAt, row);
    }
  }
  return { selected, results };
}

export function observedCount({ results }: Progress) {
  return Object.values(results).filter(row => row.status === 'observed').length;
}

export function exportResults(progress: Progress) {
  return JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), observed: observedCount(progress), total: trials.length,
    results: trials.filter(test => progress.results[test.id]).map(({ id, code, suffix, metres }) =>
      ({ ...progress.results[id], code, suffix, metres })),
  }, null, 2);
}

type Lab = {
  progress: Progress;
  phase: 'idle' | 'loading' | 'ready' | 'writing' | 'unavailable';
  error: string | null;
  drafts: Record<string, Fields>;
  confirmed: string | null;
  load(): Promise<void>;
  sent(lastSent: string | null, isVirtual: boolean): void;
  select(id: string): Promise<void>;
  edit(id: string, patch: Partial<Fields>): void;
  save(id: string): Promise<void>;
  reset(): Promise<void>;
};

// One store across tab remounts. Only publish durable progress after the write
// succeeds. Neither an unfinished draft nor proof of a send survives restart.
export function createDirectionLab(storage: Storage) {
  return createStore<Lab>((set, get) => {
    async function commit(progress: Progress, drafts: Lab['drafts'], reset = false) {
      const previous = get().phase;
      set({ phase: 'writing', error: null });
      try {
        if (reset) await storage.removeItem(KEY);
        else await storage.setItem(KEY, JSON.stringify(progress));
        set({ progress, drafts, phase: 'ready', ...(reset && { confirmed: null }) });
      } catch {
        set({ phase: previous, error: reset ? 'Reset failed. Try again.' : 'Could not save. Try again.' });
      }
    }

    return {
      progress: initial, phase: 'idle', error: null, drafts: {}, confirmed: null,
      async load() {
        if (get().phase !== 'idle' && get().phase !== 'unavailable') return;
        set({ phase: 'loading', error: null });
        try {
          const progress = restore(await storage.getItem(KEY));
          set({ progress, phase: 'ready' });
        } catch {
          set({ phase: 'unavailable', error: 'Could not read local results. Retry or reset the worksheet.' });
        }
      },
      sent(lastSent, isVirtual) {
        // Clearing the display after a trial does not erase its observation.
        if (!isVirtual && lastSent === DIRECTION_CLEAR_PACKET) return;
        const confirmed = isVirtual ? null : lastSent;
        if (get().confirmed !== confirmed) set({ confirmed });
      },
      async select(id) {
        const { phase, progress, drafts } = get();
        if (phase !== 'ready' || id === progress.selected || !trials.some(test => test.id === id)) return;
        await commit({ ...progress, selected: id }, drafts);
      },
      edit(id, patch) {
        const { phase, progress, drafts, confirmed } = get();
        if (phase !== 'ready' || progress.selected !== id || trials.find(t => t.id === id)?.payload !== confirmed) return;
        const fields = drafts[id] ?? progress.results[id] ?? blank;
        set({ drafts: { ...drafts, [id]: { ...fields, ...patch } } });
      },
      async save(id) {
        const { phase, progress, drafts, confirmed } = get();
        const test = trials.find(t => t.id === id);
        if (phase !== 'ready' || progress.selected !== id || !test || confirmed !== test.payload ||
            !drafts[id] || !validFields(drafts[id])) return;
        const row = result(id, test.payload, new Date().toISOString(), drafts[id]);
        const remaining = { ...drafts };
        delete remaining[id];
        await commit({ selected: id, results: { ...progress.results, [id]: row } }, remaining);
      },
      async reset() {
        const { phase } = get();
        if (phase !== 'ready' && phase !== 'unavailable') return;
        await commit(initial, {}, true);
      },
    };
  });
}
