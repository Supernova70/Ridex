import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as packetCodec from '../src/ble/nav-packet.ts';
import * as parser from '../src/services/nav-bridge/parser.ts';

function harness(file, mocks) {
  const timers = new Map(); let timerId=0;
  const logger={info(){},debug(){},warn(){},error(...args){errors.push(args);}};
  const errors=[];
  const output=ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},
  }).outputText;
  const module={exports:{}};
  const require=name=>{
    if(name==='@/lib/log')return {log:logger};
    if(!(name in mocks))throw new Error(`Unmocked dependency ${name}`);
    return mocks[name];
  };
  const schedule=callback=>{const id=++timerId;timers.set(id,callback);return id;};
  new Function('require','module','exports','setTimeout','clearTimeout','setInterval','clearInterval',output)(require,module,module.exports,schedule,id=>timers.delete(id),schedule,id=>timers.delete(id));
  return {api:module.exports,timers,errors,fire(){const callbacks=[...timers.values()];timers.clear();callbacks.forEach(callback=>callback());}};
}
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};

// Adapter filtering, deferred startup, stale posts, replacement/removal races,
// and cleanup failure isolation are exercised through the real listener module.
const callbacks={};let writes=0,suspensions=0,stops=0,foregroundStops=0,replays=0,throwOnRemove=false,removalCleanups=0;
const native={
 isNotificationPermissionGranted:()=>true,setAllowedPackages(){},startForegroundBridge(){},
 stopForegroundBridge(){foregroundStops++;},replayActiveNotifications(){replays++;},
 addListener(event,callback){callbacks[event]=callback;return {remove(){if(event==='onNotificationRemoved')removalCleanups++;if(throwOnRemove&&event==='onNotificationReceived')throw Error('cleanup failure');}};},
};
const listener=harness('../src/services/nav-bridge/listener.ts',{
 '@/ble/nav-packet':packetCodec,
 'expo-android-notification-listener-service':native,
 './dispatcher':{MANEUVER_FRESH_MS:90000,dispatchManeuver(){writes++;},resetDispatchState(){},suspendDispatch(){suspensions++;}},
 './parser':{decodeGoogleMapsNotification:n=>n.text==='unknown'?{ok:false,reason:'unknown-icon'}:{ok:true,maneuver:{dir:'J',distanceM:170,source:'icon'}}},
 './icon-recognizer':{iconRecognizer:{reset(){},installReferences(){return 0;},classify(){return {kind:'unknown',score:0};}}},
 '@/state/nav-source':{useNavSource:{getState:()=>({stopGoogleMapsRide:async()=>{stops++;}})}},
});
const post=(overrides={})=>callbacks.onNotificationReceived({packageName:'com.google.android.apps.maps',category:'navigation',key:'nav',postTime:100,text:'valid',...overrides});
await listener.api.startBridge();post();assert.equal(writes,0,'startup must wait for ride readiness');
listener.api.activateBridge();assert.equal(replays,1);post();assert.equal(writes,1);
post({packageName:'other.app'});post({category:'promo'});post({postTime:99});assert.equal(writes,1);
post({postTime:101,text:'unknown'});assert.equal(suspensions,1);
callbacks.onNotificationRemoved({packageName:'com.google.android.apps.maps',key:'other'});assert.equal(listener.timers.size,0);
callbacks.onNotificationRemoved({packageName:'com.google.android.apps.maps',key:'nav'});post({postTime:102});assert.equal(listener.timers.size,0,'replacement cancels removal');
callbacks.onNotificationRemoved({packageName:'com.google.android.apps.maps',key:'nav'});
listener.fire();listener.api.stopBridge();await listener.api.startBridge();listener.api.activateBridge();await flush();assert.equal(stops,0,'old callback cannot stop new session');
post();callbacks.onNotificationRemoved({packageName:'com.google.android.apps.maps',key:'nav'});listener.fire();await flush();assert.equal(stops,1);
throwOnRemove=true;listener.api.stopBridge();assert.ok(removalCleanups>=2);assert.ok(foregroundStops>=2);assert.ok(listener.errors.length>0);assert.equal(listener.api.isBridgeRunning(),false);

