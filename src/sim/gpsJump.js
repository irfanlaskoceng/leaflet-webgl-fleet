// GPS jump simulator: turns a vehicle's true position into what a real GPS
// receiver might report. Deterministic (seeded) so a scenario can be replayed.
//
// Error types:
// - noise:  small jitter on every point (a few meters)
// - spike:  one wild point, the next point is fine again (multipath / bad point)
// - hold:   the point stays off by a fixed offset for several ticks, then snaps
//           back (tunnel exit, urban canyon, lost lock)

const METERS_PER_DEG_LAT = 111320

export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Offset (lat, lng) by meters north/east (flat-earth approximation, fine for < few km).
export function offsetMeters(lat, lng, northM, eastM) {
  return {
    lat: lat + northM / METERS_PER_DEG_LAT,
    lng: lng + eastM / (METERS_PER_DEG_LAT * Math.cos(lat * Math.PI / 180)),
  }
}

// Equirectangular distance in meters (accurate enough at city scale).
export function distanceMeters(a, b) {
  const meanLat = ((a.lat + b.lat) / 2) * Math.PI / 180
  const north = (b.lat - a.lat) * METERS_PER_DEG_LAT
  const east = (b.lng - a.lng) * METERS_PER_DEG_LAT * Math.cos(meanLat)
  return Math.hypot(north, east)
}

export const DEFAULT_GPS_JUMP_OPTIONS = {
  seed: 1,
  jumpRate: 0.0005, // probability per vehicle per point that a jump starts
  spikeShare: 0.6, // share of jumps that are single-point spikes (rest: hold)
  minJumpM: 80,
  maxJumpM: 600,
  holdMinTicks: 5,
  holdMaxTicks: 25,
  noiseM: 3,
}

export function createGpsJumpSimulator(options = {}) {
  const o = { ...DEFAULT_GPS_JUMP_OPTIONS, ...options }
  const rand = mulberry32(o.seed)
  const active = new Map() // id -> { type, north, east, ticksLeft, distanceM, started }
  const ended = new Map() // id -> finished jump, reported as 'end' on the next clean point
  const stats = { points: 0, spikes: 0, holds: 0, active: 0 }

  function startJump(id, type, distanceM) {
    const angle = rand() * Math.PI * 2
    const dist = distanceM ?? o.minJumpM + rand() * (o.maxJumpM - o.minJumpM)
    const ticks = type === 'spike'
      ? 1
      : o.holdMinTicks + Math.floor(rand() * (o.holdMaxTicks - o.holdMinTicks + 1))
    const jump = {
      type, distanceM: dist, ticksLeft: ticks, started: false,
      north: Math.cos(angle) * dist, east: Math.sin(angle) * dist,
    }
    active.set(id, jump)
    ended.delete(id)
    if (type === 'spike') stats.spikes++
    else stats.holds++
    stats.active = active.size
    return jump
  }

  return {
    stats,
    options: o,

    isJumping(id) { return active.has(id) },

    // Makes the next report() for this vehicle jump.
    forceJump(id, type = 'hold', distanceM) {
      return startJump(id, type, distanceM)
    },

    // Returns the reported point for a vehicle's true position, plus `event`:
    // { kind: 'start' | 'end', type, distanceM } on the first jumped point and on
    // the first clean point after a jump, otherwise null.
    report(id, lat, lng, { rate = o.jumpRate } = {}) {
      stats.points++
      let event = null
      let jump = active.get(id)
      if (!jump) {
        const finished = ended.get(id)
        if (finished) {
          ended.delete(id)
          event = { kind: 'end', type: finished.type, distanceM: finished.distanceM }
        } else if (rand() < rate) {
          jump = startJump(id, rand() < o.spikeShare ? 'spike' : 'hold')
        }
      }

      let north = (rand() * 2 - 1) * o.noiseM
      let east = (rand() * 2 - 1) * o.noiseM
      if (jump) {
        if (!jump.started) {
          jump.started = true
          event = { kind: 'start', type: jump.type, distanceM: jump.distanceM }
        }
        north += jump.north
        east += jump.east
        if (--jump.ticksLeft <= 0) {
          active.delete(id)
          ended.set(id, jump)
        }
      }
      stats.active = active.size
      return { ...offsetMeters(lat, lng, north, east), event }
    },

    reset() {
      active.clear()
      ended.clear()
      stats.points = stats.spikes = stats.holds = stats.active = 0
    },
  }
}
