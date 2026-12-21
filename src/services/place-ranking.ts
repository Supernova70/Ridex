export interface Point {
  lat: number;
  lon: number;
}

export interface Candidate {
  id: string;
  providerId?: string;
  name: string;
  displayName: string;
  locality: string;
  type: string;
  point?: Point;
  distanceKm?: number;
  weak?: boolean;
}

export function validPoint(point?: Point): point is Point {
  return !!point && Number.isFinite(point.lat) && Number.isFinite(point.lon)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180
    && (point.lat !== 0 || point.lon !== 0);
}

export function kilometres(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin((a.lat - b.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((a.lon - b.lon) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function clean(label: string) {
  return label.normalize('NFC').toLowerCase().replace(/[\s.,/()_–—-]+/g, ' ').trim();
}

// Comparison only. Keep provider labels and outgoing query untouched.
const aliases = new Map([
  ['rly', 'railway'], ['railways', 'railway'], ['train', 'railway'],
  ['stn', 'station'], ['jn', 'junction'], ['rd', 'road'], ['univ', 'university'],
  ['रेलवे', 'railway'], ['स्टेशन', 'station'], ['जंक्शन', 'junction'], ['रोड', 'road'],
  ['રેલવે', 'railway'], ['સ્ટેશન', 'station'], ['જંક્શન', 'junction'], ['રોડ', 'road'],
  ['સિટી', 'city'], ['सिटी', 'city'], ['મોલ', 'mall'], ['मॉल', 'mall'],
  ['મંગળ', 'mangal'], ['मंगल', 'mangal'], ['બજાર', 'bazaar'], ['बाजार', 'bazaar'],
  ['bazar', 'bazaar'], ['બઝાર', 'bazaar'], ['बाज़ार', 'bazaar'],
  ['અમદાવાદ', 'ahmedabad'], ['अहमदाबाद', 'ahmedabad'], ['amdavad', 'ahmedabad'],
  ['વડોદરા', 'vadodara'], ['वडोदरा', 'vadodara'], ['baroda', 'vadodara'],
  ['સુરત', 'surat'], ['सूरत', 'surat'], ['રાજકોટ', 'rajkot'], ['राजकोट', 'rajkot'],
  ['મુંબઈ', 'mumbai'], ['मुंबई', 'mumbai'], ['दिल्ली', 'delhi'], ['દિલ્હી', 'delhi'],
]);

function words(label: string) {
  return clean(label).replace(/[०-९૦-૯]/g, digit => String(digit.charCodeAt(0) % 16 - 6))
    .split(' ').filter(Boolean).map(word => aliases.get(word) ?? word);
}

const cities = new Set(['ahmedabad', 'vadodara', 'surat', 'rajkot', 'gandhinagar', 'mumbai',
  'delhi', 'pune', 'bengaluru', 'chennai', 'kolkata', 'hyderabad', 'jaipur', 'indore']);

// Autocomplete location is a soft preference. Text Search location imposes a
// radius even when radius is omitted, so keep ambiguous names unrestricted.
export function shouldBiasLocally(query: string, textSearch: boolean) {
  const terms = words(query);
  if (query.includes(',') || terms.some(t => cities.has(t) || /^\d{6}$/.test(t))) return false;
  if (terms.length < 2 || ['railway station', 'petrol pump', 'bus station', 'bus stop', 'near me']
    .includes(terms.join(' '))) return true;
  return !textSearch && terms.length === 2;
}

// A whole locality component plus the POI name is stronger evidence than a
// business named after another city. No city dictionary needed for this match.
function matchesArea(terms: string[], name: string[], locality: string) {
  if (terms.length < 2) return false;
  const title = name.join(' ');
  return locality.split(',').some(part => {
    const area = words(part).filter(t => !/^\d{6}$/.test(t)).join(' ');
    if (!area) return false;
    const q = terms.join(' ');
    const rest = q.startsWith(area + ' ') ? q.slice(area.length + 1)
      : q.endsWith(' ' + area) ? q.slice(0, -area.length - 1) : '';
    return rest && (' ' + title + ' ').includes(' ' + rest + ' ');
  });
}

function samePlace(a: Candidate, b: Candidate) {
  if (!a.providerId || !b.providerId || !a.point || !b.point || !a.locality) return false;
  const name = clean(a.name);
  return name === clean(b.name) && clean(a.locality) === clean(b.locality)
    && a.type === b.type && !/\b(gate|entrance|exit|platform|branch)\b/.test(name)
    && kilometres(a.point, b.point) <= 0.03;
}

function uniquePlaces(rows: Candidate[]) {
  const byId = new Map<string, Candidate>();
  for (const row of rows) {
    const point = validPoint(row.point) ? row.point : undefined;
    if (!point && !row.providerId) continue;
    const key = row.providerId ? 'provider:' + row.providerId : 'local:' + row.id;
    const previous = byId.get(key);
    if (!previous || (!previous.point && point)) byId.set(key, { ...row, point });
  }
  const places: Candidate[] = [];
  for (const row of byId.values()) {
    if (!places.some(other => samePlace(row, other))) places.push(row);
  }
  return places;
}

export function rankPlaces(query: string, rows: Candidate[], origin?: Point): Candidate[] {
  const terms = words(query);
  const rail = !terms.includes('road') && (terms.includes('junction')
    || (terms.includes('railway') && terms.includes('station')));
  const qualifiers = rail
    ? terms.filter(t => !['station', 'junction', 'railway'].includes(t))
    : terms;

  const scored = uniquePlaces(rows).map(place => {
    const name = words(place.name);
    const address = words(place.locality);
    const type = words(place.type);
    const distanceKm = validPoint(origin) && place.point ? kilometres(origin, place.point) : undefined;
    const nearby = distanceKm == null ? 0 : distanceKm <= 5 ? 3 : distanceKm <= 25 ? 2 : 0;
    const station = ![...name, ...type].some(t =>
      ['route', 'road', 'hotel', 'lodging', 'hostel', 'restaurant', 'bus', 'shop', 'store'].includes(t))
      && ((type.includes('railway') && type.includes('station'))
        || name.includes('junction') || (name.includes('railway') && name.includes('station')));

    // A qualifier such as a city, station code or postcode beats proximity.
    // Address-only matches should never be treated like an exact POI title.
    const titleHits = qualifiers.filter(t => name.includes(t)).length;
    const complete = qualifiers.every(t => name.includes(t) || address.includes(t));
    const exact = name.join(' ') === terms.join(' ');
    const partial = name.join(' ').startsWith(terms.join(' '));
    const campus = !terms.includes('university') || name.includes('university') || type.includes('university');
    const relevant = rail ? station && complete
      : campus && (exact || partial || (complete && titleHits > 0));
    const generic = rail ? !qualifiers.length : terms.length === 1 &&
      (!exact || ['clinic', 'shop', 'hospital', 'pharmacy', 'cafe', 'restaurant', 'school', 'university'].includes(terms[0]));
    const weak = !relevant || (generic && distanceKm != null && distanceKm > 25);
    // A city-named station or junction can outrank a closer suburban stop,
    // but never use that bonus to bring a distant generic match above a local one.
    const hub = rail && station && !weak && (name.includes('junction') ||
      (name.length > 1 && !['railway', 'station'].includes(name[0]) && address.includes(name[0])));
    const areaMatch = relevant && matchesArea(terms, name, place.locality);
    const localName = relevant && !areaMatch && distanceKm != null && distanceKm <= 25;
    const score = (relevant ? 100 : 0) + (complete ? 20 : 0)
      + (areaMatch ? 25 : 0) + (localName && !rail ? 7 : 0)
      + (rail && station ? 10 : 0) + (exact && !generic ? 8 : 0)
      + (qualifiers.length ? 4 * titleHits / qualifiers.length : 0)
      + nearby + (hub ? 1.25 : 0);
    return { place: { ...place, distanceKm, weak }, score };
  });
  // Stable sort leaves equal matches in the provider's original order.
  return scored.sort((a, b) => b.score - a.score).map(({ place }) => place);
}
