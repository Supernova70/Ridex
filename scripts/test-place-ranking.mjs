import assert from 'node:assert/strict';
import { rankPlaces, validPoint } from '../src/services/place-ranking.ts';

// Fictional coordinates, labels and offsets for deterministic offline comparisons.
const origin = { lat: 10, lon: 70 };
const row = (id, name, offset = 0, locality = 'East', type = 'place') => ({
  id, providerId: id, name, displayName: name + ', ' + locality, locality, type,
  point: { lat: origin.lat + offset, lon: origin.lon },
});
const railway = [
  row('road', 'Railway Station Road', 0, 'Ahmedabad', 'route'),
  row('far', 'Vadodara Railway Station', 1, 'Vadodara'),
  row('hotel', 'Hotel Railway Station', 0, 'Ahmedabad', 'lodging'),
  row('suburb', 'South Railway Station', 0.01, 'Ahmedabad'),
  row('main', 'Ahmedabad Junction', 0.03, 'Ahmedabad', 'train_station'),
  row('other', 'West Station', 0.08, 'Ahmedabad', 'railway_station'),
  row('generic', 'Railway Station', 1),
  row('local', 'સ્થાનિક રેલવે સ્ટેશન', 0.04),
];
for (const query of ['railway station', 'RLY Stn.', 'junction', 'रेलवे स्टेशन', 'રેલવે સ્ટેશન']) {
  const places = rankPlaces(query, railway, origin);
  assert.equal(places.length, 8);
  assert.equal(places[0].id, 'main');
  assert.deepEqual(places.slice(1, 4).map(p => p.id), ['suburb', 'local', 'other']);
  assert.ok(places.slice(4).every(p => p.weak));
  assert.ok(places[0].distanceKm > 3 && places[0].distanceKm < 4);
}
for (const query of ['Vadodara railway station', 'rly stn Vadodara']) {
  const [place] = rankPlaces(query, railway, origin);
  assert.equal(place.id, 'far');
  assert.equal(place.weak, false);
}
assert.equal(rankPlaces('station road', railway, origin)[0].id, 'road');
assert.equal(rankPlaces('railway station', [
  railway[3], row('city', 'Ahmedabad Railway Station', 0.09, 'Ahmedabad'),
], origin)[0].id, 'city');
assert.equal(rankPlaces('railway station', [
  row('shop', 'Station Railway Junction Tea Shop'), row('hotel', 'Railway Station Hotel'),
  railway[3], row('hub', 'Ahmedabad Junction', 0.065, 'Ahmedabad'),
], origin)[0].id, 'hub');
const township = row('town', 'Riverdale Township', 0, 'Near Riverdale University, Vadodara');
const campus = row('campus', 'Riverdale University', 0.11, 'Vadodara', 'university');
assert.equal(rankPlaces('Riverdale University', [township], origin)[0].weak, true);
for (const query of ['Riverdale University', 'Riverdale Univ Vadodara', 'Vadodara Riverdale University']) {
  assert.equal(rankPlaces(query, [township, campus], origin)[0].id, 'campus');
}
const shops = [row('b', 'River Clinic', 1, 'North 123456'), row('a', 'River Clinic', 0.01)];
assert.equal(rankPlaces('clinic', [row('far', 'Clinic', 1), ...shops], origin)[0].id, 'a');
for (const query of ['River Clinic', 'River Cli', 'River Clinic East']) {
  assert.equal(rankPlaces(query, shops, origin)[0].id, 'a');
}
assert.equal(rankPlaces('River Clinic 123456', shops, origin)[0].id, 'b');
assert.equal(rankPlaces('River Clinic', shops)[0].id, 'b');
const pending = { ...shops[0], point: undefined };
assert.ok(!rankPlaces('River Clinic', [pending])[0].point);
assert.deepEqual(rankPlaces('River Clinic', [pending, ...shops])[0].point, shops[0].point);
const nearby = row('c', 'River Clinic', 0.0101);
assert.equal(rankPlaces('River', [...shops, nearby]).length, 2);
assert.equal(rankPlaces('River', [...shops, { ...nearby, locality: 'West' }]).length, 3);
assert.equal(rankPlaces('River', [...shops, { ...nearby, providerId: undefined }]).length, 3);
assert.equal(rankPlaces('Gate', [row('1', 'East Gate'), row('2', 'East Gate', 0.0001)]).length, 2);
for (const [lat, lon] of [[0, 0], [91, 1], [-91, 1], [1, 181], [NaN, 2], [3, Infinity], ['22', 2]]) {
  assert.equal(validPoint({ lat, lon }), false);
}
assert.ok(validPoint({ lat: 0, lon: 1 }) && validPoint({ lat: 1, lon: 0 }));
assert.deepEqual(rankPlaces('clinic', []), []);
const markets = [row('far', 'Mangal Bazaar', 1, 'Ahmedabad'), row('local', 'Mangal Bazar Market', 0.06, 'Vadodara')];
for (const q of ['Mangal Bazaar', 'મંગળ બજાર', 'मंगल बाजार']) {
  assert.equal(rankPlaces(q, markets, origin)[0].id, 'local');
}
const malls = [row('local', 'City Mall', 0.02, 'Vadodara'), row('brand', 'Ahmedabad City Mall', 0.01, 'Vadodara'),
  row('road', 'City Mall', 0.03, 'Ahmedabad Road, Vadodara'), row('target', 'City Mall', 1, 'West, Ahmedabad, Gujarat')];
for (const q of ['Ahmedabad City Mall', 'City Mall Ahmedabad', 'અમદાવાદ સિટી મોલ', 'सिटी मॉल अहमदाबाद']) {
  assert.equal(rankPlaces(q, malls, origin)[0].id, 'target');
  assert.equal(rankPlaces(q, malls)[0].id, 'target');
}
for (const area of ['New Northport', 'Unknownville', 'नवनगर', 'નવનગર']) {
  const rows = [...malls, row('target2', 'City Mall', 2, area)];
  for (const q of [area + ' City Mall', 'City Mall ' + area]) {
    assert.equal(rankPlaces(q, rows, origin)[0].id, 'target2');
  }
}
console.log('Offline place ranking checks passed');
