// GLSL ES 3.00 port of ../uni/src/shaders/{common,render,bake}.wgsl.
//
// What is drawn: an emission volume on S³, constant along Hopf fibers, seen through
// stereographic projection. Each pixel integrates the emission along a circle of S³.
//
// Differences from the desktop shaders — all chosen to cost less without changing the image:
//  * Rays stop where the S³ weight cos⁴θ has nothing left: the outer 12.5 % of the arc holds
//    0.02 % of the weight, so the same sample positions need 56 steps instead of 64 (measured
//    against the full arc: mean 8-bit difference < 0.01).
//  * The field tables are indexed by the diamond angle x/(|x|+|y|) instead of atan2 (one
//    divide per sample instead of an arctangent); the detail table is twice as wide to keep
//    at least the desktop's angular resolution everywhere.
//  * The fundamental-domain rotation is folded into the projection axes: three dot products
//    replace a quaternion rotation plus three dot products.
//  * Moving frames are tonemapped straight into the canvas; still frames accumulate with
//    fixed-function blending (no history fetch, no second render target).
//  * Every option (table/single, cover/quotient, morph, opacity, analytic) is its own
//    program, so the per-sample loop has no dead branches.

const HEAD = `precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp usampler2D;
const float PI = 3.14159265;
const float SQRT2 = 1.41421356;
`;

// numbers: 6 texels per n (math.js numberBlocks), row n − 1.
const PHI = `uniform sampler2D u_numbers;

// φ_n(η) = F_n(η)/‖F_n‖∞.
float phi(vec2 e, int n) {
  int row = n - 1;
  vec4 head = texelFetch(u_numbers, ivec2(0, row), 0);
  vec4 info = texelFetch(u_numbers, ivec2(1, row), 0);
  float nf = head.x;
  int states = int(head.y);
  float count = head.w;
  float r2 = dot(e, e);
  float r = sqrt(r2);
  float theta = atan(e.y, e.x);
  float gaussian = exp(-r2);
  bool odd = (int(nf) & 1) == 1;
  float total = 0.0;
  for (int i = 0; i < states; i++) {
    float mu = info.y + float(i);
    float offset = float(i) - 0.5 * float(states - 1);
    float rho2 = e.x * e.x + (e.y - offset) * (e.y - offset);
    if (odd) {
      total += e.x * exp(-rho2) + sin(theta + mu) * exp(-(r - 1.0) * (r - 1.0));
    } else {
      float rho = sqrt(rho2);
      total += exp(-rho2) + exp(-(rho - 1.0) * (rho - 1.0));
    }
    total += cos(log(nf) + mu) * gaussian;
    for (int k = 0; k < 4; k++) {
      vec4 f = texelFetch(u_numbers, ivec2(2 + k, row), 0);
      if (f.y == 0.0) break;
      float center = float(k + 1) / count;
      total += f.y / (head.z + 1.0) * cos(f.x * theta - mu) * exp(-(r - center) * (r - center));
      total += gaussian / count * cos((f.y + 1.0) * PI * r + f.x);
    }
  }
  return total / info.x;
}
`;

// q ↦ T = T_CMB + q(T₃₈₀ − T_CMB) ↦ λ = hc/(τ_γ k T) ↦ B_λ(T) (paper p. 19). Color of λ:
// CIE 1931 (Wyman–Sloan–Shirley fit) → linear sRGB, negative lobes clipped.
const SPECTRAL = `float lobe(float x, float mu, float lo, float hi) {
  float t = (x - mu) / (x < mu ? lo : hi);
  return exp(-0.5 * t * t);
}

vec3 spectral(float q, bool planck) {
  float t380 = 14017.050689;
  float t = 2.726655515 + q * (t380 - 2.726655515);
  float lambda = 380.0 * t380 / t;
  float x = 1.056 * lobe(lambda, 599.8, 37.9, 31.0) + 0.362 * lobe(lambda, 442.0, 16.0, 26.7)
          - 0.065 * lobe(lambda, 501.1, 20.4, 26.2);
  float y = 0.821 * lobe(lambda, 568.8, 46.9, 40.5) + 0.286 * lobe(lambda, 530.9, 16.3, 31.1);
  float z = 1.217 * lobe(lambda, 437.0, 11.8, 36.0) + 0.681 * lobe(lambda, 459.0, 26.0, 13.8);
  vec3 rgb = vec3(
    3.2406 * x - 1.5372 * y - 0.4986 * z,
    -0.9689 * x + 1.8758 * y + 0.0415 * z,
    0.0557 * x - 0.2040 * y + 1.0570 * z);
  float ratio = planck ? t / t380 : 1.0;
  return max(rgb, vec3(0.0)) * ratio * ratio * ratio * ratio * ratio;
}
`;

