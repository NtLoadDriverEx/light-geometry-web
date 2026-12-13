// Light Geometry: periodic table of Hopf volumes on S³. Web port of ../uni/src/main.rs.
import {
  COUNT, MAX_N, NAMES, Pacer, ROWS, SYMBOLS, basis, domain, factorization, label, numberBlocks, numbers, position,
  sphereRotation, wavelengthSrgb,
} from './math.js';
import { Renderer } from './renderer.js';

const GROUND = [0x16 / 255, 0x16 / 255, 0x1d / 255];
// Ray samples per pixel at the desktop app's spacing (uniform in S³ arc length); rays cover
// SPAN of the arc (see shaders.js), so they take SPAN × as many steps. A still view
// accumulates SAMPLES frames.
const SPAN = 56 / 64;
const STEPS = 64;
const TABLE_STEPS_MOVING = 32;
const TABLE_STEPS_STILL = 40;
const SAMPLES = 8;
const TABLE_HALF_HEIGHT = 2.1;
const TOUR_DWELL = 4.5;
const SIDEBAR = 320;
const TRANSPORT = 50;
/** Press-to-release travel (px) beyond which a press is a drag, not a click. */
const CLICK_SLOP = 4;
/** Rendered pixels per CSS pixel at most: the volumes carry no detail beyond it. */
const MAX_SCALE = 2;
/** Smallest table cell pitch (CSS px); narrower viewports scroll the table sideways instead, */
const MIN_PITCH = 44;
/** with cells as large as the height allows, up to this pitch. */
const SCROLL_PITCH = 64;
const GUTTER_LEFT = 20;
const GUTTER_TOP = 18;
const DEFAULT_HALF_HEIGHT = 2.2;
const DEFAULT_EXPOSURE = 0.35;
const PACES = [['Display', 'display'], ['60', 'sixty'], ['Full res', 'sharp']];

const NUMBERS = numbers();
const narrow = matchMedia('(max-width: 760px)');
const touch = matchMedia('(pointer: coarse)');

const S = {
  page: 'table',
  opened: 0,
  z: 1,
  next: 2,
  morph: 0,
  view: {
    render: 'volume',
    base: 'cover',
    labels: 'camera',
    camera: [0, 45],
    sphere: [0, 0],
    halfHeight: DEFAULT_HALF_HEIGHT,
    target: [0, 0, 0],
    exposure: DEFAULT_EXPOSURE,
    planck: false,
    opacity: 0,
  },
  goal: { camera: [0, 45], sphere: [0, 0], halfHeight: DEFAULT_HALF_HEIGHT, target: [0, 0, 0] },
  playing: true,
  spin: true,
  flow: false,
  tour: false,
  sweep: false,
  speed: 1,
  flowClock: 0,
  tourClock: 0,
  hovered: null,
  preset: null,
  reference: 0,
  showReference: true,
  showUi: true,
  /** Narrow screens: whether the controls sheet is open. */
  sheet: false,
  /** What a plain drag turns: 'camera', 'sphere' (also ⌥-drag) or 'pan' (also ⇧-drag). */
  dragMode: 'camera',
  /** Evaluate the formulas per sample instead of the baked tables (reference). */
  analytic: false,
  pace: 'sixty',
  sliderDrag: null,
  dragTravel: 0,
};

// ---------------------------------------------------------------------------------------------
// State

const numberOf = (n) => NUMBERS[n - 1];
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const mod = (x, m) => ((x % m) + m) % m;

function select(z) {
  S.z = z;
  S.next = (z % MAX_N) + 1;
  S.morph = 0;
}

/** (camera, sphere) angles for panel `i` under the current label reading. */
function presetPose(i) {
  return S.view.labels === 'camera' ? [label(i), [0, 0]] : [[0, 0], label(i)];
}

function goToPreset(i) {
  [S.goal.camera, S.goal.sphere] = presetPose(i);
  S.preset = i;
  S.reference = i;
}

const ACTIONS = {
  open(z) {
    select(z);
    S.page = 'detail';
    S.hovered = null;
    S.opened++;
    S.sheet = false;
    S.goal.halfHeight = DEFAULT_HALF_HEIGHT;
    S.goal.target = [0, 0, 0];
  },
  back() {
    S.page = 'table';
    S.tour = false;
    S.sweep = false;
    S.opened++;
  },
  step(d) {
    select(mod(S.z - 1 + d, MAX_N) + 1);
  },
  render(render) {
    S.view.render = render;
  },
  base(base) {
    S.view.base = base;
  },
  labels(labels) {
    S.view.labels = labels;
    goToPreset(S.reference);
  },
  planck(on) {
    S.view.planck = on;
  },
  pace(pace) {
    S.pace = pace;
  },
  dragMode(mode) {
    S.dragMode = mode;
  },
  toggle(anim) {
    S[anim] = !S[anim];
    if (S[anim]) S.playing = true;
    if (anim === 'tour' && S.tour) S.tourClock = TOUR_DWELL;
  },
  play() {
    S.playing = !S.playing;
  },
  reference() {
    S.showReference = !S.showReference;
  },
  hideUi() {
    S.showUi = !S.showUi;
  },
  sheet() {
    S.sheet = !S.sheet;
  },
  analytic() {
    S.analytic = !S.analytic;
  },
  reset() {
    S.goal.halfHeight = DEFAULT_HALF_HEIGHT;
    S.goal.target = [0, 0, 0];
    S.view.exposure = DEFAULT_EXPOSURE;
    S.view.opacity = 0;
    goToPreset(1);
    S.preset = null;
  },
  preset(i) {
    S.tour = false;
    goToPreset(i);
  },
};

