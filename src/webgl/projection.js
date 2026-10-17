// Fast path for Web Mercator (EPSG:3857, Leaflet's default CRS): world
// coordinates at scale 1, i.e. crs.latLngToPoint(latlng, 0) / crs.scale(0),
// without allocating LatLng/Point objects. Same clamping as
// L.Projection.SphericalMercator.
const MAX_LATITUDE = 85.0511287798
const D = Math.PI / 180

export function mercatorWorld(lat, lng, out) {
  const clamped = Math.max(Math.min(MAX_LATITUDE, lat), -MAX_LATITUDE)
  const sin = Math.sin(clamped * D)
  out.wx = lng / 360 + 0.5
  out.wy = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)
  return out
}
