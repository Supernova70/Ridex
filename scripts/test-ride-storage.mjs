import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const db = new DatabaseSync(':memory:');
let failPoint = false, opens = 0;
const adapter = {
 async execAsync(sql) { db.exec(sql); },
 async runAsync(sql, args=[]) {
   if (failPoint && sql.startsWith('INSERT INTO ride_points')) throw Error('disk failure');
   const result=db.prepare(sql).run(...args);
   return {lastInsertRowId:Number(result.lastInsertRowid)};
 },
 async getAllAsync(sql,args=[]) {return db.prepare(sql).all(...args);},
 async getFirstAsync(sql,args=[]) {return db.prepare(sql).get(...args);},
 async withExclusiveTransactionAsync(action) {
   db.exec('BEGIN');
   try {await action(adapter);db.exec('COMMIT');}
   catch(error){db.exec('ROLLBACK');throw error;}
 },
};
const source=ts.transpileModule(readFileSync(new URL('../src/services/storage-rides.ts',import.meta.url),'utf8'),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;
function load() {
 const module={exports:{}};
 new Function('require','module','exports',source)(name=>{
   if(name==='@/lib/log') return {log:{info(){},warn(){},error(){}}};
   if(name==='expo-sqlite')return {openDatabaseAsync:async()=>{opens++;return adapter;}};
   throw Error(name);
 },module,module.exports);
 return module.exports;
}
let api=load();
await Promise.all([api.listRides(),api.listRides()]);
assert.equal(opens,1,'Concurrent readers share initialized connection');
const ride={startedAt:1000,endedAt:4000,durationS:3,distanceM:10,maxSpeedKmh:12,avgSpeedKmh:12,navSource:'none'};
const points=[{lat:22,lon:73,ts:2000,speed:12},{lat:22.0001,lon:73,ts:4000,speed:12}];
await api.checkpointRide(ride,points.slice(0,1));
await api.checkpointRide(ride,points);
await api.checkpointRide(ride,points);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkpoint_points').get().n,2);
failPoint=true;
await assert.rejects(api.saveRide(ride,points),/disk failure/);
assert.equal((await api.listRides()).length,0,'Failed point insert rolls back summary');
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkpoint_points').get().n,2,'Checkpoint survives failed save');
failPoint=false;
api=load(); // new process lazily recovers committed samples
const recovered=await api.listRides();
assert.equal(recovered.length,1);assert.equal(recovered[0].name,'Interrupted ride');
assert.equal((await api.getRidePoints(recovered[0].id)).length,2);
api=load();assert.equal((await api.listRides()).length,1,'Recovery is exactly once');
const next={...ride,startedAt:5000};
await api.checkpointRide(next,points);
await api.saveRide(next,points);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkpoint_points').get().n,0);
assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ride_checkpoints').get().n,0);
await api.deleteRide(recovered[0].id);
assert.equal((await api.getRidePoints(recovered[0].id)).length,0,'Foreign key removes trace');
console.log('Real SQLite: atomic save, incremental checkpoints, interrupted recovery, deletion passed');