function act(name, arg) {
  ACTIONS[name](arg);
  rebuild();
  requestFrame();
}

const SLIDERS = {
  exposure: { lo: 0.05, hi: 4, get: () => S.view.exposure, set: (x) => (S.view.exposure = x), text: (x) => x.toFixed(2) },
  opacity: { get: () => S.view.opacity, set: (x) => (S.view.opacity = x), text: (x) => x.toFixed(2) },
  speed: { lo: 0.1, hi: 4, get: () => S.speed, set: (x) => (S.speed = x), text: (x) => `${x.toFixed(1)}×` },
};

/** Slider position in [0,1] (logarithmic where the slider has a range). */
function sliderPosition({ lo, hi, get }) {
  return lo ? Math.log(get() / lo) / Math.log(hi / lo) : get();
}

/** Advances animations and easing by `dt` seconds; true while anything moves. */
function tick(dt) {
  let moving = S.sliderDrag !== null || (pointers.size > 0 && S.dragTravel >= CLICK_SLOP);
  const detail = S.page === 'detail';
  const { view, goal } = S;
  if (S.playing) {
    const s = S.speed;
    // Portraits do not depend on the camera or the S³ rotation: nothing to animate.
    const volume = view.render === 'volume';
    if (S.spin && volume) {
      const d = 18 * s * dt;
      view.camera[1] += d;
      goal.camera[1] += d;
      moving = true;
    }
    if (S.flow && volume) {
      // Left isoclinic motion of S³: carries Hopf fibers to fibers.
      const c0 = S.flowClock;
      S.flowClock += s * dt;
      const dj = 30 * (Math.sin(S.flowClock * 0.37) - Math.sin(c0 * 0.37));
      const di = 14 * s * dt;
      for (const pose of [view.sphere, goal.sphere]) {
        pose[0] += dj;
        pose[1] += di;
      }
      S.preset = null;
      moving = true;
    }
    if (S.tour && detail) {
      S.tourClock += s * dt;
      if (S.tourClock >= TOUR_DWELL) {
        S.tourClock = 0;
        goToPreset((S.reference + 1) % 16);
        rebuild();
      }
      moving = true;
    }
    if (S.sweep && detail) {
      S.morph += 0.22 * s * dt;
      if (S.morph >= 1) {
        select(S.next);
        rebuild();
      }
      moving = true;
    }
  }
  // Exponential approach to the goal; yaw and S³ angles take the short way round.
  const k = 1 - Math.exp(-7 * dt);
  const settle = (current, goalValue, wrapped, eps) => {
    const d = wrapped ? mod(goalValue - current + 180, 360) - 180 : goalValue - current;
    if (Math.abs(d) < eps) return current + d;
    moving = true;
    return current + d * k;
  };
  view.camera[0] = settle(view.camera[0], goal.camera[0], false, 0.01);
  view.camera[1] = settle(view.camera[1], goal.camera[1], true, 0.01);
  view.sphere[0] = settle(view.sphere[0], goal.sphere[0], true, 0.01);
  view.sphere[1] = settle(view.sphere[1], goal.sphere[1], true, 0.01);
  for (let i = 0; i < 3; i++) view.target[i] = settle(view.target[i], goal.target[i], false, 1e-4);
  view.halfHeight = Math.exp(settle(Math.log(view.halfHeight), Math.log(goal.halfHeight), false, 1e-4));
  return moving;
}

// ---------------------------------------------------------------------------------------------
// Frames

const canvas = document.createElement('canvas');
const pacer = new Pacer();
let renderer = null;
/** Canvas size in CSS pixels. */
let canvasSize = [0, 0];
/** Table geometry in CSS pixels. */
let grid = { pitch: MIN_PITCH, cell: MIN_PITCH - 2 };
const cells = new Float32Array(COUNT * 4);
/** Everything the last frame's pixels depended on. */
let drawn = [];
let frameSize = [0, 0];
/** The accumulation run for the current still view is complete. */
let frameFinal = false;
/** Index of the last frame in the current accumulation run. */
let sample = 0;
let lastMoving = false;
let lastFrame = 0;
let fps = 0;
let raf = 0;
let lastTick = 0;
let wasAnimating = false;

