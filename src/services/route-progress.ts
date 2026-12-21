import type { RideLocation } from '@/platform/ride-location';
import type { PlannedRoute } from '@/services/routing';

type Coordinate = [number, number];
const METRES_PER_DEGREE = 6371000 * Math.PI / 180;
const MAX_ERROR_M = 25;
const REACH_M = 15;
const MAX_SEGMENTS = 128;
const MAX_STEPS = 4;

function eastMetres(a: Coordinate, b: Coordinate) {
  const degrees = b[1] - a[1];
  const wrapped = degrees > 180 ? degrees - 360 : degrees < -180 ? degrees + 360 : degrees;
  return wrapped * METRES_PER_DEGREE * Math.cos(a[0] * Math.PI / 180);
}

function metres(a: Coordinate, b: Coordinate) {
  return Math.hypot(eastMetres(a, b), (b[0] - a[0]) * METRES_PER_DEGREE);
}

/** One tracker per active route. Distances are offsets along the decoded [lat, lon] line. */
export function createRouteProgress(route: PlannedRoute) {
  const { coordinates: line = [], steps } = route;
  const offsets = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) {
    offsets[i] = offsets[i - 1] + metres(line[i - 1], line[i]);
  }
  const end = offsets[line.length - 1];

  function segmentAt(distance: number) {
    let low = 0;
    let high = line.length - 1;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (offsets[mid] <= distance) low = mid;
      else high = mid;
    }
    return low;
  }

  // Prefer the expected occurrence of an intersection when the road doubles back.
  // Project onto segments so simplified geometry needn't contain a vertex at each turn.
  function project(point: Coordinate, first: number, min: number, max: number, expected: number,
    limit = Math.min(first + MAX_SEGMENTS, line.length - 1)): number | undefined {
    let best = Infinity;
    let offset: number | undefined;
    // Dense geometry after a signal gap can span more than one window.
    // Sample across the whole range, then refine only the best neighborhood.
    const stride = Math.max(1, Math.ceil((limit - first) / MAX_SEGMENTS));
    let closest = first;
    for (let i = first; i < limit && offsets[i] <= max; i += stride) {
      const a = line[i];
      const b = line[i + 1];
      const length = offsets[i + 1] - offsets[i];
      if (length === 0) continue;
      const dx = eastMetres(a, b);
      const dy = (b[0] - a[0]) * METRES_PER_DEGREE;
      const x = eastMetres(a, point);
      const y = (point[0] - a[0]) * METRES_PER_DEGREE;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (length * length)));
      const along = offsets[i] + t * length;
      if (along < min || along > max) continue;
      const error = Math.hypot(x - t * dx, y - t * dy);
      const score = error + Math.abs(along - expected) * 0.02;
      if ((stride > 1 || error <= MAX_ERROR_M) && score < best) {
        best = score;
        offset = along;
        closest = i;
      }
    }
    if (stride > 1 && offset !== undefined) {
      const radius = Math.min(stride, MAX_SEGMENTS / 2);
      return project(point, Math.max(first, closest - radius), min, max, expected, Math.min(limit, closest + radius));
    }
    return offset;
  }

  // Provider distances locate a small search window. Re-anchor each step so
  // rounding in earlier legs doesn't accumulate over long routes.
  let expected = 0;
  let previous = 0;
  const starts = steps.map(step => {
    const first = Math.max(0, segmentAt(expected) - MAX_SEGMENTS / 2);
    const anchor = project([step.lat, step.lon], first, previous, end, expected);
    if (anchor !== undefined) previous = anchor;
    expected = (anchor ?? expected) + step.distance;
    return anchor;
  });

  let index = -1;
  let progress = 0;
  let lastTime = 0;
  return function update(current: number, fix: RideLocation) {
    const { latitude, longitude, accuracy } = fix.coords;
    const time = fix.timestamp;
    if (!(end > 0) || starts[current] === undefined || !Number.isFinite(time) || time <= lastTime ||
        time < Date.now() - 30_000 ||
        (accuracy != null && (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > MAX_ERROR_M))) return;

    // Manual advance moves the search window to the new segment.
    if (index !== current) {
      index = current;
      progress = starts[current];
      lastTime = 0;
    }
    const point: Coordinate = [latitude, longitude];
    const elapsed = (time - lastTime) / 1000;
    // A nearby later road can be kilometres ahead along a hairpin. Limit both
    // plausible movement between fixes and catch-up after a signal gap.
    const ahead = lastTime ? Math.min(1500, 70 * elapsed + 10) : 300;
    const min = Math.max(0, progress - MAX_ERROR_M);
    const max = progress + ahead;
    const match = project(point, segmentAt(min), min, max, progress, segmentAt(max) + 1);
    if (match === undefined) return;
    const candidate = Math.max(progress, match);

    // Catch missed turns without emitting stale intermediate frames. Never
    // cross an unvisited stop or declare arrival based on projection alone.
    let next = current;
    while (next + 1 < steps.length && next - current < MAX_STEPS) {
      const target = steps[next + 1];
      const anchor = starts[next + 1];
      if (anchor === undefined || anchor - candidate > REACH_M) break;
      const close = metres(point, [target.lat, target.lon]) <= REACH_M;
      const stop = target.via || /^(?:depart|via|arrive|arrival|destination|finish|waypoint)(?:$|[-_\s])/i.test(target.maneuver);
      // Leave the search window before an unconfirmed stop so a later fix
      // back at the stop is still eligible, including after a GPS overshoot.
      if (!close && candidate >= anchor && (stop || candidate - anchor < REACH_M)) return;
      if (!close && candidate < anchor) break;
      next++;
      if (stop || candidate <= anchor) break;
    }
    const target = next + 1 < steps.length ? starts[next + 1] : end;
    // Never commit progress beyond a maneuver we haven't checked (especially a via).
    if (target === undefined || (next - current === MAX_STEPS && candidate > target)) return;
    index = next;
    progress = candidate;
    lastTime = time;
    return { index, distance: Math.max(0, target - progress) };
  };
}
