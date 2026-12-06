export function toGeoJSONFeature(coordinates: [number, number][]): GeoJSON.Feature {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: coordinates.map(([lat, lon]) => [lon, lat]),
    },
    properties: {},
  };
}

export function routeBounds(coordinates: [number, number][]) {
  let minLat = Infinity, maxLat = -Infinity;
  let minLon = Infinity, maxLon = -Infinity;
  for (const [lat, lon] of coordinates) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  // fitBounds expects [[sw_lng, sw_lat], [ne_lng, ne_lat]]
  return {
    sw: [minLon, minLat] as [number, number],
    ne: [maxLon, maxLat] as [number, number],
  };
}

export function extractLngLat(event: any): { lon: number; lat: number } | null {
  const c =
    event?.nativeEvent?.lngLat ??
    event?.nativeEvent?.coordinates ??
    event?.nativeEvent?.geometry?.coordinates;
  if (!c) return null;
  if (Array.isArray(c)) return { lon: c[0], lat: c[1] };
  if (typeof c.lng === 'number') return { lon: c.lng, lat: c.lat };
  return null;
}