function startRenderer() {
  try {
    renderer = new Renderer(canvas, numberBlocks(NUMBERS));
  } catch (error) {
    console.error(error);
    document.getElementById('app').replaceChildren(h('div', { class: 'fatal' }, h('div', { class: 'title' }, 'Light Geometry'), String(error.message || error)));
    return false;
  }
  drawn = [];
  return true;
}

function requestFrame() {
  if (!raf) raf = requestAnimationFrame(frame);
}

function frame(now) {
  raf = 0;
  const elapsed = now - lastTick;
  lastTick = now;
  const animating = tick(Math.min(elapsed / 1e3, 0.05));
  if (animating && wasAnimating) pacer.refresh(elapsed);
  wasAnimating = animating;
  const unfinished = redraw(animating);
  updateStatus();
  if (animating || unfinished) requestFrame();
}

/** Half of the visible height in view units: `halfHeight` spans the shorter side of the detail view. */
const halfHeight = () => S.view.halfHeight * (S.page === 'detail' ? Math.max(1, canvasSize[1] / canvasSize[0]) : 1);

/** Pixels per CSS pixel of full-resolution frames. */
const pixelScale = () => Math.min(devicePixelRatio || 1, MAX_SCALE);

/** View center offset from the canvas center (CSS px): the middle of the area panels leave visible. */
function viewOffset() {
  if (S.page !== 'detail') return [0, 0];
  if (narrow.matches) return [0, 0];
  return [S.showUi ? SIDEBAR * 0.5 : 0, -TRANSPORT * 0.5];
}

/** Draws a frame if the view changed or its accumulation is unfinished; true while more frames are due. */
function redraw(animating) {
  const [cw, ch] = canvasSize;
  if (!renderer || cw < 1 || ch < 1) return false;
  const { view } = S;
  const detail = S.page === 'detail';
  const volume = view.render === 'volume';
  const scale = pixelScale();
  const offset = viewOffset();
  const morph = detail && volume && S.sweep ? S.morph : 0;
  const current = [
    detail, cw, ch, scale, volume, view.planck, view.exposure, S.z, S.analytic, offset[0], offset[1],
    view.halfHeight, view.target[0], view.target[1], view.target[2],
    // Portraits show the η-square itself.
    ...(volume ? [view.camera[0], view.camera[1], view.sphere[0], view.sphere[1], view.base, view.opacity, morph, morph > 0 ? S.next : 0] : []),
  ];
  const changed = current.length !== drawn.length || current.some((x, i) => x !== drawn[i]);
  if (!changed && frameFinal) return false;
  // One frame in flight at most: submitting faster than the GPU renders only queues frames
  // until a refresh stalls on the backlog. Skip this refresh instead.
  if (renderer.pending) return true;
  const moving = animating && changed;
  const now = performance.now();
  let quality = 1;
  if (moving) {
    // Hold the pace's frame interval on faster displays (60 fps on 120 Hz): skip this refresh.
    const target = pacer.targetMs(S.pace);
    if (lastMoving && target !== null && now - lastFrame < target - pacer.refreshMs * 0.5) return true;
    if (lastMoving && now > lastFrame) fps += (1e3 / (now - lastFrame) - fps) * 0.1;
    // The previous frame's GPU time counts only if it was a moving frame too.
    quality = pacer.next(S.pace, lastMoving ? renderer.gpuMs : null);
  }
  lastFrame = now;
  const width = Math.max(1, Math.floor(cw * scale * quality));
  const height = Math.max(1, Math.floor(ch * scale * quality));
  // Continue the running mean only over identical, still frames.
  sample = !changed && !lastMoving && width === frameSize[0] && height === frameSize[1] ? sample + 1 : 0;
  const quotient = volume && view.base === 'quotient';
  if (quotient && !renderer.domain) renderer.setDomain(domain());
  let steps = STEPS;
  if (!detail) {
    steps = moving ? TABLE_STEPS_MOVING : TABLE_STEPS_STILL;
    const k = scale * quality;
    for (let z = 1; z <= COUNT; z++) {
      const [col, row] = position(z);
      cells.set([Math.round((GUTTER_LEFT + col * grid.pitch) * k), Math.round((GUTTER_TOP + row * grid.pitch) * k), Math.round(grid.cell * k), z], (z - 1) * 4);
    }
  }
  const [right, up, forward] = basis(view.camera);
  renderer.render({
    width,
    height,
    portrait: !volume,
    quotient,
    planck: view.planck,
    analytic: S.analytic,
    cells: detail ? null : cells,
    a: S.z,
    b: S.next,
    morph,
    offset: [offset[0] * scale * quality, offset[1] * scale * quality],
    cellHalfHeight: TABLE_HALF_HEIGHT,
    right,
    up,
    forward,
    target: view.target,
    rotation: sphereRotation(view.sphere),
    halfHeight: halfHeight(),
    exposure: view.exposure,
    opacity: view.opacity,
    steps: Math.ceil(steps * SPAN),
    span: SPAN,
    sample: moving ? -1 : sample,
    background: GROUND,
  });
  drawn = current;
  frameSize = [width, height];
  frameFinal = !moving && sample + 1 >= SAMPLES;
  lastMoving = moving;
  return !frameFinal;
}