// Dispatcher: exact update dedupe must preserve the 200m direction boundary,
// ETA changes, suspend/resume, and cancellation of delayed arrival stops.
let running=false,loopStops=0,updates=[],rideStops=0;
const telemetry={hasManeuver:false,currentEtaAtMs:100000,setManeuver(...args){updates.push(args);telemetry.hasManeuver=true;}};
const dispatcher=harness('../src/services/nav-bridge/dispatcher.ts',{
 '@/state/ride':{useRide:{getState:()=>({isRecording:true,navSource:'google-maps'})}},
 '@/ble/loop':{isLoopRunning:()=>running,startNavLoop(){running=true;},stopNavLoop(){running=false;loopStops++;},sendNavFrameNow(){},resetBridgeArrow(){},clearBridgeArrow(){}},
 '@/state/connection':{useConnection:{getState:()=>({status:'connected',isVirtual:true})}},
 '@/state/telemetry':{useTelemetry:{getState:()=>telemetry,setState:next=>Object.assign(telemetry,next)}},
 '@/state/nav-source':{useNavSource:{getState:()=>({stopGoogleMapsRide:async()=>{rideStops++;}})}},
});
const maneuver={dir:'J',distanceM:200,etaAtMs:120000,isUturn:false,source:'icon'};
dispatcher.api.dispatchManeuver(maneuver);dispatcher.api.dispatchManeuver(maneuver);assert.equal(updates.length,1);
dispatcher.api.dispatchManeuver({...maneuver,distanceM:199});assert.equal(updates.at(-1)[0],'j');
dispatcher.api.dispatchManeuver({...maneuver,distanceM:199,etaAtMs:180000});assert.equal(updates.length,3);
dispatcher.api.suspendDispatch();assert.equal(telemetry.hasManeuver,false);assert.equal(running,false);
dispatcher.api.dispatchManeuver(maneuver);assert.equal(running,true);assert.equal(updates.length,4);
dispatcher.api.dispatchManeuver({...maneuver,dir:'B'});assert.equal(dispatcher.timers.size,1);
dispatcher.api.dispatchManeuver(maneuver);assert.equal(dispatcher.timers.size,0);assert.equal(rideStops,0);
dispatcher.api.dispatchManeuver({...maneuver,dir:'B'});dispatcher.fire();dispatcher.api.resetDispatchState();await flush();assert.equal(rideStops,0);
dispatcher.api.dispatchManeuver({...maneuver,dir:'B'});dispatcher.fire();
dispatcher.api.dispatchManeuver(maneuver);await flush();
assert.equal(rideStops,0,'Recovery cancels an arrival stop even after its timer fired');
assert.ok(loopStops>0);
console.log('Bridge lifecycle and dispatch regressions passed');
// Actual Zustand action lifecycle with a tiny in-memory store seam.
let recorderRelease=null,recorderPending=false,nativeStarts=0,activations=0,recorderStops=0;
const create=initializer=>{let state;const get=()=>state;const set=patch=>{state={...state,...patch};};const hook=()=>state;state=initializer(set,get);hook.getState=get;hook.setState=set;return hook;};
const bridgeStatus={lastNotificationAt:Date.now(),lastManeuverAt:Date.now()-180000,startedAt:Date.now()-180000};
const source=harness('../src/state/nav-source.ts',{
 '@/services/nav-bridge/dispatcher':{suspendDispatch(){suspensions++;}},
 '@react-native-async-storage/async-storage':{getItem:async()=>null,setItem:async()=>{}},
 'zustand':{create},
 '@/services/nav-bridge/listener':{checkBridgeHealth(){},isNativeBridgeAvailable:()=>true,getNotificationPermissionStatus:()=>true,getBridgeHealth:()=>bridgeStatus,isBridgeRunning:()=>true,startBridge:async()=>{nativeStarts++;},stopBridge(){},activateBridge(){activations++;}},
 '@/state/connection':{useConnection:{getState:()=>({status:'connected'})}},
 '@/state/google-bridge-setup':{useGoogleBridgeSetup:{getState:()=>({batteryPromptSeen:true})}},
 '@/state/telemetry':{useTelemetry:{getState:()=>({reset(){}})}},
 '@/services/ride-recorder':{startRecorder:async()=>{if(recorderPending)await new Promise(resolve=>{recorderRelease=resolve;});},stopRecorder(){recorderStops++;}},
 '@/state/ride':{useRide:{getState:()=>({startRide(){},stopRide:async()=>{},reset(){}})}},
 '@/ble/loop':{stopNavLoop(){}},
});
const store=source.api.useNavSource;
const first=store.getState().startGoogleMapsRide();const second=store.getState().startGoogleMapsRide();assert.strictEqual(first,second);assert.equal((await first).ok,true);assert.equal(nativeStarts,1);assert.equal(activations,1);
await store.getState().stopGoogleMapsRide();assert.equal(store.getState().isGoogleMapsRiding,false);
recorderPending=true;const cancelled=store.getState().startGoogleMapsRide();await flush();assert.equal(typeof recorderRelease,'function');await store.getState().stopGoogleMapsRide();recorderRelease();assert.equal((await cancelled).ok,false);assert.equal(store.getState().isGoogleMapsRiding,false);assert.equal(activations,1);assert.ok(recorderStops>=2);
console.log('Concurrent start and cancelled-start regressions passed');
throwOnRemove=false;
await listener.api.startBridge();listener.api.activateBridge();
for(let i=0;i<25;i++)post({postTime:1000+i,text:'unknown',title:'Secret Street destination',iconHash:String(i).padStart(64,'0'),iconMasks:['0'.repeat(576)]});
const exported=listener.api.exportBridgeDiagnostics();
assert.equal(JSON.parse(exported).samples.length,20);
assert.equal(exported.includes('Secret Street'),false);
assert.equal(listener.api.getBridgeHealth().lastFailureReason,'unknown-icon');
listener.api.stopBridge();
console.log('Bounded, text-free bridge diagnostic export passed');
// A delayed resource load from an old session must not install references or
// restart dispatch after Stop.
let resolveReferences;
native.getGoogleMapsIconTemplates=()=>new Promise(resolve=>{resolveReferences=resolve;});
const delayedStart=listener.api.startBridge();await flush();
assert.equal(typeof resolveReferences,'function');listener.api.stopBridge();
resolveReferences([{name:'maneuver_turn_normal_left',mask:'0'.repeat(576)}]);
await delayedStart;assert.equal(listener.api.isBridgeRunning(),false);
delete native.getGoogleMapsIconTemplates;
console.log('Cancelled installed-reference initialization passed');

