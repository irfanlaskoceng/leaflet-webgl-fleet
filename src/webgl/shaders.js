// a_position is relative to a projection origin, in pixels at the upload zoom.
// Panning only changes u_offset (origin's container point) and zooming changes
// u_scale, so the instance buffer does not need to be re-uploaded for either.
export const VEHICLE_VERTEX_SHADER = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec2 a_position;
in vec2 a_size;
in float a_heading;
in vec4 a_tint;
in vec2 a_anchor;
uniform vec2 u_resolution;
uniform vec2 u_offset;
uniform float u_scale;
out vec2 v_uv;
out vec4 v_tint;
void main() {
  vec2 local = (a_corner - a_anchor) * a_size;
  float angle = radians(a_heading);
  float c = cos(angle);
  float s = sin(angle);
  // Screen Y points downward: heading 0=north, 90=east.
  vec2 rotated = vec2(c * local.x - s * local.y, s * local.x + c * local.y);
  vec2 pixel = a_position * u_scale + u_offset + rotated;
  vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
  clip.y *= -1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_corner;
  v_tint = a_tint;
}`

// a_offset is the label center relative to the vehicle (CSS px), a_rotation its
// angle (deg, clockwise). Unrotated labels snap their top-left corner to the
// device pixel grid so atlas texels map 1:1 to screen pixels (crisp text).
export const LABEL_VERTEX_SHADER = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec2 a_position;
in vec2 a_offset;
in vec2 a_size;
in vec4 a_uv;
in float a_rotation;
uniform vec2 u_resolution;
uniform vec2 u_offset;
uniform float u_scale;
uniform float u_dpr;
out vec2 v_uv;
void main() {
  vec2 center = a_position * u_scale + u_offset + a_offset;
  vec2 pixel;
  if (a_rotation == 0.0) {
    vec2 topLeft = floor((center - 0.5 * a_size) * u_dpr + 0.5) / u_dpr;
    pixel = topLeft + a_corner * a_size;
  } else {
    vec2 local = (a_corner - 0.5) * a_size;
    float angle = radians(a_rotation);
    float c = cos(angle);
    float s = sin(angle);
    pixel = center + vec2(c * local.x - s * local.y, s * local.x + c * local.y);
  }
  vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
  clip.y *= -1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = mix(a_uv.xy, a_uv.zw, a_corner);
}`

export const LABEL_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
in vec2 v_uv;
out vec4 outColor;
void main() {
  // Atlas is premultiplied (uploaded with UNPACK_PREMULTIPLY_ALPHA_WEBGL).
  outColor = texture(u_texture, v_uv);
}`

// Route segments: one instanced quad per segment, expanded to u_width px in
// screen space. Positions are world coordinates relative to an origin (scale 1),
// so zooming/panning only changes u_worldScale/u_offset: nothing is re-uploaded.
// The traveled / not-yet-traveled split is decided per fragment from the
// interpolated time, so it sits exactly at the vehicle even mid-segment.
export const ROUTE_VERTEX_SHADER = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec2 a_p0;
in vec2 a_p1;
in vec2 a_t;
in vec2 a_dist;
in float a_vehicle;
uniform vec2 u_resolution;
uniform vec2 u_offset;
uniform float u_worldScale;
uniform float u_width;
uniform float u_selected;
uniform float u_onlyVehicle; // >= 0: draw only this vehicle's segments
uniform float u_aa; // antialiasing margin per side, in device px (smaller in dense views)
uniform float u_dpr;
// Arrow pass: 0 = lines; 1 = a direction marker at each segment's end point on the
// not-yet-traveled part only; 2 = on the whole route.
uniform float u_arrows;
uniform float u_arrowSize; // marker size, px
uniform float u_arrowMinPx; // minimum on-screen spacing between markers, px
uniform float u_time;
out float v_t;
out float v_dist;
out float v_across;
out float v_halfWidth;
out float v_vehicle;
out vec2 v_local; // arrow pass: px from the marker center, x along travel
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // degenerate, outside the clip volume
  if (u_onlyVehicle >= 0.0 && abs(a_vehicle - u_onlyVehicle) >= 0.5) return;
  vec2 s0 = a_p0 * u_worldScale + u_offset;
  vec2 s1 = a_p1 * u_worldScale + u_offset;
  vec2 d = s1 - s0;
  float len = length(d);
  vec2 dir = len > 1e-6 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  bool selected = abs(a_vehicle - u_selected) < 0.5;
  v_t = a_t.y;
  v_vehicle = a_vehicle;
  if (u_arrows > 0.5) {
    if (u_arrows < 1.5 && a_t.y <= u_time) return;
    // Even spacing on screen: a marker sits on this segment's end point only when
    // the route's cumulative on-screen distance passes a multiple of
    // u_arrowMinPx inside the segment. Points farther apart than that all get one.
    if (floor(a_dist.y * u_worldScale / u_arrowMinPx) == floor(a_dist.x * u_worldScale / u_arrowMinPx)) return;
    vec2 half_ = vec2(u_arrowSize * 0.5 + 1.5 + 1.0 / u_dpr); // marker + rim + antialiasing
    vec2 local = (a_corner * 2.0 - 1.0) * half_;
    vec2 pixel = s1 + dir * local.x + nrm * local.y;
    vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
    clip.y *= -1.0;
    gl_Position = vec4(clip, 0.0, 1.0);
    v_local = local;
    return;
  }
  // Antialiasing margin (device px) on each side.
  float halfW = (selected ? u_width * 1.6 : u_width) * 0.5 + u_aa / u_dpr;
  float across = a_corner.y * 2.0 - 1.0;
  float ext = (a_corner.x * 2.0 - 1.0) * halfW; // overlap neighbors to close joints
  vec2 pixel = mix(s0, s1, a_corner.x) + nrm * across * halfW + dir * ext;
  vec2 clip = (pixel / u_resolution) * 2.0 - 1.0;
  clip.y *= -1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
  v_t = mix(a_t.x, a_t.y, a_corner.x);
  v_dist = mix(a_dist.x, a_dist.y, a_corner.x) * u_worldScale + ext;
  v_across = across * halfW;
  v_halfWidth = halfW;
  v_local = vec2(0.0);
}`