// Octahedral parametrization of S² ↔ [0,1]².
const OCT = `vec2 signNonzero(vec2 v) {
  return vec2(v.x >= 0.0 ? 1.0 : -1.0, v.y >= 0.0 ? 1.0 : -1.0);
}

vec2 octEncode(vec3 n) {
  vec2 p = n.xy / (abs(n.x) + abs(n.y) + abs(n.z));
  if (n.z < 0.0) p = (1.0 - abs(p.yx)) * signNonzero(p);
  return p * 0.5 + 0.5;
}

vec3 octDecode(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  vec3 n = vec3(p, 1.0 - abs(p.x) - abs(p.y));
  if (n.z < 0.0) n = vec3((1.0 - abs(n.yx)) * signNonzero(n.xy), n.z);
  return normalize(n);
}
`;

// Frame output: linear radiance + contour coverage into the running mean (ACCUM), or the
// tonemapped display, screened over the page color.
const OUTPUT = `uniform vec3 u_bg;
out vec4 o_color;

vec3 aces(vec3 x) {
  return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec3 encode(vec3 c) {
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308)));
}

vec4 display(vec4 mean) {
  vec3 d = mix(encode(aces(mean.rgb)), vec3(0.62), mean.a * 0.45);
  return vec4(d + u_bg - d * u_bg, 1.0);
}

void emit(vec4 radiance) {
#ifdef ACCUM
  o_color = radiance;
#else
  o_color = display(radiance);
#endif
}
`;

// Pixel position (y down, like the desktop app), per-sample footprint and ray-phase offsets.
const PIXEL = `uniform vec4 u_frame; // width, height, view center offset (px)
uniform float u_sample;

// Interleaved gradient noise (Jimenez 2014): low-discrepancy per-pixel ray offsets.
float rayOffset(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec2 pixel() {
  return vec2(gl_FragCoord.x, u_frame.y - gl_FragCoord.y);
}

// Later samples move the pixel footprint (R2 sequence).
vec2 footprint() {
  return u_sample > 0.0 ? fract(vec2(0.7548777, 0.5698403) * u_sample) - 0.5 : vec2(0.0);
}
`;

export const VS_SCREEN = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

// One quad (4-vertex strip) per table cell instance (x, y, size, n) in pixels, y down.
export const VS_CELLS = `#version 300 es
layout(location = 0) in vec4 a_cell;
uniform vec4 u_frame;
flat out vec4 v_cell;
void main() {
  vec2 p = (a_cell.xy + vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * a_cell.z) / u_frame.xy;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  v_cell = a_cell;
}
`;

