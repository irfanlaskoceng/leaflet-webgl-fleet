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
