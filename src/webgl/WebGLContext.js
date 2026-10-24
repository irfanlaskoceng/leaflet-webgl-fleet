import {
  LABEL_FRAGMENT_SHADER, LABEL_VERTEX_SHADER, ROUTE_FRAGMENT_SHADER, ROUTE_VERTEX_SHADER,
  VEHICLE_FRAGMENT_SHADER, VEHICLE_VERTEX_SHADER,
} from './shaders.js'
import { LABEL_STRIDE, ROUTE_STRIDE, SPRITE_DYNAMIC_STRIDE, SPRITE_STATIC_STRIDE } from './InstanceBuffer.js'

// One GPU buffer per stream (matching InstanceBuffer streams).
// Per-instance attributes: [name, components, float offset within the stream].
const PASS_SPECS = {
  sprites: {
    vertex: VEHICLE_VERTEX_SHADER,
    fragment: VEHICLE_FRAGMENT_SHADER,
    streams: [
      { stride: SPRITE_DYNAMIC_STRIDE, attribs: [['a_position', 2, 0], ['a_heading', 1, 2]] },
      { stride: SPRITE_STATIC_STRIDE, attribs: [['a_size', 2, 0], ['a_tint', 4, 2], ['a_anchor', 2, 6]] },
    ],
  },
  labels: {
    vertex: LABEL_VERTEX_SHADER,
    fragment: LABEL_FRAGMENT_SHADER,
    streams: [
      {
        stride: LABEL_STRIDE,
        attribs: [['a_position', 2, 0], ['a_offset', 2, 2], ['a_size', 2, 4], ['a_uv', 4, 6], ['a_rotation', 1, 10]],
      },
    ],
  },
  routes: {
    vertex: ROUTE_VERTEX_SHADER,
    fragment: ROUTE_FRAGMENT_SHADER,
    textured: false,
    extraUniforms: ['u_worldScale', 'u_width', 'u_selected', 'u_onlyVehicle', 'u_time', 'u_dimOthers', 'u_aa', 'u_hideFuture', 'u_arrows', 'u_arrowSize', 'u_arrowMinPx', 'u_arrowShape', 'u_futureAlpha'],
    streams: [
      {
        stride: ROUTE_STRIDE,
        attribs: [['a_p0', 2, 0], ['a_p1', 2, 2], ['a_t', 2, 4], ['a_dist', 2, 6], ['a_vehicle', 1, 8]],
      },
    ],
  },
  // Same program, own buffer: the selected vehicle's route only (small, uploaded on selection).
  get routeSelection() { return this.routes },
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Gagal membuat shader WebGL.')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || 'Shader compile error'
    gl.deleteShader(shader)
    throw new Error(message)
  }
  return shader
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource)
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource)
  const program = gl.createProgram()
  if (!program) throw new Error('Gagal membuat program WebGL.')
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) || 'Program link error'
    gl.deleteProgram(program)
    throw new Error(message)
  }
  return program
}

export class WebGLContext {
  constructor(canvas, clearColor = [0, 0, 0, 0]) {
    this.canvas = canvas
    this.clearColor = clearColor
    this.gl = canvas.getContext('webgl2', {
      alpha: true, antialias: true, premultipliedAlpha: true,
      powerPreference: 'high-performance',
    })
    if (!this.gl) throw new Error('WebGL 2 tidak tersedia di browser ini.')
    this.init()
  }

  get isLost() { return this.gl.isContextLost() }

