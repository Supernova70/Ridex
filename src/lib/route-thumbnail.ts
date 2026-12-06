import type { GpsPoint } from '@/state/ride';

/** North-up local projection, uniform scale, bounded SVG complexity. */
export function routeThumbnail(points: readonly GpsPoint[], size = 64, pad = 11) {
  const valid = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
  if (!valid.length) return null;
  const origin = valid[0]!;
  const cosLat = Math.cos(origin.lat * Math.PI / 180);
  const projected = valid.map(p => ({
    x: (((p.lon - origin.lon + 540) % 360) - 180) * cosLat * 111_320,
    y: -(p.lat - origin.lat) * 111_320, ts: p.ts,
  }));
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  for (const p of projected) { minX=Math.min(minX,p.x);maxX=Math.max(maxX,p.x);minY=Math.min(minY,p.y);maxY=Math.max(maxY,p.y); }
  // Do not inflate a few metres of stationary GPS noise into a full-size route.
  const scale=(size-pad*2)/Math.max(maxX-minX,maxY-minY,100);
  const xy=(p: typeof projected[number]) => [size/2+(p.x-(minX+maxX)/2)*scale,size/2+(p.y-(minY+maxY)/2)*scale] as const;
  const stride=Math.max(1,Math.ceil(projected.length/256));
  let path='',penUp=true;
  for(let i=0;i<projected.length;i++) {
    const point=projected[i]!;
    if(i && point.ts-projected[i-1]!.ts>30_000) penUp=true;
    if(i%stride!==0 && i!==projected.length-1) continue;
    const [x,y]=xy(point);
    path+=`${penUp?'M':'L'}${x.toFixed(2)},${y.toFixed(2)} `;
    penUp=false;
  }
  return {path,start:xy(projected[0]!),end:xy(projected[projected.length-1]!)};
}