/** Frame status: size, then fps while moving or the accumulation progress while refining. */
function frameStatus() {
  const size = `${frameSize[0]}×${frameSize[1]}`;
  const mode = S.analytic ? 'ANALYTIC' : 'LUT';
  return lastMoving ? `${size} · ${fps.toFixed(0)} FPS · ${mode}` : `${size} · ${sample + 1}/${SAMPLES} · ${mode}`;
}

// ---------------------------------------------------------------------------------------------
// Pointer, wheel and keyboard

/** Pressed pointers that turn the view, by id → last [x, y]. */
const pointers = new Map();
/** Moves the slider being dragged to a pointer event's position. Drags continue outside it. */
let slide = null;

function press(e) {
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (S.page === 'detail') canvas.classList.add('dragging');
}

function release(e) {
  if (S.sliderDrag !== null) {
    S.sliderDrag = slide = null;
    requestFrame();
  }
  if (pointers.delete(e.pointerId)) requestFrame();
  if (!pointers.size) canvas.classList.remove('dragging');
}

/** Moves the view target by a screen-space drag of (dx, dy) CSS px. */
function pan(dx, dy) {
  const { view, goal } = S;
  if (view.render === 'portrait') {
    const scale = ((halfHeight() / 2.2) * 1.1 * 2) / canvasSize[1];
    view.target[0] -= dx * scale;
    view.target[1] += dy * scale;
  } else {
    const unit = (2 * halfHeight()) / canvasSize[1];
    const [right, up] = basis(view.camera);
    for (let k = 0; k < 3; k++) view.target[k] -= (right[k] * dx - up[k] * dy) * unit;
  }
  goal.target = [...view.target];
}

function zoom(factor) {
  S.goal.halfHeight = clamp(S.goal.halfHeight * factor, 0.01, 40);
}

function pointerMoved(e) {
  // A release can go unseen (outside the window): the button state of the move itself decides.
  const up = e.pointerType === 'mouse' && !(e.buttons & 1);
  if (slide) return up ? release(e) : slide(e);
  const last = pointers.get(e.pointerId);
  if (!last) return;
  if (up) return release(e);
  const p = [e.clientX, e.clientY];
  pointers.set(e.pointerId, p);
  const [dx, dy] = [p[0] - last[0], p[1] - last[1]];
  const { view, goal } = S;
  const detail = S.page === 'detail';
  if (pointers.size > 1) {
    // Two fingers: pinch zooms, their midpoint pans.
    const other = [...pointers].find(([id]) => id !== e.pointerId)[1];
    const before = Math.hypot(last[0] - other[0], last[1] - other[1]);
    const after = Math.hypot(p[0] - other[0], p[1] - other[1]);
    S.dragTravel = CLICK_SLOP;
    if (before > 0 && after > 0) {
      zoom(before / after);
      view.halfHeight = goal.halfHeight;
    }
    pan(dx / 2, dy / 2);
  } else {
    S.dragTravel += Math.abs(dx) + Math.abs(dy);
    if (S.dragTravel < CLICK_SLOP) return;
    if (detail && (e.shiftKey || S.dragMode === 'pan')) {
      pan(dx, dy);
    } else if (e.altKey || (detail && S.dragMode === 'sphere')) {
      view.sphere[0] += dy * 0.4;
      view.sphere[1] += dx * 0.4;
      goal.sphere = [...view.sphere];
      clearPreset();
    } else {
      view.camera[0] = clamp(view.camera[0] + dy * 0.4, -89.9, 89.9);
      view.camera[1] -= dx * 0.4;
      goal.camera = [...view.camera];
      clearPreset();
    }
  }
  requestFrame();
}

function clearPreset() {
  if (S.preset === null) return;
  S.preset = null;
  for (const el of document.querySelectorAll('.preset.on')) el.classList.remove('on');
}

addEventListener('pointerdown', () => (S.dragTravel = 0), true);
addEventListener('pointermove', pointerMoved);
addEventListener('pointerup', release);
addEventListener('pointercancel', release);
canvas.addEventListener('pointerdown', (e) => {
  if (S.page === 'detail' && (e.pointerType !== 'mouse' || e.button === 0)) press(e);
});
canvas.addEventListener('wheel', (e) => {
  if (S.page !== 'detail') return;
  e.preventDefault();
  // Pinch on a trackpad arrives as ctrl+wheel with small deltas.
  zoom(Math.exp(e.deltaY * (e.ctrlKey ? 0.012 : 0.004) * (e.deltaMode === 1 ? 20 : 1)));
  requestFrame();
}, { passive: false });
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  renderer = null;
});
canvas.addEventListener('webglcontextrestored', () => {
  if (startRenderer()) requestFrame();
});

addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const detail = S.page === 'detail';
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const action = {
    Escape: detail && ['back'],
    ArrowLeft: detail && ['step', -1],
    ArrowRight: detail && ['step', 1],
    ' ': ['play'],
    p: ['render', S.view.render === 'volume' ? 'portrait' : 'volume'],
    l: ['analytic'],
    r: ['reset'],
    h: detail && ['hideUi'],
    c: detail && ['reference'],
    s: ['toggle', 'spin'],
    f: ['toggle', 'flow'],
    t: detail && ['toggle', 'tour'],
    n: detail && ['toggle', 'sweep'],
  }[key];
  if (!action) return;
  e.preventDefault();
  act(...action);
});

// ---------------------------------------------------------------------------------------------
// Interface

/** Element with attributes (`class`, `style`, `on…` listeners, others verbatim) and children. */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== false && c != null).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

/** Nodes of the current page that change without a rebuild. */
let refs = {};
let builtOpened = -1;
const observer = new ResizeObserver(() => {
  layout();
  requestFrame();
});

const caps = (text) => h('div', { class: 'caps' }, text);
const rule = () => h('div', { class: 'rule' });
const vrule = () => h('div', { class: 'vrule' });
const group = (name, control) => h('div', { class: 'group' }, caps(name), control);
const row = (key, value) => h('div', { class: 'row' }, h('div', { class: 'key' }, key), h('div', { class: 'value' }, value));
const toggle = (name, on, ...action) => h('button', { class: on ? 'opt on' : 'opt', onclick: () => act(...action) }, name);
const choice = (action, options, current) => h('div', { class: 'choice' }, options.map(([name, value]) => toggle(name, value === current, action, value)));
const link = (cls, text, ...action) => h('button', { class: `link ${cls}`, onclick: () => act(...action) }, text);

function slider(kind, cls) {
  const spec = SLIDERS[kind];
  const fill = h('div', { class: 'fill' });
  const thumb = h('div', { class: 'thumb' });
  const value = h('div', { class: 'slider-value' });
  const sync = () => {
    fill.style.width = thumb.style.left = `${sliderPosition(spec) * 100}%`;
    value.textContent = spec.text(spec.get());
  };
  const move = (e) => {
    const box = bar.getBoundingClientRect();
    const t = clamp((e.clientX - box.left) / box.width, 0, 1);
    spec.set(spec.lo ? spec.lo * (spec.hi / spec.lo) ** t : t);
    sync();
    requestFrame();
  };
  const bar = h('div', {
    class: 'slider',
    onpointerdown: (e) => {
      S.sliderDrag = kind;
      slide = move;
      move(e);
    },
  }, h('div', { class: 'track' }), fill, thumb);
  sync();
  return h('div', { class: `slider-row ${cls || ''}` }, bar, value);
}

/** Panel `i` of the author's contact sheet (1280×1384, 4×4 tiles of 320×346, 288² images inset 16). */
function panel(i, size, attrs) {
  const k = size / 288;
  const style = `width:${size}px;height:${size}px;background-size:${1280 * k}px ${1384 * k}px;`
    + `background-position:${-(320 * (i % 4) + 16) * k}px ${-(346 * Math.floor(i / 4) + 16) * k}px`;
  return h('div', { ...attrs, class: `panel ${attrs?.class || ''}`, style });
}

let spectrumUrl = '';
/** 700 → 380 nm, left to right. */
function spectrumBar() {
  if (!spectrumUrl) {
    const strip = h('canvas', { width: 320, height: 1 });
    const context = strip.getContext('2d');
    const image = context.createImageData(320, 1);
    for (let x = 0; x < 320; x++) image.data.set([...wavelengthSrgb(700 - (320 * x) / 319), 255], x * 4);
    context.putImageData(image, 0, 0);
    spectrumUrl = strip.toDataURL();
  }
  return h('img', { class: 'spectrum', src: spectrumUrl, alt: '' });
}

const renderChoice = () => group('RENDER', choice('render', [['Volume', 'volume'], ['Portrait', 'portrait']], S.view.render));
const baseChoice = () => group('GEOMETRY', choice('base', [['Cover', 'cover'], ['S³/I*', 'quotient']], S.view.base));
const colorChoice = () => group('COLOR', choice('planck', [['Hue', false], ['Planck', true]], S.view.planck));
const paceChoice = () => group('FRAME RATE', choice('pace', PACES, S.pace));
const degrees = (x) => mod(x, 360).toFixed(0);
const signed = (x) => `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(0)}`;

// Table page.

