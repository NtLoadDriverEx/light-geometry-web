// Number fields, periodic-table layout, I* symmetry and camera math.
// Ported from ../uni/src/{field,elements,symmetry,scene,pacing}.rs.
import { NORMS } from './norms.js';

export const COUNT = 118;
export const MAX_N = 250;

export const SYMBOLS = [
  'H', 'He', 'Li', 'Be', 'B', 'C', 'N', 'O', 'F', 'Ne', 'Na', 'Mg', 'Al', 'Si', 'P', 'S', 'Cl', 'Ar',
  'K', 'Ca', 'Sc', 'Ti', 'V', 'Cr', 'Mn', 'Fe', 'Co', 'Ni', 'Cu', 'Zn', 'Ga', 'Ge', 'As', 'Se', 'Br', 'Kr',
  'Rb', 'Sr', 'Y', 'Zr', 'Nb', 'Mo', 'Tc', 'Ru', 'Rh', 'Pd', 'Ag', 'Cd', 'In', 'Sn', 'Sb', 'Te', 'I', 'Xe',
  'Cs', 'Ba', 'La', 'Ce', 'Pr', 'Nd', 'Pm', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu',
  'Hf', 'Ta', 'W', 'Re', 'Os', 'Ir', 'Pt', 'Au', 'Hg', 'Tl', 'Pb', 'Bi', 'Po', 'At', 'Rn',
  'Fr', 'Ra', 'Ac', 'Th', 'Pa', 'U', 'Np', 'Pu', 'Am', 'Cm', 'Bk', 'Cf', 'Es', 'Fm', 'Md', 'No', 'Lr',
  'Rf', 'Db', 'Sg', 'Bh', 'Hs', 'Mt', 'Ds', 'Rg', 'Cn', 'Nh', 'Fl', 'Mc', 'Lv', 'Ts', 'Og',
];

export const NAMES = [
  'Hydrogen', 'Helium', 'Lithium', 'Beryllium', 'Boron', 'Carbon', 'Nitrogen', 'Oxygen', 'Fluorine', 'Neon',
  'Sodium', 'Magnesium', 'Aluminium', 'Silicon', 'Phosphorus', 'Sulfur', 'Chlorine', 'Argon', 'Potassium', 'Calcium',
  'Scandium', 'Titanium', 'Vanadium', 'Chromium', 'Manganese', 'Iron', 'Cobalt', 'Nickel', 'Copper', 'Zinc',
  'Gallium', 'Germanium', 'Arsenic', 'Selenium', 'Bromine', 'Krypton', 'Rubidium', 'Strontium', 'Yttrium', 'Zirconium',
  'Niobium', 'Molybdenum', 'Technetium', 'Ruthenium', 'Rhodium', 'Palladium', 'Silver', 'Cadmium', 'Indium', 'Tin',
  'Antimony', 'Tellurium', 'Iodine', 'Xenon', 'Caesium', 'Barium', 'Lanthanum', 'Cerium', 'Praseodymium', 'Neodymium',
  'Promethium', 'Samarium', 'Europium', 'Gadolinium', 'Terbium', 'Dysprosium', 'Holmium', 'Erbium', 'Thulium', 'Ytterbium',
  'Lutetium', 'Hafnium', 'Tantalum', 'Tungsten', 'Rhenium', 'Osmium', 'Iridium', 'Platinum', 'Gold', 'Mercury',
  'Thallium', 'Lead', 'Bismuth', 'Polonium', 'Astatine', 'Radon', 'Francium', 'Radium', 'Actinium', 'Thorium',
  'Protactinium', 'Uranium', 'Neptunium', 'Plutonium', 'Americium', 'Curium', 'Berkelium', 'Californium', 'Einsteinium', 'Fermium',
  'Mendelevium', 'Nobelium', 'Lawrencium', 'Rutherfordium', 'Dubnium', 'Seaborgium', 'Bohrium', 'Hassium', 'Meitnerium', 'Darmstadtium',
  'Roentgenium', 'Copernicium', 'Nihonium', 'Flerovium', 'Moscovium', 'Livermorium', 'Tennessine', 'Oganesson',
];

