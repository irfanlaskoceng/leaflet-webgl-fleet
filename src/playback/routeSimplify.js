// Time-aware trajectory simplification (Douglas–Peucker with the synchronized
// Euclidean distance, "SED", a.k.a. TD-TR).
//
// Plain Douglas–Peucker keeps the shape but not the timing: a stop (many points
// at one spot) collapses into one segment, so a "traveled / not yet traveled"
// split interpolated by time would drift away from the vehicle. SED measures,
// for each dropped point, the distance between where it really was and where the
// simplified segment says it would be AT THAT SAME TIME. Keeping that under the
// tolerance preserves both geometry and timing.
//
// xs, ys: positions in meters (any planar frame), ts: times; all same length,
// sorted by time. Returns a Uint8Array mask of kept points (first/last always kept).
export function simplifySED(xs, ys, ts, count, toleranceM, keep = new Uint8Array(count)) {
  keep.fill(0, 0, count)
  if (count === 0) return keep
  keep[0] = 1
  keep[count - 1] = 1
  if (count < 3) return keep
  const tol2 = toleranceM * toleranceM
  // Explicit stack (no recursion: tracks can have tens of thousands of points).
  const stack = [0, count - 1]
  while (stack.length) {
    const last = stack.pop()
    const first = stack.pop()
    if (last - first < 2) continue
    const x0 = xs[first]; const y0 = ys[first]; const t0 = ts[first]
    const dx = xs[last] - x0; const dy = ys[last] - y0; const dt = ts[last] - t0
    let maxD2 = -1
    let index = -1
    for (let i = first + 1; i < last; i++) {
      const f = dt > 0 ? (ts[i] - t0) / dt : 0
      const ex = x0 + dx * f - xs[i]
      const ey = y0 + dy * f - ys[i]
      const d2 = ex * ex + ey * ey
      if (d2 > maxD2) { maxD2 = d2; index = i }
    }
    if (maxD2 > tol2) {
      keep[index] = 1
      stack.push(first, index, index, last)
    }
  }
  return keep
}
