import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
// Expo TaskManager schedules persisted Android jobs for location updates.
// Missing this normal manifest permission crashes natively before JS can catch it.
const config = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
assert.ok(config.expo.android.permissions.includes('android.permission.RECEIVE_BOOT_COMPLETED'),
 'Persisted location jobs require RECEIVE_BOOT_COMPLETED in the packaged app');
const buildProperties=config.expo.plugins.find(plugin=>Array.isArray(plugin)&&plugin[0]==='expo-build-properties')[1];
assert.match(buildProperties.android.extraProguardRules,/keep class expo\.modules\.adapters\.react\.apploader\.RNHeadlessAppLoader/,
 'The manifest-loaded headless app loader must survive release shrinking');
function load(file,mocks) {
 const module={exports:{}};
 const source=ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',source)(name=>{if(!(name in mocks))throw Error(`Missing mock ${name}`);return mocks[name];},module,module.exports);
 return module.exports;
}
const logger={info(){},warn(){},error(){}};
let task,options,running=false,stopped=0,granted=true;
const location={Accuracy:{High:4},requestForegroundPermissionsAsync:async()=>({granted}),hasServicesEnabledAsync:async()=>true,
 startLocationUpdatesAsync:async(name,next)=>{options=next;running=true;},hasStartedLocationUpdatesAsync:async()=>running,stopLocationUpdatesAsync:async()=>{running=false;stopped++;}};
const adapter=load('../src/platform/ride-location.ts',{'expo-location':location,'expo-task-manager':{defineTask(name,handler){task=handler;}},'react-native':{Platform:{OS:'android'}},'@/lib/log':{log:logger}});
const received=[];await adapter.startRideLocation('logging',point=>received.push(point.timestamp));
assert.ok(options.foregroundService);assert.equal(options.timeInterval,2000);assert.equal(options.distanceInterval,5);
// The task callback operates without any mounted screen or watchPosition API.
await task({data:{locations:[{timestamp:3000},{timestamp:1000},{timestamp:2000}]}});assert.deepEqual(received,[1000,2000,3000]);
await adapter.stopRideLocation();assert.equal(stopped,1);await task({data:{locations:[{timestamp:4000}]}});assert.equal(received.length,3);
granted=false;await assert.rejects(adapter.startRideLocation('logging',()=>{}),/permission/);assert.equal(running,false);
let state;const create=init=>{const get=()=>state;const set=patch=>{state={...state,...patch};};state=init(set,get);return {getState:get};};
let saved=0,failSave=false,releaseCheckpoint;
const storage={checkpointRide:async()=>{await new Promise(resolve=>{releaseCheckpoint=resolve;});},saveRide:async()=>{if(failSave)throw Error('disk full');saved++;}};
const ride=load('../src/state/ride.ts',{'zustand':{create},'@/lib/log':{log:logger},'@/services/storage-rides':storage}).useRide;
ride.getState().startRide('none');const now=Date.now();
assert.equal(ride.getState().recordGpsPoint(22,73,5,now,5), true);
assert.equal(ride.getState().recordGpsPoint(22.0001,73,5,now+1000,5), true);
assert.equal(ride.getState().getGpsTrace().length,2);assert.ok(ride.getState().distanceM>10);
assert.equal(ride.getState().recordGpsPoint(22.0002,73,5,now,5), false, 'batched duplicate');
assert.equal(ride.getState().recordGpsPoint(23,74,1000,now+2000,5), false, 'impossible jump');
assert.equal(ride.getState().recordGpsPoint(22.0002,73,5,now+2000,100), false, 'inaccurate');
assert.equal(ride.getState().recordGpsPoint(22.0002,73,5,NaN,5), false, 'invalid timestamp');
assert.equal(ride.getState().getGpsTrace().length,2);
console.log('Screen-off location task and GPS filtering regressions passed');
const checkpoint=ride.getState().checkpoint();
for(let i=0;i<5;i++)await Promise.resolve();
const stop=ride.getState().stopRide();
assert.strictEqual(stop,ride.getState().stopRide(),'Concurrent Stop shares one save');
assert.equal(saved,0,'Stop waits for in-flight checkpoint');
releaseCheckpoint();await checkpoint;await stop;
assert.equal(saved,1);assert.equal(ride.getState().isRecording,false);
ride.getState().startRide('none');
ride.getState().recordGpsPoint(22,73,5,Date.now(),5);
failSave=true;await assert.rejects(ride.getState().stopRide(),/disk full/);
assert.equal(ride.getState().isRecording,true);assert.equal(ride.getState().getGpsTrace().length,1);
assert.throws(()=>ride.getState().startRide('none'),/save/);
failSave=false;await ride.getState().stopRide();assert.equal(saved,2);
let nativeStarts=0,nativeStops=0;
const recordOnly=load('../src/services/record-only.ts',{
 '@/lib/log':{log:logger},'@/state/ride':{useRide:ride},
 '@/services/ride-recorder':{
   startRecorder:async()=>{nativeStarts++;assert.equal(ride.getState().isRecording,true,'First GPS fix has a ride');},
   stopRecorder:async()=>{nativeStops++;},
 },
});
await Promise.all([recordOnly.startRecordOnly(),recordOnly.startRecordOnly(),recordOnly.stopRecordOnly()]);
assert.equal(nativeStarts,1);assert.equal(nativeStops,1);assert.equal(ride.getState().isRecording,false);
console.log('Checkpoint/Stop race, save retry, duplicate start and immediate stop passed');

let recorderCallback,navReads=0,recordedFixes=0;
const recorder=load('../src/services/ride-recorder.ts',{
 '@/lib/log':{log:logger},
 '@/platform/ride-location':{async startRideLocation(profile,callback){recorderCallback=callback;},async stopRideLocation(){}},
 '@/services/route-progress':{createRouteProgress(){throw Error('Logging must not track an in-app route');}},
 '@/services/geocoding':{setSearchOrigin(){}},
 '@/state/navigation':{useNavigation:{getState(){navReads++;throw Error('Logging must not inspect old route');}}},
 '@/state/ride':{useRide:{getState:()=>({isRecording:true,recordGpsPoint(){recordedFixes++;return true;},async checkpoint(){}})}},
 '@/state/telemetry':{useTelemetry:{getState:()=>({setSpeed(){}})}},
});
await recorder.startRecorder('logging');
await recorderCallback({timestamp:Date.now(),coords:{latitude:22,longitude:73,speed:5,accuracy:5}});
assert.equal(recordedFixes,1);assert.equal(navReads,0);
await recorder.stopRecorder();
console.log('Bridge GPS logging cannot overwrite guidance from an old in-app route');