/** Vertical gap, in cell pitches, between period 7 and the f-block rows. */
export const F_GAP = 0.45;
/** Table height in cell pitches: 7 periods, the gap, 2 f-block rows. */
export const ROWS = 9 + F_GAP;

/** [column, row] in cell pitches; La–Lu and Ac–Lr sit in the detached f-block rows. */
export function position(z) {
  if (z === 1) return [0, 0];
  if (z === 2) return [17, 0];
  if (z <= 4) return [z - 3, 1];
  if (z <= 10) return [z + 7, 1];
  if (z <= 12) return [z - 11, 2];
  if (z <= 18) return [z - 1, 2];
  if (z <= 36) return [z - 19, 3];
  if (z <= 54) return [z - 37, 4];
  if (z <= 56) return [z - 55, 5];
  if (z <= 71) return [z - 55, 7 + F_GAP];
  if (z <= 86) return [z - 69, 5];
  if (z <= 88) return [z - 87, 6];
  if (z <= 103) return [z - 87, 8 + F_GAP];
  return [z - 101, 6];
}

const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** "2²·3" style prime factorization. */
export function factorization(factors) {
  if (!factors.length) return '1';
  return factors.map(([p, a]) => p + (a === 1 ? '' : [...String(a)].map((c) => SUP[+c]).join(''))).join('·');
}

/** Arithmetic of n that shapes F_n (everything but the sampled norm). */
export function arithmetic(n) {
  const factors = [];
  let rest = n;
  for (let p = 2; rest > 1; p++) {
    let a = 0;
    while (rest % p === 0) {
      a++;
      rest /= p;
    }
    if (a) factors.push([p, a]);
  }
  return {
    n,
    factors,
    bigOmega: factors.reduce((s, f) => s + f[1], 0),
    states: ((n + 1) & n) === 0 ? 2 : 1,
    mu: n + 31 - Math.clz32(n),
  };
}

/** F_n(η), η = u + iv. */
export function fieldValue(number, u, v) {
  const r2 = u * u + v * v;
  const r = Math.sqrt(r2);
  const theta = Math.atan2(v, u);
  const gaussian = Math.exp(-r2);
  const count = number.factors.length + 1;
  let total = 0;
  for (let i = 0; i < number.states; i++) {
    const mu = number.mu + i;
    const offset = i - (number.states - 1) * 0.5;
    const rho2 = u * u + (v - offset) ** 2;
    total += number.n % 2 === 0
      ? Math.exp(-rho2) + Math.exp(-((Math.sqrt(rho2) - 1) ** 2))
      : u * Math.exp(-rho2) + Math.sin(theta + mu) * Math.exp(-((r - 1) ** 2));
    total += Math.cos(Math.log(number.n) + mu) * gaussian;
    number.factors.forEach(([p, a], k) => {
      const center = (k + 1) / count;
      total += (a / (number.bigOmega + 1)) * Math.cos(p * theta - mu) * Math.exp(-((r - center) ** 2));
      total += (gaussian / count) * Math.cos((a + 1) * Math.PI * r + p);
    });
  }
  return total;
}

/** Numbers 1…MAX_N; ‖F_n‖∞ comes precomputed (tools/norms.mjs). */
export function numbers() {
  return NORMS.map((norm, i) => ({ ...arithmetic(i + 1), norm }));
}

/** Rows read by the shaders (6 texels per n): [n, m_n, Ω, ω+1], [‖F_n‖∞, μ₀, 0, 0], 4 × [p_k, a_k, 0, 0]. */
export function numberBlocks(list) {
  const out = new Float32Array(list.length * 24);
  list.forEach((number, i) => {
    const o = i * 24;
    out.set([number.n, number.states, number.bigOmega, number.factors.length + 1, number.norm, number.mu], o);
    number.factors.slice(0, 4).forEach(([p, a], k) => out.set([p, a], o + 8 + 4 * k));
  });
  return out;
}

// Quaternions are [w, x, y, z].
export function qmul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}

