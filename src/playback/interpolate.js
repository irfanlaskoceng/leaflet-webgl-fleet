// Pure helpers for sampling a vehicle's history at a playback time.

export const STATE = Object.freeze({
  HIDDEN: 'hidden', // before the vehicle's first point (or no recent data)
  MOVING: 'moving', // interpolated between two points
  STOPPED: 'stopped', // speed ~0: position held still (no GPS jitter)
  GAP: 'gap', // points too far apart in time: shown at the last point, not interpolated
  ENDED: 'ended', // after the vehicle's last point in the range
  LOADING: 'loading', // the needed history chunk is not loaded yet
})

// Last index i in [lo, hi) with ts[i] <= t, or lo - 1 when t is before ts[lo].
// `hint` (a previous result) makes sequential playback O(1): the answer is
// usually the same index or a few steps ahead. Falls back to binary search.
export function seekIndex(ts, t, lo, hi, hint = -1) {
  if (hi <= lo) return lo - 1
  if (hint >= lo && hint < hi && ts[hint] <= t) {
    let i = hint
    for (let steps = 0; steps < 8; steps++) {
      if (i + 1 >= hi || ts[i + 1] > t) return i
      i++
    }
    lo = i // keep searching forward from here
  }
  // Binary search for the first index with ts > t.
  let a = lo
  let b = hi
  while (a < b) {
    const mid = (a + b) >>> 1
    if (ts[mid] <= t) a = mid + 1
    else b = mid
  }
  return a - 1
}

// Interpolates an angle in degrees along the shortest arc (359° -> 1° passes 0°).
export function lerpAngle(a, b, f) {
  const delta = ((((b - a) % 360) + 540) % 360) - 180
  return (((a + delta * f) % 360) + 360) % 360
}

// Decides how to show the span between two consecutive points.
export function classifySegment(dtMs, speed0, speed1, { gapMs, stopKmh }) {
  if (dtMs > gapMs) return STATE.GAP
  if (speed0 < stopKmh && speed1 < stopKmh) return STATE.STOPPED
  return STATE.MOVING
}