// Emission volume of the Hopf lift.
//
// The ray's preimage is a circle on S³. With d its distance from the origin and k = √(1+d²),
// t = t_c + k·tan θ makes θ ∈ (−π/2, π/2) uniform in S³ arc length, and the R³ emission
// element e_S³(p)·(2/(1+r²))³ dt becomes e_S³(p)·8cos⁴θ/k⁵ dθ. With φ = 2θ and c the closest
// point, the circle is λ(φ) = A + B cos φ + C sin φ, A = (1/k² − 1, c/k²), B = (1/k², c/k²),
// C = (0, forward/k), and 8cos⁴θ = 2(1 + cos φ)². The S³ rotation is applied to A, B, C once
// per ray; (cos φ, sin φ) advances by a fixed rotation per step.
//
// The base point λkλ̄ of λ = (w,x,y,z) is (2m, 2|D|²−1) with N = x+iy, D = z+iw, m = N·D̄, and
// its stereographic coordinate is η = m/|D|².
const VOLUME = `uniform vec4 u_right;   // xyz, half height
uniform vec4 u_up;      // xyz, aspect
uniform vec4 u_forward; // xyz, exposure
uniform vec3 u_target;
uniform vec4 u_rotation; // S³ rotation quaternion (w,x,y,z)
uniform vec4 u_march;   // steps, dθ, cos 2dθ, sin 2dθ
uniform vec4 u_field;   // layer a, layer b, n_a, n_b (single frames)
uniform vec4 u_mix;     // morph, opacity, spectrum row, cell half height
uniform sampler2DArray u_table;
uniform sampler2D u_spectrum;
#ifdef QUOTIENT
uniform usampler2D u_domain;
uniform vec3 u_centers[60];
uniform vec3 u_e1[60];
uniform vec3 u_e2[60];
#endif
#ifdef TABLE
flat in vec4 v_cell;
#endif

vec4 qmul(vec4 a, vec4 b) {
  return vec4(a.x * b.x - dot(a.yzw, b.yzw), a.x * b.yzw + b.x * a.yzw + cross(a.yzw, b.yzw));
}

// η at λ; false where there is no field (cover: outside the square).
bool etaOf(vec4 l, out vec2 e) {
  vec2 m = vec2(l.y * l.w + l.z * l.x, l.z * l.w - l.y * l.x);
  float dd = l.w * l.w + l.x * l.x;
#ifdef QUOTIENT
  vec3 b = vec3(2.0 * m, 2.0 * dd - 1.0);
#ifdef ANALYTIC
  int index = 0;
  float best = -2.0;
  for (int i = 0; i < 60; i++) {
    float d = dot(b, u_centers[i]);
    if (d > best) { best = d; index = i; }
  }
#else
  ivec2 size = textureSize(u_domain, 0);
  int index = int(texelFetch(u_domain, min(ivec2(octEncode(b) * vec2(size)), size - 1), 0).r);
#endif
  e = vec2(dot(b, u_e1[index]), dot(b, u_e2[index])) / (1.0 + dot(b, u_centers[index]));
  return true;
#else
  if (!(max(abs(m.x), abs(m.y)) <= dd) || dd <= 0.0) return false;
  e = m / dd;
  return true;
#endif
}

// q = |φ_n| at η: table texel (diamond angle, r/√2), or the formula.
float qAt(vec2 e, float layer, float n) {
#ifdef ANALYTIC
  return min(abs(phi(e, int(n))), 1.0);
#else
  float t = e.x / max(abs(e.x) + abs(e.y), 1e-30);
  return textureLod(u_table, vec3((e.y >= 0.0 ? 1.0 - t : 3.0 + t) * 0.25, length(e) * (1.0 / SQRT2), layer), 0.0).r;
#endif
}

vec3 colorOf(float q) {
#ifdef ANALYTIC
  return spectral(q, u_mix.z > 0.5);
#else
  return textureLod(u_spectrum, vec2((q * 255.0 + 0.5) / 256.0, u_mix.z), 0.0).rgb;
#endif
}

// Orthographic ray through ndc ∈ [-1,1]² (y down); returns exposed radiance.
vec3 volume(vec2 ndc, float aspect, float halfHeight, vec4 field, float jitter) {
  vec3 forward = u_forward.xyz;
  vec3 origin = u_target + u_right.xyz * (ndc.x * halfHeight * aspect) - u_up.xyz * (ndc.y * halfHeight);
  vec3 closest = origin - forward * dot(origin, forward);
  float k2 = 1.0 + dot(closest, closest);
  float k = sqrt(k2);
  float scale = 2.0 / (k2 * k2 * k) * u_march.y * u_forward.w;
  vec4 circleB = qmul(u_rotation, vec4(1.0, closest) / k2);
  vec4 circleA = circleB - u_rotation;
  vec4 circleC = qmul(u_rotation, vec4(0.0, forward / k));
  float phi0 = (2.0 * jitter - u_march.x) * u_march.y;
  vec2 cs = vec2(cos(phi0), sin(phi0));
  vec3 radiance = vec3(0.0);
#ifdef OPACITY
  float transmittance = 1.0;
#endif
  int steps = int(u_march.x);
  for (int i = 0; i < steps; i++) {
    vec2 e;
    if (etaOf(circleA + circleB * cs.x + circleC * cs.y, e)) {
      float q = qAt(e, field.x, field.z);
#ifdef MORPH
      q = mix(q, qAt(e, field.y, field.w), u_mix.x);
#endif
      float weight = 1.0 + cs.x;
      vec3 emission = colorOf(q) * (weight * weight);
#ifdef OPACITY
      emission *= scale;
      radiance += transmittance * emission;
      transmittance *= exp(-u_mix.y * 6.0 * dot(emission, vec3(0.2126, 0.7152, 0.0722)));
      if (transmittance < 0.01) break;
#else
      radiance += emission;
#endif
    }
    cs = vec2(cs.x * u_march.z - cs.y * u_march.w, cs.y * u_march.z + cs.x * u_march.w);
  }
#ifndef OPACITY
  radiance *= scale;
#endif
  return radiance;
}

void main() {
  vec2 frag = pixel();
  // Later samples also move the ray phase (golden ratio).
  float jitter = fract(rayOffset(frag) + 0.618034 * u_sample);
  vec2 pos = frag + footprint();
#ifdef TABLE
  vec2 local = (pos - v_cell.xy) / v_cell.z * 2.0 - 1.0;
  emit(vec4(volume(local, 1.0, u_mix.w, vec4(v_cell.w - 1.0, v_cell.w - 1.0, v_cell.w, v_cell.w), jitter), 0.0));
#else
  vec2 ndc = (pos - u_frame.zw) / u_frame.xy * 2.0 - 1.0;
  emit(vec4(volume(ndc, u_up.w, u_right.w, u_field, jitter), 0.0));
#endif
}
`;

