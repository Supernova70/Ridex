import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import ts from 'typescript';
import { create } from 'zustand';
import * as codec from '../src/ble/nav-packet.ts';
import * as types from '../src/ble/types.ts';

const source = readFileSync(new URL('../src/ble/client.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const load = new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText);
const storeSource = readFileSync(new URL('../src/state/connection.ts', import.meta.url), 'utf8');
const loadStore = new Function('require', 'exports', ts.transpileModule(storeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText);
const frame = '1g00030108P37M000';
const eta = new Date(2026, 0, 1, 20, 37).getTime();

function bike(id = 'A') {
  return {
    id, writes: [], transactions: [], cancellations: 0, discoveries: 0,
    async discoverAllServicesAndCharacteristics() { this.discoveries++; return this; },
    async cancelConnection() { this.cancellations++; },
    async writeCharacteristicWithoutResponseForService(service, characteristic, encoded, transaction) {
      assert.equal(service, types.BLE_SERVICE_UUID);
      assert.equal(characteristic, types.BLE_WRITE_CHAR_UUID);
      this.writes.push(Buffer.from(encoded, 'base64').toString('ascii'));
      this.transactions.push(transaction);
      return this.write?.();
    },
  };
}

function harness(native = { Platform: { OS: 'ios' } }) {
  const ble = {}, timers = new Map(), events = [], monitors = [], attempts = [], cancelled = [];
  const radio = {
    connect: bike,
    stopped: 0, cancelledTransactions: [],
    async cancelTransaction(transaction) { this.cancelledTransactions.push(transaction); },
    async connectToDevice(id) { attempts.push(id); return this.connect(id); },
    async cancelDeviceConnection(id) { cancelled.push(id); },
    onDeviceDisconnected(id, callback) {
      const monitor = { id, callback, removed: false, remove() { this.removed = true; } };
      monitors.push(monitor);
      return monitor;
    },
    async state() { return 'on'; },
    async startDeviceScan(_, options, callback) { this.scan = callback; },
    async stopDeviceScan() { this.stopped++; },
    async destroy() { this.destroyed = true; },
  };
  const mocks = {
    'react-native-ble-plx': { BleManager: class { constructor() { return radio; } }, State: { PoweredOn: 'on' } },
    'react-native': native,
    '@/lib/log': { log: { info() {}, warn() {}, error() {} } },
    buffer: { Buffer }, './types': types, './nav-packet': codec,
  };
  let next = 0;
  load(name => mocks[name], ble, (callback, ms) => {
    timers.set(++next, { callback, ms });
    return next;
  }, key => timers.delete(key));
  ble.subscribeToLifecycle(event => events.push(event));
  const store = {};
  loadStore(name => ({
    zustand: { create }, '@/ble/client': ble, '@/ble/nav-packet': codec,
    '@/state/telemetry': { useTelemetry: { getState: () => ({ hasManeuver: false }) } },
  })[name] ?? mocks[name], store);
  return {
    ble, radio, monitors, attempts, cancelled, timers, events, state: store.useConnection.getState,
    of: type => events.filter(event => event.type === type),
    drop: () => monitors.at(-1).callback(null, null),
    async fire(delay) {
      const pending = [...timers].filter(([, timer]) => timer.ms === delay);
      assert.equal(pending.length, 1, `expected one ${delay}ms timer`);
      const [[key, timer]] = pending;
      timers.delete(key);
      timer.callback();
      await flush();
    },
  };
}

test('scan asks only for applicable Android permissions and rejects incomplete grants', async () => {
  for (const version of [30, 31, 35]) {
    let requested;
    let allow = false;
    const h = harness({
      Platform: { OS: 'android', Version: version },
      PermissionsAndroid: {
        PERMISSIONS: { BLUETOOTH_SCAN: 'scan', BLUETOOTH_CONNECT: 'connect', ACCESS_FINE_LOCATION: 'fine' },
        RESULTS: { GRANTED: 'granted' },
        async requestMultiple(keys) {
          requested = keys;
          return allow ? Object.fromEntries(keys.map(key => [key, 'granted'])) : {};
        },
      },
    });
    h.state().startScan();
    await flush();
    assert.deepEqual(requested, version < 31 ? ['fine'] : ['scan', 'connect', 'fine']);
    assert.match(h.state().scanError, /denied/);
    assert.equal(h.radio.scan, undefined);
    allow = true;
    await h.ble.startScan(assert.fail, assert.fail);
    assert.equal(h.state().status, 'scanning');
    await h.ble.stopScan();
  }
});

test('a dropped link gets exactly five backed-off attempts, with no duplicate monitor work', async () => {
  const h = harness();
  await h.ble.connectToDevice('A');
  h.radio.connect = () => { throw Error('unavailable'); };
  h.drop();
  h.drop();
  assert.equal(h.of('disconnected').length, 1);
  const delays = [1000, 2000, 4000, 8000, 16000];
  for (const [index, delay] of delays.entries()) {
    assert.equal(h.state().reconnectAttempt, index + 1);
    await h.fire(delay);
  }
  assert.equal(h.state().reconnectAttempt, 0);
  assert.deepEqual(h.of('reconnectScheduled'), delays.map((delayMs, index) => ({
    type: 'reconnectScheduled', attempt: index + 1, delayMs,
  })));
  assert.equal(h.of('connectError').length, 5);
  assert.equal(h.of('reconnectStopped').length, 1);
  assert.deepEqual(h.attempts, Array(6).fill('A'));
  assert.equal(h.timers.size, 0);
});

test('discovery failure, disconnect and timeout release partial links; only success resets backoff', async () => {
  const h = harness();
  await h.ble.connectToDevice('A');
  const first = bike(), second = bike(), third = bike();
  const late = Promise.withResolvers();
  first.discoverAllServicesAndCharacteristics = async () => { throw Error('no service'); };
  second.discoverAllServicesAndCharacteristics = third.discoverAllServicesAndCharacteristics = () => late.promise;
  h.drop();
  h.radio.connect = () => first;
  await h.fire(1000);
  h.radio.connect = () => second;
  await h.fire(2000);
  h.drop();
  await flush();
  h.radio.connect = () => third;
  await h.fire(4000);
  await h.fire(15000);
  assert.deepEqual([first, second, third].map(device => device.cancellations), [1, 1, 1]);
  assert.ok(h.monitors.every(monitor => monitor.removed));
  h.radio.connect = bike;
  await h.fire(8000);
  const active = h.ble.getConnectedDevice();
  assert.ok(active);
  late.resolve();
  await flush();
  assert.equal(h.ble.getConnectedDevice(), active);
  assert.equal(h.of('connected').length, 2);
  h.drop();
  assert.equal(h.of('reconnectScheduled').at(-1).attempt, 1);
});

test('manual cancellation invalidates even a queued timer and a reentrant disconnect event', async () => {
  const h = harness();
  await h.ble.connectToDevice('A');
  h.drop();
  const [queued] = h.timers.values();
  assert.equal(h.state().reconnectAttempt, 1);
  await h.state().disconnect();
  assert.equal(h.state().reconnectAttempt, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.of('reconnectStopped').length, 1);
  await h.ble.connectToDevice('B');
  queued.callback();
  h.ble.subscribeToLifecycle(event => { if (event.type === 'disconnected') void h.ble.disconnect(); });
  h.drop();
  await flush();
  assert.deepEqual(h.attempts, ['A', 'B']);
  assert.equal(h.timers.size, 0);
});

test('virtual-mode stopScan + disconnect cancels an in-flight retry and releases a late device', async () => {
  const h = harness(), pending = Promise.withResolvers(), stale = bike();
  await h.ble.connectToDevice('A');
  h.drop();
  h.radio.connect = () => pending.promise;
  await h.fire(1000);
  void h.ble.stopScan();
  assert.equal(h.state().reconnectAttempt, 1);
  await h.state().disconnect();
  assert.equal(h.state().reconnectAttempt, 0);
  assert.deepEqual(h.cancelled, ['A']);
  pending.resolve(stale);
  await flush();
  assert.equal(stale.discoveries, 0);
  assert.equal(stale.cancellations, 1);
  assert.equal(h.ble.isConnected(), false);
  assert.equal(h.of('connectError').length, 0);
  assert.equal(h.of('reconnectStopped').length, 1);
  assert.equal(h.timers.size, 0);
});

test('a new owner supersedes discovery; old callbacks and late cleanup cannot disconnect the new bike', async () => {
  const h = harness(), pending = Promise.withResolvers(), closing = Promise.withResolvers();
  const old = bike();
  old.discoverAllServicesAndCharacteristics = () => pending.promise;
  old.cancelConnection = () => closing.promise;
  h.radio.connect = () => old;
  const cancelled = assert.rejects(h.ble.connectToDevice('A'), /cancelled/);
  await flush();
  await assert.rejects(h.ble.writeDiagnosticString(frame), /not connected/);
  h.radio.connect = bike;
  const next = await h.ble.connectToDevice('B');
  await cancelled;
  pending.resolve();
  closing.reject(Error('late cleanup failure'));
  h.monitors[0].callback(null, next);
  await flush();
  assert.equal(h.ble.getConnectedDevice(), next);
  assert.equal(h.of('connected').length, 1);
  assert.equal(h.of('connectError').length, 0);
  assert.equal(h.timers.size, 0);
});

test('same-ID replacement waits for cancellation and ignores a stale native connect result', async () => {
  const h = harness(), pending = Promise.withResolvers(), closing = Promise.withResolvers();
  const stale = bike();
  h.radio.connect = () => pending.promise;
  h.radio.cancelDeviceConnection = () => closing.promise;
  const cancelled = assert.rejects(h.ble.connectToDevice('A'), /cancelled/);
  await flush();
  h.radio.connect = bike;
  const connecting = h.ble.connectToDevice('A');
  await cancelled;
  assert.deepEqual(h.attempts, ['A']);
  closing.resolve();
  const current = await connecting;
  pending.resolve(stale);
  await flush();
  assert.equal(stale.cancellations, 0, 'PLX cancels by ID, which would cancel the replacement');
  assert.equal(stale.discoveries, 0);
  assert.equal(h.ble.getConnectedDevice(), current);
});

test('scan and destroy cancel recovery, including late scan startup and callbacks', async () => {
  const h = harness(), state = Promise.withResolvers();
  await h.ble.connectToDevice('A');
  h.drop();
  await h.ble.startScan(assert.fail, assert.fail);
  const staleScan = h.radio.scan;
  h.radio.state = () => state.promise;
  const starting = h.ble.startScan(assert.fail, assert.fail);
  await flush();
  await h.ble.stopScan();
  state.resolve('on');
  await starting;
  staleScan(null, { id: 'B', name: 'ADJS1_B' });
  assert.equal(h.of('scanStarted').length, 1);
  assert.equal(h.of('deviceDiscovered').length, 0);
  assert.equal(h.timers.size, 0);
  await h.ble.connectToDevice('B');
  h.drop();
  const discovery = Promise.withResolvers();
  h.radio.connect = id => ({ ...bike(id), discoverAllServicesAndCharacteristics: () => discovery.promise });
  await h.fire(1000);
  await h.ble.destroyManager();
  discovery.reject(Error('destroyed'));
  await flush();
  assert.ok(h.radio.destroyed);
  assert.equal(h.of('connectError').length, 0);
  assert.equal(h.timers.size, 0);
});

test('old link writes and callbacks are ignored even when PLX reuses the same device object', async () => {
  const h = harness(), pending = Promise.withResolvers(), failed = Promise.withResolvers();
  const device = await h.ble.connectToDevice('A');
  device.write = () => pending.promise;
  const success = assert.rejects(h.ble.writeNavPacket('i', 30, eta), /link closed/);
  device.write = () => failed.promise;
  const failure = assert.rejects(h.ble.writeDiagnosticString(frame), /link closed/);
  h.drop();
  await Promise.all([success, failure]);
  assert.deepEqual(h.radio.cancelledTransactions, device.transactions);
  assert.equal(new Set(device.transactions).size, 2);
  h.radio.connect = () => device;
  await h.fire(1000);
  h.monitors[0].callback(null, device);
  pending.resolve();
  failed.reject(Error('old write'));
  await flush();
  assert.equal(h.ble.getConnectedDevice(), device);
  assert.equal(h.of('packet').length, 0);
  assert.equal(h.of('writeError').length, 0);
  const closing = h.ble.disconnect();
  await assert.rejects(h.ble.writeUserPacket('PrivateName'), /not connected/);
  await closing;
  assert.equal(device.writes.length, 2);
});

test('hung writes are cancelled individually and the next success clears degraded status', async () => {
  const h = harness(), pending = Promise.withResolvers();
  const device = await h.ble.connectToDevice('A');
  device.write = () => pending.promise;
  for (let i = 0; i < 5; i++) {
    const failure = assert.rejects(h.ble.writeNavPacket('i', 30, eta), /timed out/);
    await h.fire(5000);
    await failure;
  }
  assert.deepEqual(h.radio.cancelledTransactions, device.transactions);
  assert.equal(h.state().writeDegraded, true);
  assert.equal(h.state().status, 'connected');
  device.write = undefined;
  await h.ble.writeNavPacket('i', 30, eta);
  assert.equal(h.state().writeDegraded, false);
  pending.resolve();
  await flush();
  assert.equal(h.of('writeRecovered').length, 1);
  assert.equal(h.of('packet').length, 6);
  assert.equal(h.timers.size, 0);
});

test('scan rejection releases the native listener and a late scan cannot disconnect a recovered bike', async () => {
  const h = harness();
  h.radio.startDeviceScan = async (_, __, callback) => {
    h.radio.scan = callback;
    throw Error('scan unavailable');
  };
  h.state().startScan();
  await flush();
  assert.equal(h.radio.stopped, 1);
  assert.equal(h.state().scanError, 'scan unavailable');
  assert.equal(h.state().status, 'idle');
  assert.equal(h.timers.size, 0);
  h.radio.scan(null, { id: 'stale', name: 'ADJS1_stale' });
  assert.deepEqual(h.state().devices, []);
  await h.state().connect('A');
  h.drop();
  await h.fire(1000);
  h.state().startScan();
  await flush();
  assert.equal(h.state().status, 'connected');
  assert.equal(h.state().linkGeneration, 2);
  assert.equal(h.ble.getConnectedDevice().id, 'A');
  await h.ble.destroyManager();
  assert.equal(h.state().status, 'disconnected');
  assert.equal(h.state().deviceId, null);
});

test('unresponsive native scan cleanup cannot stall a requested connection or resurrect an old scan', async () => {
  const h = harness(), pending = Promise.withResolvers();
  h.radio.stopDeviceScan = () => pending.promise;
  await h.ble.startScan(assert.fail, assert.fail);
  const connecting = h.state().connect('A');
  assert.deepEqual(h.attempts, []);
  await h.fire(3000);
  await connecting;
  pending.resolve();
  await flush();
  h.radio.scan(null, { id: 'B', name: 'ADJS1_B' });
  assert.equal(h.state().status, 'connected');
  assert.equal(h.state().deviceId, 'A');
  assert.deepEqual(h.state().devices, []);
  assert.equal(h.timers.size, 0);
});

test('concurrent disconnects share cleanup and cannot strand the store in disconnecting', async () => {
  const h = harness(), pending = Promise.withResolvers();
  const device = await h.ble.connectToDevice('A');
  device.cancelConnection = () => pending.promise;
  const first = h.state().disconnect(), second = h.state().disconnect();
  assert.equal(h.state().status, 'disconnecting');
  pending.resolve();
  await Promise.all([first, second]);
  assert.equal(h.of('disconnected').length, 1);
  assert.equal(h.state().status, 'disconnected');
  assert.equal(h.state().deviceId, null);
  assert.equal(h.timers.size, 0);
});

test('only settled writes report ASCII frames, identity remains private on success and failure', async () => {
  const h = harness(), pending = Promise.withResolvers();
  const device = await h.ble.connectToDevice('A');
  await assert.rejects(h.ble.writeDiagnosticString('invalid'));
  device.write = () => pending.promise;
  const nav = h.ble.writeNavPacket('i', 30, eta);
  await flush();
  assert.deepEqual(device.writes, [`\n${frame}\n`]);
  assert.deepEqual(h.of('packet'), []);
  pending.resolve();
  await nav;
  device.write = () => { throw Error('write failure'); };
  await assert.rejects(h.ble.writeDiagnosticString(frame), /write failure/);
  device.write = () => { throw Error('PrivateName'); };
  await assert.rejects(h.ble.writeUserPacket('PrivateName'));
  device.write = undefined;
  await h.ble.writeUserPacket('PrivateName');
  assert.equal(await h.ble.writeDiagnosticPacket('g', 30, eta, '000'), frame);
  assert.deepEqual(h.of('packet'), [
    { type: 'packet', kind: 'navigation', payload: frame, success: true },
    { type: 'packet', kind: 'diagnostic', payload: frame, success: false },
    { type: 'packet', kind: 'identity', success: false },
    { type: 'packet', kind: 'identity', success: true },
    { type: 'packet', kind: 'diagnostic', payload: frame, success: true },
  ]);
  assert.deepEqual(h.of('writeError').map(e => e.consecutiveFailures), [1, 2]);
  assert.equal(h.of('writeRecovered').length, 1);
  assert.equal(JSON.stringify(h.events.filter(e => e.type !== 'connected')).includes('PrivateName'), false);
});