const conj = (q) => [q[0], -q[1], -q[2], -q[3]];
const rotate = (q, v) => qmul(qmul(q, [0, v[0], v[1], v[2]]), conj(q)).slice(1);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (v) => {
  const l = Math.sqrt(dot(v, v));
  return v.map((x) => x / l);
};
const PHI = 1.618033988749895;

/** All 120 elements of the binary icosahedral group, by closure of two generators. */
function binaryIcosahedral() {
  const generators = [[0.5, 0.5, 0.5, 0.5], [PHI / 2, 0.5 / PHI, 0.5, 0]];
  const group = [[1, 0, 0, 0]];
  const frontier = [group[0]];
  while (frontier.length) {
    const g = frontier.pop();
    for (const s of generators) {
      const e = qmul(g, s);
      if (!group.some((o) => o.every((x, i) => Math.abs(x - e[i]) < 1e-9))) {
        group.push(e);
        frontier.push(e);
      }
    }
  }
  return group;
}

/**
 * Dirichlet domain of the 60 rotations of S² induced by I*, as per-rotation projections:
 * for the rotation g taking a base point b into the domain (argmaxᵢ ⟨b, centersᵢ⟩),
 * η = (⟨b, e1ᵢ⟩, ⟨b, e2ᵢ⟩) / (1 + ⟨b, centersᵢ⟩), with e1ᵢ = scale·g⁻¹e1 (likewise e2ᵢ) —
 * the rotation is folded into the projection axes.
 */
export function domain() {
  const rotations = binaryIcosahedral().filter((q) => q.find((x) => Math.abs(x) > 1e-9) > 0);
  const vertex = normalize([0, 1, PHI]);
  const face = normalize([PHI, 0, 1 + 2 * PHI]);
  const center = normalize([0, 1, 2].map((i) => vertex[i] + face[i] + (i === 2 ? 1 : 0)));
  const e1 = normalize(cross(center, [1, 0, 0]));
  const e2 = cross(center, e1);
  const back = (v) => rotations.map((g) => rotate(conj(g), v));
  const centers = back(center);
  const e1s = back(e1);
  const e2s = back(e2);
  // Fill the unit disc: largest projected radius over a dense sample of S².
  const SAMPLES = 40000;
  let radius = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const z = 1 - (2 * (i + 0.5)) / SAMPLES;
    const a = i * Math.PI * (3 - Math.sqrt(5));
    const s = Math.sqrt(1 - z * z);
    const b = [s * Math.cos(a), s * Math.sin(a), z];
    let best = 0;
    let most = -2;
    for (let k = 0; k < 60; k++) {
      const d = dot(b, centers[k]);
      if (d > most) {
        most = d;
        best = k;
      }
    }
    radius = Math.max(radius, Math.hypot(dot(b, e1s[best]), dot(b, e2s[best])) / (1 + most));
  }
  const flat = (rows, k) => new Float32Array(rows.flatMap((v) => v.map((x) => x * k)));
  return { centers: flat(centers, 1), e1: flat(e1s, 1 / radius), e2: flat(e2s, 1 / radius) };
}

/** Angles printed under the author's 16 hydrogen panels (first, second), in degrees. */
export function label(i) {
  return i < 8 ? [0, i * 45] : [i < 12 ? 45 : -45, (i % 4) * 90];
}

const RAD = Math.PI / 180;

/** Camera basis [right, up, forward] for (pitch, yaw) in degrees. */
export function basis(camera) {
  const pitch = Math.min(89.9, Math.max(-89.9, camera[0])) * RAD;
  const [sp, cp] = [Math.sin(pitch), Math.cos(pitch)];
  const [sy, cy] = [Math.sin(camera[1] * RAD), Math.cos(camera[1] * RAD)];
  const forward = [-cp * sy, -sp, -cp * cy];
  const right = [cy, 0, -sy];
  return [right, cross(right, forward), forward];
}

/** S³ rotation λ ↦ exp(i·second/2)·exp(j·first/2)·λ for angles in degrees. */
export function sphereRotation(sphere) {
  const j = (sphere[0] * RAD) / 2;
  const i = (sphere[1] * RAD) / 2;
  return qmul([Math.cos(i), Math.sin(i), 0, 0], [Math.cos(j), 0, Math.sin(j), 0]);
}

