// Pure marker helpers (no Leaflet/WebGL dependency) so they can be unit tested.

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v)))

function randomId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  return `vehicle-${uuid ?? Math.random().toString(36).slice(2)}`
}

export function normalizeMarker(input = {}, defaults = {}) {
  const id = input.id ?? randomId()
  const lat = Number(input.lat ?? input.latlng?.lat ?? input.latlng?.[0])
  const lng = Number(input.lng ?? input.latlng?.lng ?? input.latlng?.[1])
  const rawSize = input.size ?? defaults.defaultSize ?? [26, 42]
  const size = Array.isArray(rawSize) ? [Number(rawSize[0]), Number(rawSize[1])] : [Number(rawSize), Number(rawSize)]
  const rawColor = input.color ?? [1, 1, 1, 1]
  const rawAnchor = input.anchor ?? [0.5, 0.5]
  const heading = Number(input.heading ?? input.rotation ?? 0)
  const icon = String(input.icon ?? input.iconUrl ?? defaults.defaultIcon ?? '/icons/car.png')

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new TypeError(`Marker "${id}" membutuhkan lat dan lng valid.`)
  if (lat < -90 || lat > 90) throw new RangeError(`Marker "${id}" memiliki lat di luar rentang -90..90.`)
  if (size.some((v) => !Number.isFinite(v) || v <= 0)) throw new TypeError(`Marker "${id}" memiliki size tidak valid.`)
  if (!Number.isFinite(heading)) throw new TypeError(`Marker "${id}" memiliki heading tidak valid.`)
  if (!Array.isArray(rawColor) || rawColor.length < 3 || rawColor.some((v) => !Number.isFinite(Number(v)))) {
    throw new TypeError(`Marker "${id}" memiliki warna tidak valid.`)
  }
  if (!Array.isArray(rawAnchor) || rawAnchor.length !== 2 || rawAnchor.some((v) => !Number.isFinite(Number(v)))) {
    throw new TypeError(`Marker "${id}" memiliki anchor tidak valid.`)
  }

  const labelPriority = Number(input.labelPriority ?? 0)
  if (!Number.isFinite(labelPriority)) throw new TypeError(`Marker "${id}" memiliki labelPriority tidak valid.`)

  return {
    id, lat, lng, heading: ((heading % 360) + 360) % 360, icon, size,
    color: [clamp01(rawColor[0]), clamp01(rawColor[1]), clamp01(rawColor[2]), clamp01(rawColor[3] ?? 1)],
    anchor: [clamp01(rawAnchor[0]), clamp01(rawAnchor[1])],
    name: input.name == null || input.name === '' ? undefined : String(input.name),
    // undefined/null = default (name, else id); false = hidden; otherwise custom text.
    label: input.label == null ? undefined : input.label === false ? false : String(input.label),
    labelPriority,
  }
}

// Text shown under the sprite: explicit label, else name ("Truck 049"), else id ("VH-049").
export function labelText(m) {
  if (m.label === false) return null
  const text = m.label ?? m.name ?? String(m.id)
  return text === '' ? null : text
}

// Stored markers only keep canonical fields (lat/lng/heading/icon). If an update
// uses an alias (latlng/rotation/iconUrl), drop the canonical value so the alias
// is not shadowed by the old one in normalizeMarker().
export function mergeMarkerChanges(current, changes, id) {
  const merged = { ...current, ...changes, id }
  if (changes.latlng != null && changes.lat == null && changes.lng == null) {
    delete merged.lat
    delete merged.lng
  }
  if (changes.rotation != null && changes.heading == null) delete merged.heading
  if (changes.iconUrl != null && changes.icon == null) delete merged.icon
  return merged
}

// Copy without internal fields (projected coordinates) and with cloned arrays.
export function toPublicMarker(m) {
  return {
    id: m.id, lat: m.lat, lng: m.lng, heading: m.heading, icon: m.icon,
    size: [...m.size], color: [...m.color], anchor: [...m.anchor],
    name: m.name, label: m.label, labelPriority: m.labelPriority,
  }
}