recorderPending=false;
await store.getState().startGoogleMapsRide();
source.fire();await flush();
assert.equal(store.getState().isGoogleMapsRiding,true,'Fresh unsupported notifications must not stop GPS recording');
bridgeStatus.lastNotificationAt=Date.now()-180000;
await store.getState().stopGoogleMapsRide();
await store.getState().startGoogleMapsRide();
const beforeSuspending=suspensions;
source.fire();await flush();
assert.equal(store.getState().isGoogleMapsRiding,true,'Maps silence must not discard recording');
assert.equal(suspensions,beforeSuspending+1);
await store.getState().stopGoogleMapsRide();
console.log('Fresh Maps notification liveness preserves ride recording');

// A replacement after the removal timeout fires but before its lazy import
// resolves must still cancel the old stop action (same ride generation).
await listener.api.startBridge();listener.api.activateBridge();post();
callbacks.onNotificationRemoved({packageName:'com.google.android.apps.maps',key:'nav'});
const beforeRace=stops;
listener.fire();post({postTime:101});await flush();assert.equal(stops,beforeRace);
const oldCallback=callbacks.onNotificationReceived;
listener.api.stopBridge();await listener.api.startBridge();listener.api.activateBridge();
const beforeOldCallback=writes;
oldCallback({packageName:'com.google.android.apps.maps',category:'navigation',postTime:999,text:'valid'});
assert.equal(writes,beforeOldCallback,'Queued callback from previous session ignored');
post();assert.equal(listener.api.getBridgeHealth().phase,'guiding');
listener.api.checkBridgeHealth(Date.now()+90001);
assert.equal(listener.api.getBridgeHealth().phase,'stale');
post({postTime:101});assert.equal(listener.api.getBridgeHealth().phase,'guiding');
let rebinds=0;
native.isListenerConnected=()=>false;native.requestListenerRebind=()=>{rebinds++;};
const checkAt=Date.now();
listener.api.checkBridgeHealth(checkAt);listener.api.checkBridgeHealth(checkAt+5000);
assert.equal(rebinds,1);assert.equal(listener.api.getBridgeHealth().phase,'listener-disconnected');
listener.api.checkBridgeHealth(checkAt+30001);assert.equal(rebinds,2);
native.isListenerConnected=()=>true;
post({postTime:102});assert.equal(listener.api.getBridgeHealth().phase,'guiding');
const beforeQueued=writes;
post({payloadVersion:2,postTime:Date.now()-120000});
assert.equal(writes,beforeQueued);assert.equal(listener.api.getBridgeHealth().phase,'stale');
listener.api.stopBridge();await listener.api.startBridge();listener.api.activateBridge();
for(let i=0;i<400;i++)post({postTime:1000+i});
assert.equal(JSON.parse(listener.api.exportBridgeDiagnostics()).timeline.length,300);
listener.api.stopBridge();
assert.ok(JSON.parse(listener.api.exportBridgeDiagnostics()).timeline.length>0,'Export survives Stop');
console.log('Removal microtask race, old callbacks, stale/resume, rebind throttle and history bounds passed');