// The η-square itself: thermal color of q plus Hamiltonian contours (paper p. 18–19).
const PORTRAIT = `uniform vec4 u_view;   // target.xy, half height, aspect
uniform vec3 u_shade;  // exposure, Planck?, n
#ifdef TABLE
flat in vec4 v_cell;
#endif

// Excluded disc around η = 0 (as in the reference table).
const float CORE = 0.1;

// H = ½|∇φ|² + V(φ), V = ¼(φ² − 1)²; displayed as L = log(1 + H) (paper p. 18).
float hamiltonianLevel(vec2 e, int n, float d) {
  float f = phi(e, n);
  vec2 g = vec2(phi(e + vec2(d, 0.0), n) - f, phi(e + vec2(0.0, d), n) - f) / d;
  float v = 0.25 * (f * f - 1.0) * (f * f - 1.0);
  return log(1.0 + 0.5 * dot(g, g) + v);
}

// Thermal portrait of φ_n over η, with L-contours; px = η per pixel. Returns (radiance, line).
vec4 portrait(vec2 e, int n, float px) {
  if (length(e) < CORE || max(abs(e.x), abs(e.y)) > 1.0) return vec4(0.0);
  float q = min(abs(phi(e, n)), 1.0);
  vec3 radiance = spectral(q, u_shade.y > 0.5) * (1.1 * u_shade.x / 0.35);
  // Contours at ΔL = 1/6, antialiased with the pixel-scale change of L.
  float level = hamiltonianLevel(e, n, px) * 6.0;
  float dx = hamiltonianLevel(e + vec2(px, 0.0), n, px) * 6.0 - level;
  float dy = hamiltonianLevel(e + vec2(0.0, px), n, px) * 6.0 - level;
  float width = max(abs(dx), abs(dy)) + 1e-4;
  float gap = min(fract(level), 1.0 - fract(level));
  float line = (1.0 - smoothstep(0.5 * width, 1.5 * width, gap)) * clamp(1.5 - width * 4.0, 0.0, 1.0);
  return vec4(radiance, line);
}

void main() {
  vec2 pos = pixel() + footprint();
#ifdef TABLE
  vec2 local = (pos - v_cell.xy) / v_cell.z * 2.0 - 1.0;
  emit(portrait(vec2(local.x, -local.y), int(v_cell.w), 2.0 / v_cell.z));
#else
  vec2 ndc = (pos - u_frame.zw) / u_frame.xy * 2.0 - 1.0;
  float scale = u_view.z / 2.2 * 1.1;
  emit(portrait(vec2(ndc.x * u_view.w, -ndc.y) * scale + u_view.xy, int(u_shade.z), 2.0 * scale / u_frame.y));
#endif
}
`;