  get maxTextureSize() { return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) }

  // Creates all GPU resources. Called again after webglcontextrestored, because
  // every program/buffer/texture is invalid after a context loss.
  init() {
    const gl = this.gl
    this.quadBuffer = gl.createBuffer()
    if (!this.quadBuffer) throw new Error('Gagal membuat buffer WebGL.')
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)

    this.passes = {}
    for (const [name, spec] of Object.entries(PASS_SPECS)) this.passes[name] = this._createPass(spec)

    gl.enable(gl.BLEND)
    // Premultiplied-alpha blending (matches UNPACK_PREMULTIPLY_ALPHA_WEBGL and premultipliedAlpha: true).
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.clearColor(...this.clearColor)

    // Optional GPU timing. Often unavailable (privacy), so callers must treat
    // the result as best-effort.
    this._timer = { ext: gl.getExtension('EXT_disjoint_timer_query_webgl2'), active: null, pending: [], lastMs: null }
  }

  get gpuTimingSupported() { return !!this._timer?.ext }

  // Wraps the frame's draw calls in a TIME_ELAPSED query. Results arrive a few
  // frames later and are read by pollGpuTimer().
  beginGpuTimer() {
    const t = this._timer
    if (!t?.ext || t.active) return
    const query = this.gl.createQuery()
    if (!query) return
    this.gl.beginQuery(t.ext.TIME_ELAPSED_EXT, query)
    t.active = query
  }

  endGpuTimer() {
    const t = this._timer
    if (!t?.active) return
    this.gl.endQuery(t.ext.TIME_ELAPSED_EXT)
    t.pending.push(t.active)
    t.active = null
  }

  // Returns the latest finished GPU frame time in ms (null when unknown).
  pollGpuTimer() {
    const t = this._timer
    if (!t?.ext) return null
    const gl = this.gl
    const disjoint = gl.getParameter(t.ext.GPU_DISJOINT_EXT)
    while (t.pending.length) {
      const query = t.pending[0]
      if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) break
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT)
      t.pending.shift()
      gl.deleteQuery(query)
      if (!disjoint) t.lastMs = ns / 1e6
    }
    // Never let unread queries pile up (e.g. when results stop arriving).
    while (t.pending.length > 8) gl.deleteQuery(t.pending.shift())
    return t.lastMs
  }

  // A pass = program + VAO + one instance buffer per stream. The VAO keeps the
  // static quad binding and per-instance divisors; only instance offsets change
  // per batch.
  _createPass(spec) {
    const gl = this.gl
    const program = createProgram(gl, spec.vertex, spec.fragment)
    const vao = gl.createVertexArray()
    if (!vao) throw new Error('Gagal membuat buffer WebGL.')
    const uniform = (n) => gl.getUniformLocation(program, n)
    const streams = spec.streams.map((s) => {
      const buffer = gl.createBuffer()
      if (!buffer) throw new Error('Gagal membuat buffer WebGL.')
      return {
        buffer, capacity: 0, stride: s.stride, strideBytes: s.stride * 4,
        attribs: s.attribs.map(([n, size, offset]) => [gl.getAttribLocation(program, n), size, offset * 4]),
      }
    })
    const pass = {
      program, vao, streams,
      textured: spec.textured !== false,
      uniforms: {
        resolution: uniform('u_resolution'), offset: uniform('u_offset'), scale: uniform('u_scale'),
        dpr: uniform('u_dpr'), texture: uniform('u_texture'),
      },
      // Pass-specific float uniforms, set from view.uniforms[name].
      extraUniforms: (spec.extraUniforms ?? []).map((name) => [name, uniform(name)]),
    }

    gl.bindVertexArray(vao)
    const corner = gl.getAttribLocation(program, 'a_corner')
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer)
    gl.enableVertexAttribArray(corner)
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0)
    gl.vertexAttribDivisor(corner, 0)
    for (const stream of streams) {
      for (const [location] of stream.attribs) {
        gl.enableVertexAttribArray(location)
        gl.vertexAttribDivisor(location, 1)
      }
    }
    gl.bindVertexArray(null)
    return pass
  }

  resize(width, height, dpr = window.devicePixelRatio || 1) {
    const w = Math.max(1, Math.round(width * dpr))
    const h = Math.max(1, Math.round(height * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    const cssW = `${width}px`
    const cssH = `${height}px`
    if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW
    if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH
    this.gl.viewport(0, 0, w, h)
  }

  // Uploads the given instance ranges ([{ start, end }], end exclusive) of `data`
  // into one stream buffer of a pass. Growing the GPU buffer forces a full upload
  // of `count` instances. Returns the number of bytes uploaded.
  uploadInstances(passName, streamIndex, data, count, ranges) {
    const gl = this.gl
    const stream = this.passes[passName].streams[streamIndex]
    const { stride, strideBytes } = stream
    gl.bindBuffer(gl.ARRAY_BUFFER, stream.buffer)
    if (count > stream.capacity) {
      let next = Math.max(16, stream.capacity)
      while (next < count) next *= 2
      stream.capacity = next
      gl.bufferData(gl.ARRAY_BUFFER, next * strideBytes, gl.DYNAMIC_DRAW)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * stride)
      return count * strideBytes
    }
    let bytes = 0
    for (const { start, end: rangeEnd } of ranges) {
      const end = Math.min(rangeEnd, count)
      if (end <= start) continue
      gl.bufferSubData(gl.ARRAY_BUFFER, start * strideBytes, data, start * stride, (end - start) * stride)
      bytes += (end - start) * strideBytes
    }
    return bytes
  }

  clear() {
    this.gl.clear(this.gl.COLOR_BUFFER_BIT)
  }

  // batches: [{ texture, start, count }] referencing the pass's instance buffer
  // (texture is ignored for untextured passes such as routes).
  // view: { width, height, offsetX, offsetY, scale, dpr, uniforms?, texture? }. Returns draw calls made.
  drawPass(passName, batches, view) {
    if (!batches.length) return 0
    const gl = this.gl
    const pass = this.passes[passName]
    const u = pass.uniforms
    gl.useProgram(pass.program)
    gl.uniform2f(u.resolution, view.width, view.height)
    gl.uniform2f(u.offset, view.offsetX, view.offsetY)
    if (u.scale) gl.uniform1f(u.scale, view.scale)
    if (u.dpr) gl.uniform1f(u.dpr, view.dpr)
    for (const [name, location] of pass.extraUniforms) {
      if (location && view.uniforms?.[name] !== undefined) gl.uniform1f(location, view.uniforms[name])
    }
    if (pass.textured || view.texture) {
      gl.uniform1i(u.texture, 0)
      gl.activeTexture(gl.TEXTURE0)
    }
    // An untextured pass may still sample one texture for the whole draw (e.g.
    // route direction markers drawn from an image).
    if (!pass.textured && view.texture) gl.bindTexture(gl.TEXTURE_2D, view.texture)
    gl.bindVertexArray(pass.vao)

    let drawCalls = 0
    for (const batch of batches) {
      if (!batch.count || (pass.textured && !batch.texture)) continue
      // WebGL2 has no baseInstance, so point the instance attributes at the batch.
      for (const stream of pass.streams) {
        gl.bindBuffer(gl.ARRAY_BUFFER, stream.buffer)
        const base = batch.start * stream.strideBytes
        for (const [location, size, offset] of stream.attribs) {
          gl.vertexAttribPointer(location, size, gl.FLOAT, false, stream.strideBytes, base + offset)
        }
      }
      if (pass.textured) gl.bindTexture(gl.TEXTURE_2D, batch.texture)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count)
      drawCalls++
    }
    gl.bindVertexArray(null)
    return drawCalls
  }

  createTexture(image) {
    const gl = this.gl
    const texture = this._newTexture()
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    // Sprites are usually drawn smaller than the source PNG; mipmaps avoid shimmer.
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return texture
  }

  // Atlas pages are sampled 1:1, so no mipmaps.
  createAtlasTexture(source) {
    const gl = this.gl
    const texture = this._newTexture()
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return texture
  }

  updateTextureRegion(texture, x, y, source) {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, source)
  }

  _newTexture() {
    const gl = this.gl
    const texture = gl.createTexture()
    if (!texture) throw new Error('Gagal membuat texture.')
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  }

  deleteTexture(texture) { if (texture) this.gl.deleteTexture(texture) }

  destroy() {
    const gl = this.gl
    if (!gl) return
    for (const pass of Object.values(this.passes ?? {})) {
      gl.deleteVertexArray(pass.vao)
      for (const stream of pass.streams) gl.deleteBuffer(stream.buffer)
      gl.deleteProgram(pass.program)
    }
    if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer)
    this.passes = {}
    this.quadBuffer = null
    // Release the context eagerly instead of waiting for GC (browsers cap live contexts).
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