dispatcher.api.dispatchManeuver({...maneuver,etaAtMs:undefined});
assert.equal(updates.at(-1)[2],null,'Do not reuse ETA from a previous route');
const validity=telemetry.maneuverExpiresAt;
dispatcher.api.dispatchManeuver({...maneuver,etaAtMs:undefined});
assert.ok(telemetry.maneuverExpiresAt>=validity);
dispatcher.api.dispatchManeuver({...maneuver,observedAtMs:Date.now()-80000});
assert.ok(telemetry.maneuverExpiresAt<=Date.now()+10000,'Delayed delivery must not extend source validity');
dispatcher.api.dispatchManeuver({...maneuver,dir:'roundabout',roundaboutExit:1});
dispatcher.api.dispatchManeuver({...maneuver,dir:'roundabout',roundaboutExit:2});
assert.deepEqual(updates.slice(-2).map(update=>update[4]), [1,2], 'A changed exit must reach telemetry');

// Exercise the actual BLE loop with deferred writes, not a mocked dispatcher.
let physicalWrites=0,releaseWrite;
const link={status:'connected',isVirtual:false};
const frame={hasManeuver:true,currentDirection:'J',currentDistanceM:170,currentEtaAtMs:120000,isUturn:false,maneuverExpiresAt:Date.now()+90000};
const radio=harness('../src/ble/loop.ts',{
 '@/ble/client':{writeNavPacket(...args){physicalWrites++;radioFrames.push(args);return new Promise(resolve=>{releaseWrite=resolve;});}},
 '@/state/connection':{useConnection:{getState:()=>link}},
 '@/state/telemetry':{useTelemetry:{getState:()=>frame}},
});
const radioFrames=[];
const send=()=>radio.api.sendNavFrameNow('maneuver');
link.isVirtual=true;assert.equal(send(),false);await flush();assert.equal(physicalWrites,0);
link.isVirtual=false;assert.equal(send(),true);frame.hasManeuver=false;
await flush();assert.equal(physicalWrites,0,'Suspend before microtask prevents queued write');
frame.hasManeuver=true;assert.equal(send(),true);await flush();assert.equal(physicalWrites,1);
assert.equal(send(),false,'Only one write may be in flight');
frame.currentDirection='roundabout';frame.currentDistanceM=50;frame.roundaboutExit=2;
releaseWrite();await flush();
radio.api.startNavLoop();radio.fire();await flush();
assert.deepEqual(radioFrames.at(-1),['roundabout',50,120000,false,2]);
releaseWrite();await flush();
frame.maneuverExpiresAt=Date.now()-1;assert.equal(send(),false,'Expired guidance cannot replay on reconnect');
frame.maneuverExpiresAt=Date.now()+90000;frame.currentEtaAtMs=null;
send();await flush();assert.equal(physicalWrites,2,'Unknown ETA cannot fabricate a physical frame');
frame.currentEtaAtMs=120000;frame.maneuverExpiresAt=null;
radio.api.stopNavLoop();radio.api.startNavLoop();radio.fire();radio.api.stopNavLoop();
await flush();assert.equal(physicalWrites,2,'Stopping before recorder cleanup cancels an already scheduled in-app tick');
console.log('Virtual isolation, queued-stop protection, one in-flight write, latest frame, expiry and unknown ETA passed');

