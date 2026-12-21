import type { BleLifecycleEvent } from './client';

const HISTORY_LIMIT = 40;
type Entry = { at: number; event: string; detail: string; payload?: string };

function describe(payload?: string) {
  if (!payload || !/^1[A-Za-z](?:\d{5}1|(?:\d{5}|\d{3}\.\d)k)\d{2}[AP]\d{2}[MK]\d{3}$/.test(payload)) return null;
  const distance = Number(payload.slice(2, 7));
  return `${payload[1]} · ${distance} ${payload[7] === 'k' ? 'km' : 'm'} · ${payload.slice(13)}`;
}

/** Small session window. No device names, arbitrary peer values, coordinates or wall clocks in exports. */
export class LinkDiagnostics {
  private rows: Entry[] = [];
  private lastWrite: number | null = null;
  private lastFeedback: number | null = null;
  private failures = 0;
  private waitingSince: number | null = null;
  private pendingWrites = 0;
  private retry = '';
  private monitoring = false;

  private add(row: Entry) {
    if (this.rows.length === HISTORY_LIMIT) this.rows.shift();
    this.rows.push(row);
  }

  private resetLink() {
    this.lastWrite = this.lastFeedback = this.waitingSince = null;
    this.failures = this.pendingWrites = 0;
    this.monitoring = false;
  }

  clear() { this.rows = []; }

  record(event: BleLifecycleEvent, at = Date.now()) {
    switch (event.type) {
      case 'packet': {
        const value = event.kind === 'identity' ? undefined : event.payload;
        const detail = describe(value);
        this.add({ at, event: event.success ? 'TX' : 'TX failed', detail: detail ?? event.kind,
          payload: detail ? value : undefined });
        this.failures = event.success ? 0 : this.failures + 1;
        if (event.success) {
          this.lastWrite = at;
          if (this.monitoring) {
            this.waitingSince ??= at;
            this.pendingWrites++;
          }
        }
        break;
      }
      case 'reconnectScheduled':
        this.retry = `Retry ${event.attempt} scheduled in ${event.delayMs / 1000}s`;
        this.add({ at, event: 'Link', detail: this.retry });
        break;
      case 'reconnectStopped':
      case 'connectStarted':
      case 'connectError':
      case 'connected':
      case 'disconnected':
        this.retry = '';
        this.resetLink();
        this.add({ at, event: 'Link', detail: event.type });
        break;
    }
  }

  monitor(active: boolean) {
    this.monitoring = active;
    this.waitingSince = this.lastFeedback = null;
    this.pendingWrites = 0;
  }

  received(kind: 'notification' | 'indication', hex: string, at = Date.now()) {
    const known = kind === 'indication' ? hex === '19' : /^(0a653539910a|0a653538920a)$/.test(hex);
    this.add({ at, event: 'RX', detail: `${kind} · ${known ? hex : 'unrecognized'}` });
    if (this.monitoring && kind === 'indication' && known) {
      this.lastFeedback = at;
      this.waitingSince = null;
      this.pendingWrites = 0;
    }
  }

  snapshot(at = Date.now()) {
    const age = (time: number | null) => time == null ? null : Math.max(0, at - time);
    const txAge = age(this.lastWrite);
    const quiet = this.monitoring && this.pendingWrites >= 3 && this.waitingSince !== null &&
      at - this.waitingSince >= 5000 && txAge !== null && txAge < 5000;
    const status = this.retry || (this.failures ? `Write failures: ${this.failures}`
      : quiet ? 'No recent indication during writes' : txAge == null ? 'No writes yet'
      : txAge < 5000 ? 'Sending' : 'Idle');
    return { status, txAge, rxAge: age(this.lastFeedback), rows: this.rows.slice().reverse() };
  }

  export(at = Date.now()) {
    return JSON.stringify({ version: 1, events: this.rows.map(({ at: time, event, detail }) =>
      ({ ageMs: Math.max(0, at - time), event, detail })) }, null, 2);
  }
}

export const linkDiagnostics = new LinkDiagnostics();
