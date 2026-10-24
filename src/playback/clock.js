// Master playback clock shared by all vehicles.
//
// Time advances by real elapsed time × speed (not by a fixed step per frame), so
// playback runs at the same pace at any FPS. Advancing incrementally (instead of
// t = tStart + (now - wallStart) × speed) means pause, seek and speed changes
// need no re-anchoring and can never make the clock jump.
//
// When the page becomes hidden, call suspend(): the next tick only re-takes the
// reference, so playback resumes where it was instead of leaping ahead.
// maxFrameMs is only a safety net for stalls nobody reported (debugger, long
// task); it must stay well above a slow frame, or low-FPS devices (and
// throttled background frames at ~1 FPS) would play back slower than real time.
export class PlaybackClock {
  constructor({ start, end, speed = 1, maxFrameMs = 2000 } = {}) {
    if (!(end > start)) throw new RangeError('Rentang waktu playback tidak valid (end harus > start).')
    this.start = start
    this.end = end
    this.time = start
    this.speed = speed
    this.maxFrameMs = maxFrameMs
    this.playing = false
    this._lastNow = null
  }

  get progress() { return (this.time - this.start) / (this.end - this.start) }

  get ended() { return this.time >= this.end }

  play() {
    if (this.ended) this.time = this.start // replay from the beginning
    this.playing = true
    this._lastNow = null // the next tick only sets the reference
  }

  pause() {
    this.playing = false
    this._lastNow = null
  }

  stop() {
    this.pause()
    this.time = this.start
  }

  // The time between the last tick and the next one does not count (hidden tab).
  suspend() {
    this._lastNow = null
  }

  seek(time) {
    this.time = Math.min(this.end, Math.max(this.start, time))
  }

  setSpeed(speed) {
    if (!(speed > 0)) throw new RangeError('Kecepatan playback harus > 0.')
    this.speed = speed
  }

  setRange(start, end) {
    if (!(end > start)) throw new RangeError('Rentang waktu playback tidak valid (end harus > start).')
    this.start = start
    this.end = end
    this.seek(this.time)
  }

  // Call once per frame with a monotonic timestamp (rAF time or performance.now()).
  // Returns the playback time.
  tick(now) {
    if (!this.playing) return this.time
    if (this._lastNow !== null) {
      const dt = Math.min(Math.max(0, now - this._lastNow), this.maxFrameMs)
      this.time += dt * this.speed
      if (this.time >= this.end) {
        this.time = this.end
        this.pause()
        return this.time
      }
    }
    this._lastNow = now
    return this.time
  }
}