let lifecycleCallback;
let diagnosticActive = false;
const diagnosticWrites = [];
const connectionHarness=harness('../src/state/connection.ts',{
 'zustand':{create},
 '@/state/telemetry':{useTelemetry:{getState:()=>({hasManeuver:diagnosticActive})}},
 '@/ble/nav-packet':packetCodec,
 '@/ble/client':{async writeDiagnosticString(payload){diagnosticWrites.push(payload);},async writeNavPacket(...args){diagnosticWrites.push(args);},subscribeToLifecycle(callback){lifecycleCallback=callback;},stopScan(){lifecycleCallback({type:'scanStopped'});},async disconnect(){await Promise.resolve();lifecycleCallback({type:'disconnected',unexpected:false});}},
});
const virtualStore=connectionHarness.api.useConnection;
virtualStore.getState().setVirtual(true);await flush();
for (const event of [{type:'scanStopped'},{type:'connectError',message:'late'},{type:'disconnected',unexpected:true}]) lifecycleCallback(event);
assert.equal(virtualStore.getState().status,'connected');
assert.equal(virtualStore.getState().deviceId,'virtual');
assert.equal(virtualStore.getState().isVirtual,true);
assert.equal(await virtualStore.getState().sendCustomTest('1g00030108P37M000'),'1g00030108P37M000');
assert.equal(diagnosticWrites.length,0,'Virtual diagnostics never touch the radio');
diagnosticActive=true;
await assert.rejects(virtualStore.getState().sendCustomTest('1g00030108P37M000'),/Stop navigation/);
await assert.rejects(virtualStore.getState().sendDirectionTest('i',30),/Stop navigation/);
diagnosticActive=false;
virtualStore.getState().setVirtual(false);
assert.equal(virtualStore.getState().status,'idle');
await assert.rejects(virtualStore.getState().sendCustomTest('1g00030108P37M000'),/Connect/);
Object.assign(virtualStore.getState(), {status:'connected',isVirtual:false});
await virtualStore.getState().sendCustomTest('1g00030108P37M000');
assert.deepEqual(diagnosticWrites,['1g00030108P37M000'],'One tap writes exactly one unchanged custom payload');
await assert.rejects(virtualStore.getState().sendCustomTest('0A 31 67'),/17-character/);
assert.equal(diagnosticWrites.length,1,'Invalid input never reaches the radio');
console.log('Late physical-radio callbacks cannot disconnect the virtual bike');