export const ROUTE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform float u_time;
uniform float u_selected;
uniform float u_dimOthers;
uniform float u_hideFuture; // 1: do not draw the not-yet-traveled part (dense views)
uniform float u_aa;
uniform float u_dpr;
uniform float u_arrows;
uniform float u_arrowSize;
uniform float u_arrowShape; // 0 chevron, 1 triangle, 2 dot, 3 image (u_texture)
uniform sampler2D u_texture;
uniform float u_futureAlpha; // opacity of the not-yet-traveled line
in float v_t;
in float v_dist;
in float v_across;
in float v_halfWidth;
in float v_vehicle;
in vec2 v_local;
out vec4 outColor;
// Distinct, stable color per vehicle (golden-ratio hue spacing).
vec3 vehicleColor(float v) {
  float h = fract(v * 0.61803398875 + 0.12);
  vec3 rgb = clamp(abs(fract(h + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return mix(vec3(0.25), rgb, 0.85);
}
float sdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
// Signed distance (px, negative inside) of a marker pointing along +x.
float markerDistance(vec2 p, float size, float shape) {
  if (shape < 0.5) { // chevron: open ">" stroke
    vec2 tip = vec2(size * 0.22, 0.0);
    vec2 arm = vec2(-size * 0.22, size * 0.4);
    float d = min(sdSegment(p, tip, arm), sdSegment(p, tip, vec2(arm.x, -arm.y)));
    return d - max(0.8, size * 0.11);
  }
  if (shape < 1.5) { // filled triangle
    float h = size, w = size * 0.4;
    return max(-(p.x + h * 0.5), (abs(p.y) * h + w * p.x - w * h * 0.5) / sqrt(h * h + w * w));
  }
  return length(p) - size * 0.3; // dot
}
void main() {
  bool selected = abs(v_vehicle - u_selected) < 0.5;
  float aa = max(u_aa, 0.01) / u_dpr;
  vec3 base = vehicleColor(v_vehicle);
  if (u_arrows > 0.5 && u_arrowShape > 2.5) {
    // Image marker: the picture points up (like a vehicle icon at heading 0),
    // so "up" in the image follows the direction of travel. Drawn as-is.
    vec2 uv = vec2(0.5 + v_local.y / u_arrowSize, 0.5 - v_local.x / u_arrowSize);
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) discard;
    vec4 texel = texture(u_texture, uv); // premultiplied
    if (texel.a < 0.02) discard;
    if (u_selected >= 0.0 && !selected) texel *= u_dimOthers;
    outColor = texel;
    return;
  }
  if (u_arrows > 0.5) {
    // Marker with a 1 px rim. Colors contrast with the line underneath:
    // traveled (solid line) = white with a dark rim, not yet traveled = vehicle
    // color with a white rim.
    float aaPx = 0.75 / u_dpr;
    float sd = markerDistance(v_local, u_arrowSize, u_arrowShape) - 1.0; // outer edge incl. rim
    float shape = 1.0 - smoothstep(-aaPx, aaPx, sd);
    if (shape <= 0.0) discard;
    bool traveled = v_t <= u_time;
    vec3 core = traveled ? vec3(1.0) : base;
    vec3 rim = traveled ? base * 0.45 : vec3(1.0);
    vec3 rgb = mix(core, rim, smoothstep(-1.0 - aaPx, -1.0 + aaPx, sd));
    float a = shape;
    if (u_selected >= 0.0 && !selected) a *= u_dimOthers;
    outColor = vec4(rgb * a, a);
    return;
  }
  float edge = 1.0 - smoothstep(v_halfWidth - 2.0 * aa, v_halfWidth, abs(v_across));
  vec4 color;
  if (v_t <= u_time) {
    color = vec4(base, selected ? 1.0 : 0.85); // traveled: solid
  } else {
    if (u_hideFuture > 0.5) discard;
    color = vec4(base, u_futureAlpha); // not yet traveled: plain, transparent
  }
  if (u_selected >= 0.0 && !selected) color.a *= u_dimOthers;
  float a = color.a * edge;
  outColor = vec4(color.rgb * a, a); // premultiplied
}`

export const VEHICLE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
in vec2 v_uv;
in vec4 v_tint;
out vec4 outColor;
void main() {
  vec4 texel = texture(u_texture, v_uv);
  if (texel.a < 0.04) discard;
  // Texture is premultiplied, so tint alpha must scale rgb as well.
  outColor = texel * vec4(v_tint.rgb * v_tint.a, v_tint.a);
}`
