// WebGL2 renderer: bakes the lookup tables once, draws frames, and keeps a running mean of
// linear radiance across still frames. Ported from ../uni/src/gpu.rs.
import { COUNT } from './math.js';
import { FS_BAKE_DOMAIN, FS_BAKE_FIELD, FS_BAKE_SPECTRUM, FS_PRESENT, VS_CELLS, VS_SCREEN, frameShader } from './shaders.js';

// |φ_n| table texel sizes (diamond angle × radius). Angles need ≳8 texels per period of
// cos(pθ) for the largest prime p in range; radii vary slowly.
const DETAIL_FIELD = [4096, 512];
const TABLE_FIELD = [1024, 128];
const DOMAIN_INDEX = 2048;
const SPECTRUM = [256, 2];

const UNITS = { numbers: 0, table: 1, spectrum: 2, domain: 3, history: 4 };

export class Renderer {
  /** GPU time (submission to completion, ms) of the last completed frame, or null. */
  gpuMs = null;

  /** `numbers`: math.js `numberBlocks` for n = 1…N; throws if the GPU cannot run the app. */
  constructor(canvas, numbers) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is not available');
    // Half-float render targets (tables, running mean).
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      throw new Error('This GPU cannot render to floating-point textures');
    }
    this.canvas = canvas;
    this.gl = gl;
    this.programs = new Map();
    this.framebuffer = gl.createFramebuffer();
    this.detailWidth = Math.min(DETAIL_FIELD[0], gl.getParameter(gl.MAX_TEXTURE_SIZE));
    /** n baked into detail layers 0 and 1. */
    this.detailLayers = [0, 0];
    this.domain = null;
    this.history = null;
    this.historySize = [0, 0];
    this.sync = null;

    gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);

    this.numbers = this.texture(gl.TEXTURE_2D, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 6, numbers.length / 24, 0, gl.RGBA, gl.FLOAT, numbers);
    this.tableField = this.texture(gl.TEXTURE_2D_ARRAY, gl.LINEAR, gl.REPEAT);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R16F, TABLE_FIELD[0], TABLE_FIELD[1], COUNT);
    this.detailField = this.texture(gl.TEXTURE_2D_ARRAY, gl.LINEAR, gl.REPEAT);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R16F, this.detailWidth, DETAIL_FIELD[1], 2);
    this.spectrum = this.texture(gl.TEXTURE_2D, gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, SPECTRUM[0], SPECTRUM[1]);

    // Table cells: one instanced vec4 (x, y, size, n) each.
    this.cells = gl.createVertexArray();
    this.cellBuffer = gl.createBuffer();
    gl.bindVertexArray(this.cells);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cellBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, COUNT * 16, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    this.screen = gl.createVertexArray();
    gl.bindVertexArray(this.screen);

    for (const [name, unit] of Object.entries(UNITS)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      if (name === 'numbers') gl.bindTexture(gl.TEXTURE_2D, this.numbers);
      if (name === 'spectrum') gl.bindTexture(gl.TEXTURE_2D, this.spectrum);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    const spectrum = this.use('bake-spectrum', VS_SCREEN, () => FS_BAKE_SPECTRUM);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.spectrum, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('This GPU cannot render to half-float textures');
    }
    gl.viewport(0, 0, ...SPECTRUM);
    gl.uniform2f(spectrum.u_size, ...SPECTRUM);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let z = 1; z <= COUNT; z++) this.bakeField(this.tableField, TABLE_FIELD, z - 1, z);
  }

  texture(target, filter, wrapS = this.gl.CLAMP_TO_EDGE) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + 7);
    gl.bindTexture(target, texture);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrapS);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Makes the program current (compiling it on first use); returns its uniform locations by name. */
  use(key, vertex, fragment) {
    const gl = this.gl;
    let program = this.programs.get(key);
    if (!program) {
      const handle = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment()]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(handle, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(handle);
      if (!gl.getProgramParameter(handle, gl.LINK_STATUS) && !gl.isContextLost()) {
        const logs = gl.getAttachedShaders(handle).map((s) => gl.getShaderInfoLog(s)).join('\n');
        throw new Error(`shader ${key}: ${gl.getProgramInfoLog(handle)}\n${logs}`);
      }
      program = { handle };
      gl.useProgram(handle);
      for (let i = 0, n = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const name = gl.getActiveUniform(handle, i).name.replace('[0]', '');
        program[name] = gl.getUniformLocation(handle, name);
        const unit = UNITS[name.slice(2)];
        if (unit !== undefined) gl.uniform1i(program[name], unit);
      }
      this.programs.set(key, program);
    }
    gl.useProgram(program.handle);
    return program;
  }

  /** Bakes |φ_n| into one layer of a field table. Leaves the framebuffer bound. */
  bakeField(texture, [width, height], layer, n) {
    const gl = this.gl;
    const program = this.use('bake-field', VS_SCREEN, () => FS_BAKE_FIELD);
    gl.bindVertexArray(this.screen);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, layer);
    gl.viewport(0, 0, width, height);
    gl.uniform2f(program.u_size, width, height);
    gl.uniform1i(program.u_n, n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Detail layers holding n = a and n = b, baking what is missing. */
  detail(a, b) {
    const layers = this.detailLayers;
    const place = (n, keep) => {
      let layer = layers.indexOf(n);
      if (layer < 0) {
        layer = layers[0] === keep ? 1 : 0;
        this.bakeField(this.detailField, [this.detailWidth, DETAIL_FIELD[1]], layer, n);
        layers[layer] = n;
      }
      return layer;
    };
    return [place(a, b), place(b, a)];
  }

  /** Installs the I* fundamental domain (math.js `domain`) and bakes its index table. */
  setDomain(domain) {
    const gl = this.gl;
    this.domain = domain;
    this.domainIndex = this.texture(gl.TEXTURE_2D, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, DOMAIN_INDEX, DOMAIN_INDEX);
    gl.activeTexture(gl.TEXTURE0 + UNITS.domain);
    gl.bindTexture(gl.TEXTURE_2D, this.domainIndex);
    const program = this.use('bake-domain', VS_SCREEN, () => FS_BAKE_DOMAIN);
    gl.bindVertexArray(this.screen);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.domainIndex, 0);
    gl.viewport(0, 0, DOMAIN_INDEX, DOMAIN_INDEX);
    gl.uniform2f(program.u_size, DOMAIN_INDEX, DOMAIN_INDEX);
    gl.uniform3fv(program.u_centers, domain.centers);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Whether the last frame is still rendering on the GPU. */
  get pending() {
    return this.sync !== null;
  }

  /**
   * Draws one frame at `width` × `height` (the canvas is resized to it).
   *
   * frame: {
   *   width, height, portrait, quotient, planck, analytic,
   *   cells: Float32Array of (x, y, size, n) in whole output pixels for table frames, else null,
   *   a, b, morph, offset: [x, y]              (single frames)
   *   cellHalfHeight                           (table frames)
   *   right, up, forward, target, rotation, halfHeight, exposure, opacity,
   *   steps, span: fraction of the S³ arc marched,
   *   sample: index in a still-view accumulation run, or -1 for a moving frame (shown as is),
   *   background: sRGB in [0,1],
   * }
   */
  render(frame) {
    const gl = this.gl;
    const { width, height, cells, background: bg } = frame;
    const accumulate = frame.sample >= 0;
    const sample = Math.max(frame.sample, 0);
    const table = cells !== null;
    const volume = !frame.portrait;
    const morph = volume && !table && frame.morph > 0;
    let layers = [0, 0];
    if (volume && !table && !frame.analytic) layers = this.detail(frame.a, morph ? frame.b : frame.a);

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    if (accumulate) {
      if (this.historySize[0] !== width || this.historySize[1] !== height) {
        gl.deleteTexture(this.history);
        this.history = this.texture(gl.TEXTURE_2D, gl.NEAREST);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
        gl.activeTexture(gl.TEXTURE0 + UNITS.history);
        gl.bindTexture(gl.TEXTURE_2D, this.history);
        this.historySize = [width, height];
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.history, 0);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.viewport(0, 0, width, height);
    if (sample === 0) {
      // Unshaded pixels: no radiance, or the page color when drawn straight to the canvas.
      gl.disable(gl.BLEND);
      if (table) {
        gl.clearColor(accumulate ? 0 : bg[0], accumulate ? 0 : bg[1], accumulate ? 0 : bg[2], accumulate ? 0 : 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    } else {
      // Running mean: this sample weighs 1/(sample + 1).
      gl.enable(gl.BLEND);
      gl.blendColor(0, 0, 0, 1 / (sample + 1));
    }

    const flags = [];
    if (table) flags.push('TABLE');
    if (accumulate) flags.push('ACCUM');
    if (volume) {
      if (frame.quotient) flags.push('QUOTIENT');
      if (morph) flags.push('MORPH');
      if (frame.opacity > 0) flags.push('OPACITY');
      if (frame.analytic) flags.push('ANALYTIC');
    }
    const key = `${frame.portrait ? 'portrait' : 'volume'} ${flags.join(' ')}`;
    const p = this.use(key, table ? VS_CELLS : VS_SCREEN, () => frameShader(frame.portrait, flags));
    gl.uniform4f(p.u_frame, width, height, frame.offset[0], frame.offset[1]);
    gl.uniform1f(p.u_sample, sample);
    gl.uniform3f(p.u_bg, ...bg);
    if (volume) {
      const dTheta = (frame.span * Math.PI) / frame.steps;
      gl.uniform4f(p.u_right, ...frame.right, frame.halfHeight);
      gl.uniform4f(p.u_up, ...frame.up, width / height);
      gl.uniform4f(p.u_forward, ...frame.forward, frame.exposure);
      gl.uniform3f(p.u_target, ...frame.target);
      gl.uniform4f(p.u_rotation, ...frame.rotation);
      gl.uniform4f(p.u_march, frame.steps, dTheta, Math.cos(2 * dTheta), Math.sin(2 * dTheta));
      gl.uniform4f(p.u_field, layers[0], layers[1], frame.a, frame.b);
      gl.uniform4f(p.u_mix, frame.morph, frame.opacity, frame.planck ? 0.75 : 0.25, frame.cellHalfHeight);
      if (frame.quotient) {
        gl.uniform3fv(p.u_centers, this.domain.centers);
        gl.uniform3fv(p.u_e1, this.domain.e1);
        gl.uniform3fv(p.u_e2, this.domain.e2);
      }
      gl.activeTexture(gl.TEXTURE0 + UNITS.table);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, table ? this.tableField : this.detailField);
    } else {
      gl.uniform4f(p.u_view, frame.target[0], frame.target[1], frame.halfHeight, width / height);
      gl.uniform3f(p.u_shade, frame.exposure, frame.planck ? 1 : 0, frame.a);
    }
    if (table) {
      gl.bindVertexArray(this.cells);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cellBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cells);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cells.length / 4);
      gl.bindVertexArray(this.screen);
    } else {
      gl.bindVertexArray(this.screen);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (accumulate) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.BLEND);
      const present = this.use('present', VS_SCREEN, () => FS_PRESENT);
      gl.uniform3f(present.u_bg, ...bg);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    this.watch();
  }

  /** Times the submitted frame: a fence, checked about once a millisecond until it signals. */
  watch() {
    const gl = this.gl;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) return;
    this.sync = sync;
    const submitted = performance.now();
    // Timers set from a message task are not nested, so they are not clamped to 4 ms.
    const channel = new MessageChannel();
    const check = () => {
      if (this.sync !== sync) return;
      if (gl.isContextLost() || gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED) {
        this.gpuMs = performance.now() - submitted;
        this.sync = null;
        gl.deleteSync(sync);
        channel.port1.close();
      } else {
        channel.port2.postMessage(0);
      }
    };
    channel.port1.onmessage = () => setTimeout(check, 0);
    channel.port2.postMessage(0);
  }
}