// Notification -> real decoder, dispatcher, telemetry and BLE cadence -> wire.
// Stop at the client boundary so the connection and loop guards are exercised.
const wire=[];
let onClear,onArrow;
const bike={async writeNavPacket(...args){
  const payload=packetCodec.buildNavString(...args);
  wire.push(payload);
  if(payload.startsWith('1B'))await onClear?.();
  else await onArrow?.();
}};
const ride={isRecording:true,navSource:'google-maps'};
const telemetryModule=harness('../src/state/telemetry.ts',{zustand:{create}}).api;
const {useTelemetry}=telemetryModule;
const deps={
  '@/state/telemetry':telemetryModule,
  '@/state/ride':{useRide:{getState:()=>ride}},
  '@/ble/nav-packet':packetCodec,
  '@/ble/client':bike,
};
const {useConnection}=harness('../src/state/connection.ts',{
  ...deps,zustand:{create},'@/ble/client':{...bike,subscribeToLifecycle(){}},
}).api;
const connected={status:'connected',deviceId:'bike',isVirtual:false};
useConnection.setState(connected);
deps['@/state/connection']={useConnection};
const cadence=harness('../src/ble/loop.ts',deps);
const maps=harness('../src/services/nav-bridge/dispatcher.ts',{...deps,'@/ble/loop':cadence.api});
const bridge=harness('../src/services/nav-bridge/listener.ts',{
  ...deps,'expo-android-notification-listener-service':native,
  './dispatcher':maps.api,'./parser':parser,
  './icon-recognizer':{iconRecognizer:{reset(){},installReferences(){return 0;}}},
}).api;
const start=async()=>{await bridge.startBridge();bridge.activateBridge();};
let stamp=0;
const notify=(text='Turn left',extra={})=>post({postTime:++stamp,title:'170 m',text,subText:'ETA 6:24 PM',...extra});
const left='1i00170106P24M000',clear='1B00000106P24M000';
await start();
notify('Rerouting...');await flush();assert.deepEqual(wire,[],'No clear before Maps guidance');
notify();await flush();assert.deepEqual(wire,[left]);
useTelemetry.getState().setSpeed(32);
const tick=[...cadence.timers.values()][0];
tick(); // An old arrow is queued but has not yet reached the radio.
notify('Rerouting...',{subText:''});
notify('Rerouting...');notify('Unknown');
await flush();
assert.deepEqual(wire,[left,clear],'One clear, with the actual last ETA, replaces queued refresh');
assert.equal(useTelemetry.getState().hasManeuver,false);
assert.equal(useTelemetry.getState().currentEtaAtMs,null);
assert.equal(useTelemetry.getState().currentSpeedKmh,32);
assert.equal(cadence.api.isLoopRunning(),false);
tick();await flush();assert.deepEqual(wire,[left,clear]);
notify();await flush();assert.deepEqual(wire,[left,clear,left],'Identical fresh maneuver resumes immediately');
notify('Unknown',{postTime:1});await flush();assert.equal(cadence.api.isLoopRunning(),true);
let rejectClear;
onClear=()=>new Promise((_,reject)=>{rejectClear=reject;});
notify('At the roundabout take exit 4');await flush();notify('Unknown');await flush();
assert.deepEqual(wire,[left,clear,left,clear],'Repeated failures cannot queue duplicate clears');
notify();await flush();assert.equal(wire.at(-1),clear,'Recovery waits for the in-flight clear');
rejectClear(Error('Write failed'));await flush();
assert.equal(wire.at(-1),left,'Late clear failure cannot tear down recovered guidance');
assert.equal(cadence.api.isLoopRunning(),true);
onClear=undefined;
notify('Keep right at the fork');await flush();
assert.equal(bridge.getBridgeHealth().phase,'unsupported');
assert.equal(cadence.api.isLoopRunning(),false,'Encoder fallback must not become a repeating clear');
notify('Unknown');await flush();assert.deepEqual(wire,[left,clear,left,clear,left,clear]);
const previousPost=callbacks.onNotificationReceived;
bridge.stopBridge();await start();notify();await flush();
previousPost({packageName:'com.google.android.apps.maps',category:'navigation',postTime:999,text:'Unknown'});
await flush();assert.equal(wire.at(-1),left,'An old listener cannot clear the new session');
ride.navSource='ola';
useTelemetry.getState().setManeuver('G',300,120000,false);
notify('Unknown');bridge.stopBridge();await flush();
assert.equal(useTelemetry.getState().currentDirection,'G');assert.equal(useTelemetry.getState().hasManeuver,true);
assert.equal(cadence.api.isLoopRunning(),true,'A different owner keeps its loop');
assert.equal(wire.at(-1),left);
cadence.api.stopNavLoop();useTelemetry.getState().reset();ride.navSource='google-maps';
await start();
for(const changed of [{isVirtual:true},{status:'disconnected'},{deviceId:'other'},{linkGeneration:2}]){
  notify();await flush();const count=wire.length;
  useConnection.setState(changed);notify('Unknown');await flush();
  useConnection.setState(connected);notify('Unknown');await flush();
  assert.equal(wire.length,count,'No clear on virtual, disconnected or replacement bike, or later replay');
}
const count=wire.length;
notify('Turn left',{subText:''});await flush();notify('Unknown');await flush();
assert.equal(wire.length,count,'No fabricated ETA for an unsent maneuver');