function readout(z) {
  const number = numberOf(z);
  const stats = [['FACTORS', factorization(number.factors)], ['FIBERS', number.states], ['μ₀', number.mu], ['‖F‖∞', number.norm.toFixed(3)]];
  return [
    h('div', { class: 'readout-z' }, z),
    h('div', { class: 'readout-symbol' }, SYMBOLS[z - 1]),
    h('div', { class: 'readout-name' }, NAMES[z - 1]),
    h('div', { class: 'stats' }, stats.map(([k, v]) => h('div', { class: 'stat' }, caps(k), h('div', null, v)))),
  ];
}

function hover(z) {
  S.hovered = z;
  refs.readout?.replaceChildren(...readout(z ?? S.z));
}

function legend() {
  return [
    caps('THERMAL CALIBRATION'),
    h('div', { class: 'formula' }, 'T = T_CMB + q (T₃₈₀ − T_CMB)     λ = hc / (τ_γ k T)'),
    h('div', { class: 'scale' }, spectrumBar(), h('div', { class: 'ticks' }, h('span', null, '700 nm'), h('span', null, '540 nm'), h('span', null, '380 nm'))),
    h('div', { class: 'notes' },
      h('div', null, 'Ground: λ outside 380–700 nm (q < 0.543)'),
      h('div', null, S.view.render === 'portrait' ? 'Gray: Hamiltonian levels L = log(1 + H), ΔL = 1/6' : 'Orthographic, common camera, scale and exposure')),
  ];
}

/** Places a table overlay at (column, row) in cell pitches. */
function at(col, row, width) {
  return `left:calc(${GUTTER_LEFT}px + ${col} * var(--pitch));top:calc(${GUTTER_TOP}px + ${row} * var(--pitch));`
    + (width ? `width:calc(${width} * var(--pitch))` : '');
}

function tablePage() {
  refs.readout = h('div', { class: 'readout', style: at(7.6, 0.1, 4.5) }, readout(S.hovered ?? S.z));
  refs.inner = h('div', {
    class: 'table-inner',
    onpointerdown: (e) => e.pointerType === 'mouse' && e.button === 0 && press(e),
  },
    canvas,
    // Group and period indices.
    Array.from({ length: 18 }, (_, g) => h('div', { class: 'index', style: `left:calc(${GUTTER_LEFT}px + ${g} * var(--pitch));top:0` }, g + 1)),
    Array.from({ length: 7 }, (_, p) => h('div', { class: 'index', style: `left:0;top:calc(${GUTTER_TOP + 2}px + ${p} * var(--pitch))` }, p + 1)),
    h('div', { class: 'series', style: at(2, 5) }, '57–71'),
    h('div', { class: 'series', style: at(2, 6) }, '89–103'),
    h('div', { class: 'legend', style: at(2.3, 0.1, 5) }, legend()),
    refs.readout,
    NUMBERS.slice(0, COUNT).map((number) => {
      const z = number.n;
      return h('button', {
        class: 'cell',
        style: at(...position(z)),
        'aria-label': NAMES[z - 1],
        onclick: () => S.dragTravel < CLICK_SLOP && act('open', z),
        onpointerenter: (e) => e.pointerType === 'mouse' && hover(z),
        onpointerleave: () => S.hovered === z && hover(null),
      },
        h('div', { class: 'cell-id' }, h('div', { class: 'cell-z' }, z), h('div', { class: 'cell-symbol' }, SYMBOLS[z - 1])),
        h('div', { class: 'cell-factors' }, factorization(number.factors)));
    }));
  refs.area = h('div', { class: 'table-area', 'data-scroll': 'table' }, refs.inner);
  refs.pose = h('div');
  refs.visitors = h('div');
  refs.status = h('div');
  return h('div', { class: 'page table-page' },
    h('header', null,
      h('div', { class: 'head' },
        h('div', { class: 'titles' },
          h('h1', null, 'Light Geometry'),
          h('div', { class: 'subtitle' }, 'Periodic table of Hopf volumes on S³  —  number fields n = 1–118, n = Z')),
        h('div', { class: 'controls', 'data-scroll': 'controls' },
          renderChoice(), vrule(), baseChoice(), vrule(), colorChoice(), vrule(), paceChoice(), vrule(),
          group('MOTION', h('div', { class: 'choice' },
            toggle(S.playing ? 'Pause' : 'Play', false, 'play'),
            toggle('Spin', S.spin, 'toggle', 'spin'),
            toggle('S³ flow', S.flow, 'toggle', 'flow'))),
          vrule(),
          group('EXPOSURE', slider('exposure', 'short')))),
      rule()),
    refs.area,
    h('footer', null,
      rule(),
      h('div', { class: 'foot' },
        h('div', null,
          h('div', null, 'Fields F_n(u, v) on the η-square, lifted along Hopf fibers λe^{kt} and stereographically projected from S³.'),
          h('div', null, `Model visualization of doi:10.5281/zenodo.24616012, not atomic spectra.  ${touch.matches
            ? 'Tap a cell to open · swipe the table sideways.'
            : 'Drag to orbit · ⌥-drag rotates S³ · click a cell to open · l toggles baked tables / analytic.'}`)),
        h('div', { class: 'foot-status' }, refs.pose, refs.status, refs.visitors))));
}

