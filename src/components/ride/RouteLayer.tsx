import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GeoJSONSource, Layer, Marker, type CameraRef } from '@maplibre/maplibre-react-native';

import { trafficLegend } from '@/components/ride/traffic-legend';
import { routeBounds, toGeoJSONFeature } from '@/lib/geojson';
import { useNavigation } from '@/state/navigation';
import { colors } from '@/theme';

const ALT_ROUTE_LINE_STYLE = { lineColor: colors.onSurfaceVariant, lineWidth: 4, lineCap: 'round', lineJoin: 'round', lineOpacity: 0.6 } as const;
const SELECTED_ROUTE_GLOW_STYLE = { lineColor: colors.background, lineWidth: 9, lineCap: 'round', lineJoin: 'round', lineOpacity: 0.95 } as const;
const SELECTED_ROUTE_LINE_STYLE = { lineColor: colors.primary, lineWidth: 5, lineCap: 'round', lineJoin: 'round' } as const;

export default function RouteLayer({
  cameraRef,
  cameraPadding,
  ready,
}: {
  cameraRef: React.RefObject<CameraRef | null>;
  cameraPadding: { top: number; bottom: number; left: number; right: number };
  ready: boolean;
}) {
  const routes = useNavigation((s) => s.routes);
  const selectedRouteIndex = useNavigation((s) => s.selectedRouteIndex);
  const destination = useNavigation((s) => s.destination);
  const status = useNavigation((s) => s.status);

  const routeShapes = useMemo(
    () => routes.map((route) => toGeoJSONFeature(route.coordinates)),
    [routes],
  );

  const selectedRouteShape = routeShapes[selectedRouteIndex] ?? null;
  const selectedRoute = routes[selectedRouteIndex] ?? null;
  // A snapshot at planning time, never presented as live guidance.
  const trafficShape = useMemo<GeoJSON.FeatureCollection | null>(() => {
    if (status !== 'preview' || !selectedRoute?.traffic?.length) return null;
    return {
      type: 'FeatureCollection',
      features: selectedRoute.traffic.map(({ start, end, level }) => ({
        ...toGeoJSONFeature(selectedRoute.coordinates.slice(start, end + 1)),
        properties: { color: trafficLegend[level].color },
      })),
    };
  }, [status, selectedRoute]);
  const destPin = destination?.name === '__PIN_DROP__' ? null : destination;
  const showRoute = status === 'preview' || status === 'active';
  const start = selectedRoute?.coordinates[0];

  useEffect(() => {
    if (!ready || !destPin || status === 'active' || status === 'arrived') return;
    if (status === 'preview' && selectedRoute?.coordinates.length) {
      // Roads can end short of the selected POI. Fit both without snapping the pin.
      const via = destPin.waypoints?.map(({ lat, lon }): [number, number] => [lat, lon]) ?? [];
      const { sw, ne } = routeBounds([...selectedRoute.coordinates, ...via, [destPin.lat, destPin.lon]]);
      cameraRef.current?.fitBounds([...sw, ...ne], { padding: cameraPadding });
    } else {
      cameraRef.current?.jumpTo({
        center: [destPin.lon, destPin.lat], zoom: 16, padding: cameraPadding,
      });
    }
  }, [ready, cameraRef, cameraPadding, destPin, selectedRoute, status]);

  if (!destPin || status === 'arrived') return null;

  return (
    <>
      {/* Alt route lines — rendered first (under selected) */}
      {showRoute && routeShapes.map((shape, i) => {
        if (i === selectedRouteIndex) return null;
        return (
          <GeoJSONSource key={`alt-${i}`} id={`altRoute${i}`} data={shape}>
            <Layer
              id={`altLine${i}`}
              type="line"
              style={ALT_ROUTE_LINE_STYLE}
            />
          </GeoJSONSource>
        );
      })}

      {/* Selected route — glow + solid line */}
      {showRoute && selectedRouteShape && (
        <GeoJSONSource id="routeSource" data={selectedRouteShape}>
          <Layer
            id="routeGlow"
            type="line"
            style={SELECTED_ROUTE_GLOW_STYLE}
          />
          <Layer
            id="routeLine"
            type="line"
            style={SELECTED_ROUTE_LINE_STYLE}
          />
        </GeoJSONSource>
      )}

      {trafficShape && (
        <GeoJSONSource id="routeTrafficSource" data={trafficShape}>
          <Layer
            id="routeTraffic"
            type="line"
            style={{ lineColor: ['get', 'color'], lineWidth: 6, lineCap: 'round', lineJoin: 'round' }}
          />
        </GeoJSONSource>
      )}

      {/* Origin marker (start dot) */}
      {showRoute && start && (
        <Marker lngLat={[start[1], start[0]]} anchor="center">
          <View style={markerStyles.originOuter}>
            <View style={markerStyles.originInner} />
          </View>
        </Marker>
      )}

      {showRoute && destPin.waypoints?.map((stop, i) => (
        <Marker key={i} lngLat={[stop.lon, stop.lat]} anchor="center">
          <View style={markerStyles.via} accessibilityLabel={stop.name}>
            <Text style={markerStyles.number}>{i + 1}</Text>
          </View>
        </Marker>
      ))}
      {/* Destination marker (end pin) */}
      {destPin && (
        <Marker lngLat={[destPin.lon, destPin.lat]} anchor="bottom">
          <View style={markerStyles.destPin}>
            <MaterialCommunityIcons color="#FFFFFF" name="map-marker" size={22} />
          </View>
        </Marker>
      )}
    </>
  );
}

const markerStyles = StyleSheet.create({
  via: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.background,
    alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: colors.primary },
  number: { color: colors.onSurface, fontWeight: '700' },
  originOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(255,107,0,0.25)',
    borderWidth: 2,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  originInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  destPin: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.primary,
    shadowOpacity: 0.5,
    shadowRadius: 6,
    elevation: 6,
  },
});
