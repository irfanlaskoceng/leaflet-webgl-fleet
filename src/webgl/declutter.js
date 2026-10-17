// Greedy label collision removal. `rects` ({ x, y, w, h } in screen pixels) must
// already be in priority order; a rect is kept only if it does not overlap any
// rect kept before it. A uniform grid keeps each check local.
//
// Returns the indices of the kept rects.
export function declutter(rects, cellSize = 64) {
  const cells = new Map() // hashed cell -> indices of kept rects
  const kept = []
  // Hash collisions only cause extra overlap checks, never wrong results.
  const keyOf = (cx, cy) => Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)

  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const x0 = Math.floor(r.x / cellSize)
    const y0 = Math.floor(r.y / cellSize)
    const x1 = Math.floor((r.x + r.w) / cellSize)
    const y1 = Math.floor((r.y + r.h) / cellSize)

    let blocked = false
    for (let cx = x0; cx <= x1 && !blocked; cx++) {
      for (let cy = y0; cy <= y1 && !blocked; cy++) {
        const bucket = cells.get(keyOf(cx, cy))
        if (!bucket) continue
        for (const j of bucket) {
          const o = rects[j]
          if (r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h) {
            blocked = true
            break
          }
        }
      }
    }
    if (blocked) continue

    kept.push(i)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = keyOf(cx, cy)
        const bucket = cells.get(key)
        if (bucket) bucket.push(i)
        else cells.set(key, [i])
      }
    }
  }
  return kept
}