// Detail page.

function neighbor(d) {
  const n = mod(S.z - 1 + d, MAX_N) + 1;
  const text = n <= COUNT ? `${n} ${SYMBOLS[n - 1]}` : String(n);
  return link('', d < 0 ? `‹  ${text}` : `${text}  ›`, 'step', d);
}

/** Identity, arithmetic and view controls of n; `compact` leaves out what the narrow top bar shows. */
function sidebar(compact) {
  const z = S.z;
  const number = numberOf(z);
  const element = z <= COUNT;
  if (!compact) refs.morph = h('div', { class: 'morph' });
  return h('div', { class: compact ? 'sidebar sheet' : 'sidebar', 'data-scroll': 'sidebar' },
    !compact && [
      h('div', { class: 'between' }, link('', '←  Periodic table', 'back'), h('div', { class: 'quiet' }, 'esc')),
      h('div', { class: 'z' }, z),
      h('div', { class: 'symbol' }, element ? SYMBOLS[z - 1] : 'n'),
      h('div', { class: 'name' }, element ? NAMES[z - 1] : 'Number state'),
      refs.morph,
      rule(),
    ],
    row('Factorization', factorization(number.factors)),
    row('Ω(n) · ω(n)', `${number.bigOmega} · ${number.factors.length}`),
    row('Fiber states m_n', number.states),
    row('Phase μ₀', number.mu),
    row('‖F_n‖∞', number.norm.toFixed(4)),
    h('div', { class: 'stack' },
      renderChoice(), baseChoice(), colorChoice(), paceChoice(),
      group('DRAG', choice('dragMode', [['Camera', 'camera'], ['S³', 'sphere'], ['Pan', 'pan']], S.dragMode)),
      group('EXPOSURE', slider('exposure')),
      group('OPACITY', slider('opacity'))),
    z === 1 && h('div', { class: 'stack' },
      group('PANEL ANGLES', choice('labels', [['Camera', 'camera'], ['S³ rotation', 'sphere']], S.view.labels)),
      h('div', { class: 'between' }, caps("AUTHOR'S VIEWS"), toggle('Compare', S.showReference, 'reference')),
      h('div', { class: 'presets' }, Array.from({ length: 16 }, (_, i) => panel(i, 64, {
        class: S.preset === i ? 'preset on' : 'preset',
        role: 'button',
        onclick: () => act('preset', i),
      })))),
    h('div', { class: 'spacer' }),
    !compact && [rule(), h('div', { class: 'between nav' }, neighbor(-1), neighbor(1))]);
}

/** Narrow screens: who is on screen, and the way back. */
function topBar() {
  const z = S.z;
  const element = z <= COUNT;
  refs.morph = h('div', { class: 'morph' });
  return h('div', { class: 'top-bar' },
    h('div', { class: 'between' }, link('', '←  Periodic table', 'back'), h('div', { class: 'between nav' }, neighbor(-1), neighbor(1))),
    h('div', { class: 'identity' },
      h('div', { class: 'symbol' }, element ? SYMBOLS[z - 1] : 'n'),
      h('div', null, h('div', { class: 'z' }, z), h('div', { class: 'name' }, element ? NAMES[z - 1] : 'Number state'), refs.morph)));
}

function transport() {
  refs.camera = h('div');
  refs.sphere = h('div');
  refs.zoom = h('div');
  refs.status = h('div');
  return h('div', { class: 'transport', 'data-scroll': 'transport', style: `left:${S.showUi && !narrow.matches ? SIDEBAR : 0}px` },
    h('button', { class: 'play', onclick: () => act('play') }, S.playing ? 'PAUSE' : 'PLAY'),
    vrule(),
    narrow.matches && [toggle('Controls', S.sheet, 'sheet'), vrule()],
    toggle('Spin', S.spin, 'toggle', 'spin'),
    toggle('S³ flow', S.flow, 'toggle', 'flow'),
    S.z === 1 && toggle('Tour views', S.tour, 'toggle', 'tour'),
    toggle('Sweep n', S.sweep, 'toggle', 'sweep'),
    vrule(),
    h('div', { class: 'speed' }, caps('SPEED'), slider('speed')),
    h('div', { class: 'spacer' }),
    h('div', { class: 'readings' }, refs.camera, refs.sphere, refs.zoom, refs.status));
}

