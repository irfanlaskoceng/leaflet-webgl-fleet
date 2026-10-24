// Display text shared by the playback panel and the vehicle popup/detail.
import { STATE } from '../playback/interpolate.js'

export const STATE_TEXT = {
  [STATE.MOVING]: 'bergerak',
  [STATE.STOPPED]: 'berhenti',
  [STATE.GAP]: 'tidak ada sinyal',
  [STATE.ENDED]: 'data berakhir',
  [STATE.HIDDEN]: 'belum ada data',
  [STATE.LOADING]: 'memuat…',
}

const timeFormat = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})
export const dateFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' })
export const fmtTime = (ms) => timeFormat.format(ms).replace(/\./g, ':')
