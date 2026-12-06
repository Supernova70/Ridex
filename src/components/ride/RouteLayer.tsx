import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { GeoJSONSource, Layer, Marker, type CameraRef } from '@maplibre/maplibre-react-native';

import { routeBounds, toGeoJSONFeature } from '@/lib/geojson';
import { useNavigation } from '@/state/navigation';
import { colors } from '@/theme';

const ALT_ROUTE_LINE_STYLE = { lineColor: colors.onSurfaceVariant, lineWidth: 4, lineCap: 'round', lineJoin: 'round', lineOpacity: 0.6 } as const;
const SELECTED_ROUTE_GLOW_STYLE = { lineColor: colors.background, lineWidth: 9, lineCap: 'round', lineJoin: 'round', lineOpacity: 0.95 } as const;
const SELECTED_ROUTE_LINE_STYLE = { lineColor: colors.primary, lineWidth: 5, lineCap: 'round', lineJoin: 'round' } as const;

export default function RouteLayer({
  cameraRef,
  cameraPadding,
  originLat,
  originLon,
}: {
  cameraRef: React.RefObject<CameraRef | null>;
  cameraPadding: { top: number; bottom: number; left: number; right: number };
  originLat: number | null;
  originLon: number | null;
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
  const fitBounds = useCallback(() => {
    if (!selectedRoute?.coordinates.length) return;
    const { sw, ne } = routeBounds(selectedRoute.coordinates);
    cameraRef.current?.fitBounds([sw[0], sw[1], ne[0], ne[1]], { padding: cameraPadding });
  }, [cameraRef, selectedRoute, cameraPadding]);

  const shouldFitCamera =
    routes.length > 0 && status === 'preview';

  useEffect(() => {
    if (!shouldFitCamera) return;
    fitBounds();
  }, [fitBounds, shouldFitCamera]);

  if (!routes.length || (status !== 'preview' && status !== 'active')) return null;

  const destPin = destination && destination.lat !== 0 ? destination : null;

  return (
    <>
      {/* Alt route lines — rendered first (under selected) */}
      {routeShapes.map((shape, i) => {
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
      {selectedRouteShape && (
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

      {/* Origin marker (start dot) */}
      {originLat !== null && originLon !== null && (
        <Marker lngLat={[originLon, originLat]} anchor="center">
          <View style={markerStyles.originOuter}>
            <View style={markerStyles.originInner} />
          </View>
        </Marker>
      )}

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