function referenceCard() {
  const i = S.reference;
  const [a, b] = label(i);
  const size = narrow.matches ? 108 : 198;
  return h('div', { class: 'reference', style: `width:${size + 2}px` },
    panel(i, size),
    h('div', { class: 'between caption' },
      h('div', null, `Author  ${String(i + 1).padStart(2, '0')}`),
      h('div', { class: 'tertiary' }, `${a}°, ${b}°`)));
}

function detailPage() {
  const small = narrow.matches;
  const ui = S.showUi || small;
  return h('div', { class: small ? 'page detail-page narrow' : 'page detail-page' },
    canvas,
    h('div', { class: 'overlay' },
      ui && (small ? [topBar(), S.sheet && sidebar(true)] : sidebar(false)),
      ui && S.z === 1 && S.showReference && referenceCard(),
      transport()));
}

/** Rebuilds the page from the state, keeping scroll positions. */
function rebuild() {
  const app = document.getElementById('app');
  const scroll = new Map([...app.querySelectorAll('[data-scroll]')].map((el) => [el.dataset.scroll, [el.scrollLeft, el.scrollTop]]));
  refs = {};
  // The slider being dragged goes away with the old page.
  S.sliderDrag = slide = null;
  const page = S.page === 'table' ? tablePage() : detailPage();
  // Pages fade in when opened; in the detail page the picture itself does not.
  if (builtOpened !== S.opened) (page.querySelector('.overlay') || page).classList.add('enter');
  else for (const el of page.querySelectorAll('[data-scroll]')) el.dataset.restore = '';
  builtOpened = S.opened;
  canvas.className = S.page;
  app.replaceChildren(page);
  for (const el of page.querySelectorAll('[data-restore]')) {
    [el.scrollLeft, el.scrollTop] = scroll.get(el.dataset.scroll) || [0, 0];
  }
  observer.disconnect();
  observer.observe(refs.area || canvas);
  layout();
  updateStatus();
}

/** Fits the table to its area and records the canvas size. */
function layout() {
  if (refs.area) {
    const [w, h] = [refs.area.clientWidth, refs.area.clientHeight];
    const tall = (h - GUTTER_TOP) / ROWS;
    const fit = Math.min((w - GUTTER_LEFT) / 18, tall);
    const pitch = fit >= MIN_PITCH ? fit : clamp(tall, MIN_PITCH, SCROLL_PITCH);
    grid = { pitch, cell: pitch - Math.max(pitch * 0.045, 2) };
    canvasSize = [Math.max(w, Math.ceil(GUTTER_LEFT + 18 * pitch)), Math.max(h, Math.ceil(GUTTER_TOP + ROWS * pitch))];
    const style = refs.inner.style;
    style.setProperty('--pitch', `${pitch}px`);
    style.setProperty('--cell', `${grid.cell}px`);
    style.width = `${canvasSize[0]}px`;
    style.height = `${canvasSize[1]}px`;
    refs.inner.classList.toggle('compact', pitch < 60);
  } else {
    canvasSize = [canvas.clientWidth, canvas.clientHeight];
  }
}

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function updateStatus() {
  const { camera, sphere, halfHeight } = S.view;
  setText(refs.status, frameStatus());
  setText(refs.pose, `camera ${signed(camera[0])}° ${degrees(camera[1])}°   S³ ${degrees(sphere[0])}° ${degrees(sphere[1])}°`);
  setText(refs.visitors, visitors);
  setText(refs.camera, `CAM ${signed(camera[0])}° ${degrees(camera[1])}°`);
  setText(refs.sphere, `S³ ${degrees(sphere[0])}° ${degrees(sphere[1])}°`);
  setText(refs.zoom, `${(2.2 / halfHeight).toFixed(2)}×`);
  setText(refs.morph, S.sweep && S.morph > 0 ? `→ ${S.next}  ${(S.morph * 100).toFixed(0)}%` : '');
}

narrow.addEventListener('change', () => {
  rebuild();
  requestFrame();
});
addEventListener('resize', requestFrame);
document.addEventListener('visibilitychange', requestFrame);

/** "N visitors" once the public counter answers. */
let visitors = '';

/**
 * Counts this browser once on the published site (a flag in localStorage; nothing else is
 * stored or sent) and shows the total. Counter: https://abacus.jasoncameron.dev
 */
async function countVisitor() {
  if (!location.hostname.endsWith('.github.io')) return;
  try {
    const seen = localStorage.getItem('counted');
    const response = await fetch(`https://abacus.jasoncameron.dev/${seen ? 'get' : 'hit'}/light-geometry/visitors`);
    const { value } = await response.json();
    if (!Number.isFinite(value)) return;
    localStorage.setItem('counted', '1');
    visitors = `${value.toLocaleString('en-US')} ${value === 1 ? 'visitor' : 'visitors'}`;
    updateStatus();
  } catch {
    // No count without the counter or storage.
  }
}

countVisitor();
// The interface paints first; baking the tables comes after.
rebuild();
requestAnimationFrame(() => setTimeout(() => startRenderer() && requestFrame(), 0));
