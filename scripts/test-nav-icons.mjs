import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { ICON_TEMPLATES } from '../src/services/nav-bridge/icon-templates.ts';
import { IconRecognizer } from '../src/services/nav-bridge/icon-recognizer.ts';
import { decodeGoogleMapsNotification } from '../src/services/nav-bridge/parser.ts';
import { readDistanceM, normalizeDigits } from '../src/services/nav-bridge/localized-values.ts';
const recognizer = new IconRecognizer();
const phoneSamples = JSON.parse(readFileSync(new URL('./fixtures/maps-phone-icons.json', import.meta.url), 'utf8'));
const departureMask = phoneSamples.find(sample => sample.label === 'departure-straight').mask;
const departureRecognizer = new IconRecognizer();
departureRecognizer.installReferences([{ name: 'maneuver_depart', mask: departureMask }]);
assert.equal(departureRecognizer.classify(departureMask).dir, 'I');
for (const template of ICON_TEMPLATES) {
  const result = recognizer.classify(template.mask);
  if (template.dir === null) assert.equal(result.kind, 'unsupported', template.name);
  else {
    assert.equal(result.kind, 'matched', `${template.name}: ${JSON.stringify(result)}`);
    assert.equal(result.dir, template.dir, template.name);
  }
}
console.log('All bundled template classes match or reject as specified');
const left = ICON_TEMPLATES.find(t => t.name === 'turn_left/materialicons');
const right = ICON_TEMPLATES.find(t => t.name === 'turn_right/materialicons');
const now = Date.now();
for (const text of ['Tournez à droite', '右折', 'انعطف يمينًا', 'Поверните направо', 'જમણે વળો', 'दाएँ मुड़ें']) {
  const result = decodeGoogleMapsNotification({title:'170 m',text,iconMask:left.mask,iconPresent:true},now);
  assert.equal(result.ok,true);
  assert.equal(result.maneuver.dir,'J');
}
for (const bad of ['', '0'.repeat(576), 'f'.repeat(576), 'x'.repeat(576), 'f'.repeat(577)]) {
  assert.notEqual(recognizer.classify(bad).kind,'matched');
  assert.equal(decodeGoogleMapsNotification({title:'170 m',text:'Turn left',iconMask:bad,iconPresent:true},now).ok,false);
}
// Deliberately conflicting labels prove that ties are rejected, not picked by order.
const conflict = new IconRecognizer([{...left,dir:'J'},{...left,dir:'G'}]);
assert.equal(conflict.classify(left.mask).kind,'ambiguous');
assert.equal(decodeGoogleMapsNotification({text:'Turn left',iconMask:left.mask,iconPresent:true},now).reason,'missing-distance');
assert.equal(decodeGoogleMapsNotification({title:'170 m',text:'Continue',subText:'12 km remaining',iconMask:right.mask,iconPresent:true},now).maneuver.distanceM,170);
assert.equal(readDistanceM('١٫٢ كم','ar'),1200);
assert.equal(readDistanceM('১.২ km','bn'),1200);
assert.equal(readDistanceM('１.２ km','ja'),1200);
assert.equal(readDistanceM('1,2 km','fr'),1200);
assert.equal(readDistanceM('1 200 m','fr'),1200);
assert.equal(readDistanceM('1.200 m','de'),1200);
assert.equal(readDistanceM('100000 m'),null);
assert.equal(readDistanceM('0 m'),0);
assert.equal(readDistanceM('12 min'),null);
assert.equal(readDistanceM('no distance'),null);
assert.equal(normalizeDigits('०१२३४५६७८९'), '0123456789');
// Cache includes rejection results and remains bounded under arbitrary icon churn.
const unknown = '1234'.repeat(144);
assert.strictEqual(recognizer.classify(unknown),recognizer.classify(unknown));
for (let i=0;i<300;i++) recognizer.classify(i.toString(16).padStart(576,'0'));
assert.ok(recognizer.cacheSize<=128);
const started=performance.now();
for(let i=0;i<10000;i++) recognizer.classify(left.mask);
console.log(`10,000 cached classifications: ${(performance.now()-started).toFixed(1)} ms`);
console.log('Icon recognition and localized value regressions passed');
function transformMask(mask, scale=1, dx=0, dy=0, noise=0) {
 const input=Uint8Array.from([...mask].flatMap(c=>[8,4,2,1].map(bit=>(parseInt(c,16)&bit)?1:0)));
 const pixels=new Uint8Array(2304);
 for(let y=0;y<48;y++)for(let x=0;x<48;x++){
  const sx=Math.floor((x-24-dx)/scale+24),sy=Math.floor((y-24-dy)/scale+24);
  if(sx>=0&&sx<48&&sy>=0&&sy<48)pixels[y*48+x]=input[sy*48+sx];
 }
 // Deterministic sparse sensor/antialiasing perturbations; never random test flakes.
 for(let i=0;i<noise;i++){const p=(i*97+337)%2304;pixels[p]^=1;}
 return Array.from({length:576},(_,i)=>[8,4,2,1].reduce((v,b,j)=>v+(pixels[i*4+j]?b:0),0).toString(16)).join('');
}
let accepted=0,rejected=0;
for(const template of ICON_TEMPLATES.filter(t=>t.dir!==null)){
 for(const scale of [0.8,1,1.1])for(const [dx,dy] of [[0,0],[-2,1],[2,-1]]){
  const result=recognizer.classify(transformMask(template.mask,scale,dx,dy));
  if(result.kind==='matched'){assert.equal(result.dir,template.dir,`${template.name}: transformed wrong direction`);accepted++;}
  else rejected++;
 }
 const noisy=recognizer.classify(transformMask(template.mask,1,0,0,12));
 if(noisy.kind==='matched')assert.equal(noisy.dir,template.dir,'noise must never turn a left into right');
}
// Hold out alternate icon styles: the test does not compare only to itself.
const heldout=new IconRecognizer(ICON_TEMPLATES.filter(t=>t.name.endsWith('/materialicons')));
let heldoutAccepted=0;
for(const template of ICON_TEMPLATES.filter(t=>!t.name.endsWith('/materialicons')&&t.dir!==null)){
 const result=heldout.classify(template.mask);
 if(result.kind==='matched'){assert.equal(result.dir,template.dir);heldoutAccepted++;}
}
assert.ok(accepted>250);assert.ok(heldoutAccepted>=12);
console.log(`Transformed templates: ${accepted} correct accepts, ${rejected} safe rejections; held-out styles: ${heldoutAccepted} correct accepts`);
for(const [text,locale,expected] of [['-1 km','en',null],['1,234.5 m','en',1235],['1.234,5 m','de',1235],['១.២ km','km',1200],['๕๐๐ m','th',500]])assert.equal(readDistanceM(text,locale),expected,text);
const {readClockEta}=await import('../src/services/nav-bridge/localized-values.ts');
const clockNow=new Date(2026,10,6,17,0).getTime();
assert.equal(new Date(readClockEta('٦:٢٤ م',clockNow,'ar')).getHours(),18);
assert.equal(new Date(readClockEta('00:24',clockNow,'fr')).getHours(),0);
assert.equal(decodeGoogleMapsNotification({title:'170 m',iconPresent:true,iconMasks:['0'.repeat(576),left.mask]},now).maneuver.dir,'J');
assert.equal(decodeGoogleMapsNotification({title:'170 m',iconPresent:true,iconMasks:[left.mask,right.mask]},now).reason,'ambiguous-icon');
assert.equal(decodeGoogleMapsNotification({title:'170 m',iconPresent:true,iconMasks:[]},now).ok,false);
const {DISTANCE_UNITS}=await import('../src/services/nav-bridge/distance-units.ts');
for(const [alias,factor] of DISTANCE_UNITS)assert.equal(readDistanceM(`1 ${alias}`,'en'),Math.round(factor),alias);
assert.equal(readDistanceM('١٫٢ كم','en'),1200,'Maps language may differ from Android language');
assert.equal(new Date(readClockEta('٦:٢٤ م',clockNow,'en')).getHours(),18);
console.log(`All ${DISTANCE_UNITS.length} generated distance-unit aliases passed`);
const unknownMask='1234'.repeat(144);
const explicitFallback=decodeGoogleMapsNotification({title:'170 m',text:'Turn left onto MG Road',iconMask:unknownMask,iconPresent:true},now);
assert.equal(explicitFallback.ok,true);assert.equal(explicitFallback.maneuver.source,'text');
assert.equal(decodeGoogleMapsNotification({title:'170 m',text:'Turn Left Road',iconMask:unknownMask,iconPresent:true},now).ok,false);
assert.equal(decodeGoogleMapsNotification({payloadVersion:99,title:'170 m',text:'Turn left'},now).reason,'native-contract-mismatch');
assert.equal(decodeGoogleMapsNotification({payloadVersion:2,title:'170 m',iconPresent:true,iconMasks:[]},now).reason,'icon-extraction-failed');
assert.equal(decodeGoogleMapsNotification({payloadVersion:2,titleSource:'remote_views',title:'170 m',iconPresent:true,iconMasks:[left.mask]},now).maneuver.dir,'J');
// Installed Maps resources can extend recognition without accepting arbitrary
// direction assignments, and replacing resources invalidates negative caches.
const resourceRecognizer = new IconRecognizer();
const resourceMask='1234'.repeat(144);
assert.notEqual(resourceRecognizer.classify(resourceMask).kind,'matched');
assert.equal(resourceRecognizer.installReferences([{name:'maneuver_turn_normal_left',mask:resourceMask}]),1);
assert.equal(resourceRecognizer.classify(resourceMask).kind,'matched');
assert.equal(resourceRecognizer.classify(resourceMask).dir,'J');
assert.equal(resourceRecognizer.installReferences([{name:'untrusted_direction',dir:'G',mask:resourceMask}]),0);
assert.notEqual(resourceRecognizer.classify(resourceMask).kind,'matched');
assert.equal(resourceRecognizer.installReferences([{name:'maneuver_turn_normal_left',mask:'f'.repeat(10000)}]),0);
console.log('Installed Maps resource provider and cache invalidation regressions passed');

const destinationRecognizer = new IconRecognizer([]);
assert.equal(destinationRecognizer.installReferences([{name:'maneuver_destination',mask:left.mask}]),1);
assert.equal(destinationRecognizer.classify(left.mask).dir,'B','Installed destination glyph has arrival semantics');