/** sRGB bytes of wavelength λ (nm) at equal spectral power, brightest channel 1. */
export function wavelengthSrgb(lambda) {
  const lobe = (x, mu, lo, hi) => Math.exp(-0.5 * ((x - mu) / (x < mu ? lo : hi)) ** 2);
  const x = 1.056 * lobe(lambda, 599.8, 37.9, 31.0) + 0.362 * lobe(lambda, 442.0, 16.0, 26.7) - 0.065 * lobe(lambda, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8);
  const rgb = [
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.204 * y + 1.057 * z,
  ].map((c) => Math.max(c, 0));
  const peak = Math.max(1e-6, ...rgb);
  return rgb.map((c) => {
    c /= peak;
    return Math.round((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
  });
}

/** Share of the frame interval the GPU may use; the rest absorbs frame-to-frame variation. */
const BUDGET = 0.8;
/** GPU times within this band of the interval leave the resolution alone. */
const BAND = [0.62, 0.92];
const MIN_QUALITY = 0.35;
/** Consecutive frames under the band before the resolution goes back up: GPUs clock down when
 * a frame leaves them idle, so a single light reading does not mean there is headroom. */
const CALM = 60;

/** Picks the linear resolution scale of moving frames from measured GPU frame times. */
export class Pacer {
  quality = 1;
  /** Smoothed GPU time of frames at `quality` (ms); 0 before the first. */
  gpuMs = 0;
  /** Estimated display refresh period (ms). */
  refreshMs = 1e3 / 60;
  /** Frames left whose GPU time is ignored (the first at a new size pay for new targets). */
  settling = 0;
  /** Consecutive frames under the band. */
  calm = 0;

  /** Consecutive intervals far below the estimate. */
  fast = 0;

  /**
   * Feeds the interval between two consecutive display callbacks. Browser timestamps jitter
   * (Safari rounds them to 1 ms; a late callback is followed by an early one), so the period
   * is the mean of the intervals within ±40 % of the estimate, which leaves out skipped
   * callbacks. A run of much shorter intervals means a faster display than assumed.
   */
  refresh(dtMs) {
    if (dtMs < 1e3 / 240) return;
    const ratio = dtMs / this.refreshMs;
    if (ratio < 0.6) {
      if (++this.fast >= 4) this.refreshMs = dtMs;
      return;
    }
    this.fast = 0;
    if (ratio < 1.4) this.refreshMs += (dtMs - this.refreshMs) * 0.05;
  }

  /** Frame interval `pace` aims for (a whole number of refreshes), if it has one. */
  targetMs(pace) {
    if (pace === 'display') return this.refreshMs;
    if (pace === 'sixty') return this.refreshMs * Math.max(1, Math.round(1e3 / 60 / this.refreshMs));
    return null;
  }

  /** Resolution scale for the next moving frame, given the GPU time of the previous one (or null). */
  next(pace, gpuMs) {
    const target = this.targetMs(pace);
    if (target === null) {
      this.quality = 1;
      this.gpuMs = 0;
      return 1;
    }
    if (this.settling > 0) this.settling--;
    else if (gpuMs !== null) this.gpuMs = this.gpuMs === 0 ? gpuMs : this.gpuMs + (gpuMs - this.gpuMs) * 0.25;
    if (this.gpuMs === 0) return this.quality;
    const load = this.gpuMs / target;
    this.calm = load < BAND[0] && this.quality < 1 ? this.calm + 1 : 0;
    if (load > BAND[1] || this.calm >= CALM) {
      this.calm = 0;
      // GPU time scales with the pixel count, the square of the linear scale.
      const quality = Math.min(1, Math.max(MIN_QUALITY, this.quality * Math.sqrt(BUDGET / load)));
      this.gpuMs *= (quality / this.quality) ** 2;
      this.settling = quality === this.quality ? 0 : 3;
      this.quality = quality;
    }
    return this.quality;
  }
}
