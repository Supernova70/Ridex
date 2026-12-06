import { memo, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Camera, GeoJSONSource, Layer, Map, Marker } from '@maplibre/maplibre-react-native';
import type { GpsPoint } from '@/state/ride';
import { colors, fonts } from '@/theme';

const ROUTE_STYLE = {lineColor: colors.primary, lineWidth: 4, lineCap: 'round', lineJoin: 'round'} as const;
const PADDING = {top: 52, bottom: 52, left: 32, right: 32};

/** Recorded GPS positions over real streets; gaps remain gaps. No invented roads. */
function RideTraceMap({points}: {points: GpsPoint[]}) {
  const [failed, setFailed] = useState(false);
  const {feature, bounds, first, last} = useMemo(() => {
    const valid = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat)<=85 && Math.abs(p.lon)<=180);
    const segments: number[][][] = []; let segment: number[][] = [];
    let minLat=Infinity,maxLat=-Infinity,minLon=Infinity,maxLon=-Infinity;
    valid.forEach((point,i) => {
      if (i>0 && point.ts-valid[i-1].ts>30000) { if(segment.length>1) segments.push(segment); segment=[]; }
      segment.push([point.lon,point.lat]);
      minLat=Math.min(minLat,point.lat);maxLat=Math.max(maxLat,point.lat);
      minLon=Math.min(minLon,point.lon);maxLon=Math.max(maxLon,point.lon);
    });
    if(segment.length>1)segments.push(segment);
    return {feature:{type:'Feature' as const,properties:{},geometry:{type:'MultiLineString' as const,coordinates:segments}},
      bounds:[minLon-0.0001,minLat-0.0001,maxLon+0.0001,maxLat+0.0001] as [number,number,number,number],first:valid[0],last:valid.at(-1)};
  },[points]);
  if (!first || !last) return null;
  return <View style={styles.fill}>
    <Map style={styles.fill} mapStyle="https://tiles.openfreemap.org/styles/dark" preferredFramesPerSecond={30}
      onDidFailLoadingMap={() => setFailed(true)} onDidFinishLoadingMap={() => setFailed(false)}>
      <Camera bounds={bounds} padding={PADDING} maxZoom={17} />
      <GeoJSONSource id="ride-history-trace" data={feature}><Layer id="ride-history-line" type="line" style={ROUTE_STYLE}/></GeoJSONSource>
      <Marker id="ride-start" lngLat={[first.lon,first.lat]}><View style={styles.start}/></Marker>
      <Marker id="ride-end" lngLat={[last.lon,last.lat]}><View style={styles.end}/></Marker>
    </Map>
    {failed && <View style={styles.notice}><Text style={styles.noticeText}>Street map unavailable. Check your internet connection.</Text></View>}
  </View>;
}
const styles=StyleSheet.create({fill:{flex:1},start:{width:14,height:14,borderRadius:7,backgroundColor:colors.secondary,borderColor:colors.onSurface,borderWidth:2},end:{width:14,height:14,borderRadius:7,backgroundColor:colors.primary,borderColor:colors.onSurface,borderWidth:2},notice:{position:'absolute',left:16,right:16,top:60,padding:12,backgroundColor:colors.surfaceContainer},noticeText:{fontFamily:fonts.body,color:colors.onSurface,fontSize:12}});
export default memo(RideTraceMap);