wire.length=0;
useConnection.setState({status:'disconnected',deviceId:null});
notify();await flush();assert.deepEqual(wire,[]);
useConnection.setState(connected);
const reconnectTick=[...cadence.timers.values()][0];
reconnectTick();await flush();assert.deepEqual(wire,[left]);
notify('Unknown');await flush();
assert.deepEqual(wire,[left,clear],'Cadence-only arrow on reconnect owns a clear');

wire.length=0;
notify();await flush();
notify('Turn right',{subText:''});await flush();
assert.deepEqual(wire,[left,clear],'Losing ETA must retire the old direction immediately');
assert.equal(cadence.api.isLoopRunning(),false,'No idle timer while ETA is unknown');
notify('Turn right',{subText:''});await flush();
assert.deepEqual(wire,[left,clear],'Repeated missing ETA does not retransmit the clear');
notify();await flush();
assert.equal(cadence.api.isLoopRunning(),true);
assert.deepEqual(wire,[left,clear,left],'Restoring ETA resumes writes immediately');
wire.length=0;
notify('Turn right',{subText:''});notify();await flush();
assert.deepEqual(wire,[left],'A newer valid observation supersedes a pending missing-ETA clear');
notify('You have arrived at your destination',{subText:''});await flush();
assert.equal(useTelemetry.getState().currentEtaAtMs,null);
assert.equal(cadence.api.isLoopRunning(),false);
assert.equal(maps.timers.size,1,'Arrival still schedules the ride stop');
notify('Unknown');await flush();assert.equal(maps.timers.size,0);
assert.deepEqual(wire,[left,clear],'No-ETA arrival clears once using the last transmitted ETA');
notify();await flush();assert.deepEqual(wire,[left,clear,left]);

// Block the native arrow write while suspension, recovery or restart occurs.
const busyArrow=async()=>{
  wire.length=0;
  let release;
  onArrow=()=>new Promise(resolve=>{release=resolve;});
  const refresh=[...cadence.timers.values()][0];
  refresh();await flush();onArrow=undefined;
  notify('Rerouting...');notify('Unknown');await flush();
  assert.deepEqual(wire,[left],'A busy radio cannot start a parallel clear');
  return release;
};
let finish=await busyArrow();
finish();await flush();assert.deepEqual(wire,[left,clear],'One clear follows the in-flight arrow');
notify();await flush();
finish=await busyArrow();
notify('Turn right');await flush();assert.deepEqual(wire,[left]);
finish();await flush();assert.deepEqual(wire,[left,'1j00170106P24M000'],'Recovery supersedes a waiting clear');
notify();await flush();
finish=await busyArrow();
ride.navSource='ola';finish();await flush();
assert.deepEqual(wire,[left],'A waiting clear cannot run after ownership changes');
ride.navSource='google-maps';notify();await flush();
finish=await busyArrow();
bridge.stopBridge();await start();finish();await flush();
assert.deepEqual(wire,[left],'Queued clear cannot cross a bridge restart, even while waiting for guidance');
notify();await flush();notify('You have arrived at your destination');await flush();
notify('Unknown');await flush();assert.deepEqual(wire,[left,left,clear],'An arrival with ETA already cleared the bike');
bridge.stopBridge();
console.log('Maps suspension, one-shot wire clear, owner isolation and recovery passed');