const PRESENT = `uniform sampler2D u_history;
void main() {
  o_color = display(texelFetch(u_history, ivec2(gl_FragCoord.xy), 0));
}
`;

// One-time tables: |φ_n| over η (diamond angle × r/√2), the I* fundamental-domain index over
// S² (octahedral), and the q → color lookup (row 0 equal power, row 1 Planck-weighted).
const BAKE_FIELD = `uniform vec2 u_size;
uniform int u_n;
out vec4 o_color;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  float a = uv.x * 4.0;
  float t = a < 2.0 ? 1.0 - a : a - 3.0;
  vec2 e = normalize(vec2(t, a < 2.0 ? 1.0 - abs(t) : abs(t) - 1.0)) * (uv.y * SQRT2);
  o_color = vec4(min(abs(phi(e, u_n)), 1.0), 0.0, 0.0, 1.0);
}
`;

const BAKE_DOMAIN = `uniform vec2 u_size;
uniform vec3 u_centers[60];
out uvec4 o_color;
void main() {
  vec3 b = octDecode(gl_FragCoord.xy / u_size);
  float best = -2.0;
  uint index = 0u;
  for (uint i = 0u; i < 60u; i++) {
    float d = dot(b, u_centers[i]);
    if (d > best) { best = d; index = i; }
  }
  o_color = uvec4(index, 0u, 0u, 0u);
}
`;

const BAKE_SPECTRUM = `uniform vec2 u_size;
out vec4 o_color;
void main() {
  float q = (gl_FragCoord.x - 0.5) / (u_size.x - 1.0);
  o_color = vec4(spectral(q, gl_FragCoord.y > 1.0), 1.0);
}
`;

const fragment = (defines, ...parts) => `#version 300 es\n${defines.map((d) => `#define ${d}\n`).join('')}${HEAD}${parts.join('\n')}`;

/** Fragment shader for a frame; `flags`: TABLE, QUOTIENT, MORPH, OPACITY, ANALYTIC, ACCUM. */
export function frameShader(portrait, flags) {
  if (portrait) return fragment(flags, PHI, SPECTRAL, OUTPUT, PIXEL, PORTRAIT);
  const analytic = flags.includes('ANALYTIC');
  return fragment(flags, analytic ? PHI + SPECTRAL : '', flags.includes('QUOTIENT') && !analytic ? OCT : '', OUTPUT, PIXEL, VOLUME);
}

export const FS_PRESENT = fragment([], OUTPUT, PRESENT);
export const FS_BAKE_FIELD = fragment([], PHI, BAKE_FIELD);
export const FS_BAKE_DOMAIN = fragment([], OCT, BAKE_DOMAIN);
export const FS_BAKE_SPECTRUM = fragment([], SPECTRAL, BAKE_SPECTRUM);
