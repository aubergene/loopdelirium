// <pano-tour> — dependency-free WebGL2 360° walkthrough viewer.
//
//   <script type="module" src="pano-tour.js"></script>
//   <pano-tour src="tours/gallery/tour.json" start="p010"></pano-tour>
//
// Each pano is drawn as a sphere mesh displaced by its depth map and textured
// by projecting the equirect from the pano's own centre. At rest the eye sits
// at that centre (an exact 360° view); while moving, the eye travels from A to
// B and B's mesh is blended over A's, which gives the Street View style morph.
//
// Conventions (shared with tools/sphere.py): world +y up; a direction maps to
// equirect u = atan2(x, -z) / 2pi + .5, v = .5 - asin(y) / pi. Pano `rotation`
// maps pano-camera directions to world directions (row-major 3x3).

const FOV_MIN = 30, FOV_MAX = 100, FOV_DEFAULT = 80;
const MARKER_RADIUS = 0.32;
const MIN_HOP = 0.6;  // panos closer than this count as the same spot
const CACHE_SIZE = 14;
const KEEP_MD = 3;            // panos that keep their 2048 px texture
const UPLOAD_PIXELS = 1.2e6;  // per-frame texture upload budget (keeps frames smooth on phones)
const SMOOTH_S = 0.06;
// Flythrough pacing (seconds; turnShare = part of each turn done before moving off).
const FLY_DEFAULTS = { hold: 6, travel: 4, turnShare: 0.15, loop: true };        // view follows the finger with this time constant
const GLIDE_S = 0.3;          // momentum decay after release
// Logo title card: fade in, hold, then fade out (ms). The flythrough moves off as it fades.
const TITLE = { in: 900, hold: 1600 };

const VS = `#version 300 es
in vec3 aDir;
in float aDepth;
uniform mat4 uViewProj;
uniform vec3 uCentre;
out vec3 vWorld;
void main() {
  vWorld = uCentre + aDir * aDepth;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vWorld;
uniform vec3 uCentre;
uniform mat3 uToPano;
uniform sampler2D uLo, uHi0, uHi1;
uniform bool uHasHi;
uniform float uAlpha;
uniform sampler2D uGrade;
uniform bool uHasGrade;
out vec4 outColor;
const float PI = 3.14159265358979;
void main() {
  vec3 d = normalize(uToPano * (vWorld - uCentre));
  float u = atan(d.x, -d.z) / (2.0 * PI) + 0.5;
  float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI;
  // Gradients that ignore the u wrap seam, so mip selection stays sane there.
  float u2 = fract(u + 0.5);
  vec2 dx = vec2(dFdx(u), dFdx(v)), dy = vec2(dFdy(u), dFdy(v));
  vec2 dx2 = vec2(dFdx(u2), dx.y), dy2 = vec2(dFdy(u2), dy.y);
  if (abs(dx2.x) < abs(dx.x)) dx.x = dx2.x;
  if (abs(dy2.x) < abs(dy.x)) dy.x = dy2.x;
  vec3 c;
  if (uHasHi) {
    vec2 g = vec2(2.0, 1.0);
    if (u < 0.5) c = textureGrad(uHi0, vec2(u * 2.0, v), dx * g, dy * g).rgb;
    else c = textureGrad(uHi1, vec2(u * 2.0 - 1.0, v), dx * g, dy * g).rgb;
  } else {
    c = textureGrad(uLo, vec2(u, v), dx, dy).rgb;
  }
  if (uHasGrade) {
    // Colour grade: per-channel curves baked into a 256x1 lookup (see gradeLUT).
    vec3 x = c * (255.0 / 256.0) + 0.5 / 256.0;
    c = vec3(texture(uGrade, vec2(x.r, 0.5)).r, texture(uGrade, vec2(x.g, 0.5)).g, texture(uGrade, vec2(x.b, 0.5)).b);
  }
  outColor = vec4(c, uAlpha);
}`;

// ---------- colour grade ----------

// A curve is [[x, y], ...] in 0..1, sorted by x. Monotone cubic (Fritsch-Carlson), so
// it passes through every point without overshooting; flat beyond the end points.
function curveFn(pts) {
  if (!pts || pts.length < 2) return (x) => x;
  const n = pts.length, X = pts.map((p) => p[0]), Y = pts.map((p) => p[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((Y[i + 1] - Y[i]) / Math.max(1e-6, X[i + 1] - X[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= X[0]) return Y[0];
    if (x >= X[n - 1]) return Y[n - 1];
    let i = 0;
    while (x > X[i + 1]) i++;
    const h = X[i + 1] - X[i], t = (x - X[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * Y[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * Y[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

// grade = { rgb, r, g, b } curves; each channel goes through its own curve, then rgb.
// Returns 256 RGBA bytes, or null when the grade does nothing.
function gradeLUT(grade) {
  if (!grade) return null;
  const all = curveFn(grade.rgb), ch = [curveFn(grade.r), curveFn(grade.g), curveFn(grade.b)];
  const lut = new Uint8Array(256 * 4);
  let identity = true;
  for (let i = 0; i < 256; i++) {
    for (let c = 0; c < 3; c++) {
      const v = Math.round(Math.min(1, Math.max(0, all(Math.min(1, Math.max(0, ch[c](i / 255)))))) * 255);
      lut[i * 4 + c] = v;
      if (v !== i) identity = false;
    }
    lut[i * 4 + 3] = 255;
  }
  return identity ? null : lut;
}

// ---------- small math helpers ----------

const dirFromUV = (u, v) => {
  const lon = (u - 0.5) * 2 * Math.PI, lat = (0.5 - v) * Math.PI, cl = Math.cos(lat);
  return [cl * Math.sin(lon), Math.sin(lat), -cl * Math.cos(lon)];
};
const uvFromDir = (d) => {
  const n = Math.hypot(d[0], d[1], d[2]);
  return [Math.atan2(d[0], -d[2]) / (2 * Math.PI) + 0.5, 0.5 - Math.asin(Math.max(-1, Math.min(1, d[1] / n))) / Math.PI];
};
const dirFromYawPitch = (yaw, pitch) =>
  [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw)];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth = (t) => t * t * (3 - 2 * t);
// x in [0,1] with smooth(x) = f (bisection; smooth is monotonic there).
function invSmooth(f) {
  let lo = 0, hi = 1;
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; if (smooth(m) < f) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}

function viewMatrix(eye, yaw, pitch) {
  const f = dirFromYawPitch(yaw, pitch);
  const r = [Math.cos(yaw), 0, Math.sin(yaw)];
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0,
    -dot(r, eye), -dot(u, eye), dot(f, eye), 1];
}

function mul4(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

// Artwork hotspot boxes: centre `position`, `size` [w, h, d] in metres, `rotation`
// {yaw, pitch, roll} in degrees. Local +z is the front (the side facing the room).
function hotspotBasis(h) {
  const r = h.rotation || {}, d = Math.PI / 180;
  const [a, b, c] = [(r.yaw || 0) * d, (r.pitch || 0) * d, (r.roll || 0) * d];
  const Ry = [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
  const Rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
  const m = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
  return m(m(Ry, Rx), Rz);
}
const mulV = (R, v) => [0, 1, 2].map((i) => R[i][0] * v[0] + R[i][1] * v[1] + R[i][2] * v[2]);
const mulTV = (R, v) => [0, 1, 2].map((i) => R[0][i] * v[0] + R[1][i] * v[1] + R[2][i] * v[2]);
const BOX_FACES = [[0, 2, 6, 4], [1, 3, 7, 5], [0, 1, 5, 4], [2, 3, 7, 6], [0, 1, 3, 2], [4, 5, 7, 6]];
const FLAT = 0.03;  // thinner than this, a hotspot is drawn as a single panel

function hotspotCorners(h) {
  const R = hotspotBasis(h), [w, hh, d] = h.size || [1, 1, 0];
  const out = [];
  for (let i = 0; i < 8; i++) {
    const l = [(i & 1 ? 0.5 : -0.5) * w, (i & 2 ? 0.5 : -0.5) * hh, (i & 4 ? 0.5 : -0.5) * Math.max(d, 0)];
    const v = mulV(R, l);
    out.push([h.position[0] + v[0], h.position[1] + v[1], h.position[2] + v[2]]);
  }
  return out;
}

// Ray / oriented box intersection distance (or null).
function rayBox(o, dir, h) {
  const R = hotspotBasis(h), [w, hh, d] = h.size || [1, 1, 0];
  const lo = mulTV(R, sub(o, h.position)), ld = mulTV(R, dir);
  const half = [w / 2, hh / 2, Math.max(d / 2, 0.02)];
  let t0 = -Infinity, t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(ld[k]) < 1e-9) { if (Math.abs(lo[k]) > half[k]) return null; continue; }
    let a = (-half[k] - lo[k]) / ld[k], b = (half[k] - lo[k]) / ld[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
  }
  return t1 >= Math.max(t0, 0) ? Math.max(t0, 0) : null;
}

// Project a world polygon to the screen, clipped against the near plane.
function clipProject(m, pts, W, H) {
  const clip = pts.map((p) => [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]));
  const out = [], eps = 0.01;
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    if (a[3] >= eps) out.push(a);
    if ((a[3] >= eps) !== (b[3] >= eps)) {
      const t = (eps - a[3]) / (b[3] - a[3]);
      out.push(a.map((v, k) => v + (b[k] - v) * t));
    }
  }
  return out.map((c) => [(c[0] / c[3] * 0.5 + 0.5) * W, (0.5 - c[1] / c[3] * 0.5) * H]);
}

function project(m, p) {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  return w > 1e-4 ? [x / w, y / w] : null;
}

// ---------- the element ----------

class PanoTour extends HTMLElement {
  static get observedAttributes() { return ['src']; }

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host { display: block; position: relative; overflow: hidden; background: #111;
              touch-action: none; user-select: none; -webkit-user-select: none; min-height: 200px; }
      canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
      canvas.gl { cursor: grab; }
      canvas.gl.dragging { cursor: grabbing; }
      canvas.gl.go { cursor: pointer; }
      canvas.overlay { pointer-events: none; }
      .msg { position: absolute; inset: 0; display: grid; place-items: center; color: #bbb;
             font: 13px/1.4 system-ui, sans-serif; pointer-events: none; }
      .card { position: absolute; display: none; box-sizing: border-box; width: max-content;
              max-width: min(320px, calc(100% - 16px)); padding: 7px 12px; border-radius: 16px;
              background: rgba(255,255,255,0.95); color: #111; box-shadow: 0 4px 18px rgba(0,0,0,0.22);
              font: 500 13px/1.3 "Helvetica Neue", Helvetica, Arial, sans-serif; pointer-events: none;
              overflow-wrap: anywhere; }
      .card.pinned { pointer-events: auto; cursor: pointer; }
      .ctl { position: absolute; right: 14px; bottom: 14px; display: none; gap: 6px; }
      :host([controls]) .ctl { display: flex; }
      .ctl button { display: inline-flex; align-items: center; gap: 8px; height: 31px; border: 0; border-radius: 999px;
              cursor: pointer; background: rgba(255,255,255,0.94); color: #111; box-shadow: 0 4px 18px rgba(0,0,0,0.2);
              font: 500 13px/1 "Helvetica Neue", Helvetica, Arial, sans-serif; }
      .play { padding: 0 16px 0 13px; }
      .play svg { width: 12px; height: 12px; }
      .logo-mark { position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
              height: min(var(--logo-h, 40px), 16%); max-width: 40%; object-fit: contain; opacity: 0;
              transition: opacity 0.9s ease; pointer-events: none; }
      .logo-mark.on { opacity: var(--logo-o, 0.85); }
      .logo-mark[data-align="left"] { left: 16px; transform: none; }
      .logo-mark[data-align="right"] { left: auto; right: 16px; transform: none; }
      .logo-title { position: absolute; left: 50%; top: 50%; width: var(--title-w, 40%); max-height: 60%;
              object-fit: contain; opacity: 0; transform: translate(-50%, -50%) scale(0.94); pointer-events: none;
              filter: drop-shadow(0 2px 24px rgba(0,0,0,0.25));
              transition: opacity 0.9s ease, transform 2.8s cubic-bezier(0.2, 0.6, 0.2, 1); }
      .logo-title.on { opacity: 1; transform: translate(-50%, -50%) scale(1); }
      .logo-title.out { opacity: 0; transform: translate(-50%, -50%) scale(1.05); transition: opacity 1.2s ease, transform 1.4s ease-in; }
      .loop { width: 31px; justify-content: center; padding: 0; color: #aaa; }
      .loop[aria-pressed="true"] { color: #111; }
      .loop svg { width: 15px; height: 15px; }
      .motion { width: 31px; justify-content: center; padding: 0; color: #aaa; }
      .motion[hidden] { display: none; }
      .motion[aria-pressed="true"] { color: #fff; background: #111; }
      .motion svg { width: 15px; height: 15px; }
      .toast { position: absolute; left: 50%; bottom: 60px; transform: translateX(-50%); padding: 7px 12px; border-radius: 999px;
              background: rgba(0,0,0,0.72); color: #fff; font: 13px/1.3 "Helvetica Neue", Helvetica, Arial, sans-serif;
              pointer-events: none; opacity: 0; transition: opacity 0.3s; white-space: nowrap; }
      .toast.on { opacity: 1; }
    </style><canvas class="gl"></canvas><canvas class="overlay"></canvas>
      <img class="logo-mark" alt="" hidden><img class="logo-title" alt="" hidden><div class="card"></div>
      <div class="toast"></div>
      <div class="ctl"><button class="motion" type="button" title="Look around by moving your phone" hidden><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="6" height="12" rx="1.5"/><path d="M2.5 5.5a6 6 0 0 0 0 5M13.5 5.5a6 6 0 0 1 0 5"/></svg></button>
      <button class="loop" type="button"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V6a2 2 0 0 1 2-2h8M11 2l2 2-2 2M13 9v1a2 2 0 0 1-2 2H3M5 14l-2-2 2-2"/></svg></button>
      <button class="play" type="button"><svg viewBox="0 0 12 12"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg><span>Play tour</span></button></div>
      <div class="msg">Loading…</div>`;
    this.canvas = root.querySelector('canvas.gl');
    this.overlay = root.querySelector('canvas.overlay');
    this.msg = root.querySelector('.msg');
    this.card = root.querySelector('.card');
    this.playBtn = root.querySelector('.play');
    this.logoMark = root.querySelector('.logo-mark');
    this.logoTitle = root.querySelector('.logo-title');
    this.playBtn.addEventListener('click', () => (this.playing ? this.stop() : this.play()));
    this.loopBtn = root.querySelector('.loop');
    this.toast = root.querySelector('.toast');
    // Phone motion ("portal" view): offered on touch devices with orientation sensors.
    this.motionBtn = root.querySelector('.motion');
    this.motionBtn.hidden = !('DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches);
    this.motionBtn.addEventListener('click', () => (this._gyro ? this.stopMotion() : this.startMotion()));
    this.loopBtn.addEventListener('click', () => { this.loop = !this.loops; });
    this.playing = false;
    // Visitor's loop choice (the loop button); null = the tour's / `loop` attribute's default.
    this._loop = null;
    // Set by an editor: hotspots to show instead of the tour's, and edit-mode display.
    this.hotspots = null;
    this.editMode = false;
    this.selectedHotspot = null;
    // Optional hook: return true to take over a click/tap (editor placement mode).
    this.onPick = null;
    this.yaw = 0; this.pitch = 0; this.fov = FOV_DEFAULT;
    // Input drives targets; the rendered view eases toward them (see _motion).
    this.tgt = { yaw: 0, pitch: 0, fov: FOV_DEFAULT };
    this.vel = { yaw: 0, pitch: 0 };
    this._seen = { yaw: 0, pitch: 0, fov: FOV_DEFAULT };
    this.uploads = [];
    this.cache = new Map();
    this.anim = null;
    this.hover = null;
    this._raf = 0;
  }

  connectedCallback() {
    this._initGL();
    this._bindInput();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(this);
    if (this.getAttribute('src')) this.load(this.getAttribute('src'), this.getAttribute('start'));
  }

  disconnectedCallback() {
    this._ro?.disconnect();
    cancelAnimationFrame(this._raf);
  }

  attributeChangedCallback(name, old, val) {
    if (name === 'src' && old !== null && val && this.gl) this.load(val, this.getAttribute('start'));
  }

  // ----- public API -----

  async load(url, startId) {
    this.base = new URL(url, document.baseURI);
    this.tour = await (await fetch(this.base)).json();
    this._setPlayUI();
    this._gradeDirty = true;
    this._applyLogo();
    this.byId = new Map(this.tour.panos.map((p) => [p.id, p]));
    for (const e of this.cache.values()) this._free(e);
    this.cache.clear();
    this._initGrid();
    const start = this.byId.get(startId) || this.byId.get(this.tour.start) || this.tour.panos[0];
    const r = start.rotation;
    // Face the authored start heading, else where the camera's front lens pointed.
    const opening = start.id === this.tour.start && this.tour.startYaw != null && !startId;
    this.yaw = opening ? this.tour.startYaw : start.view?.yaw ?? Math.atan2(-r[0][2], r[2][2]);
    this.pitch = opening ? this.tour.startPitch ?? 0 : start.view?.pitch ?? 0;
    await this._ensure(start, true);
    this.current = start;
    this.msg.style.display = 'none';
    this._prefetchNeighbours(start);
    this._requestFrame();
    this._announce();
    this._showTitle();
  }

  // Logo: the tour's `logo` ({file, size, opacity, align, title, titleSize}) unless set here (an editor's live
  // edits; `false` = none). A watermark top centre, and a title card when the tour starts.
  get logo() { return this._logo !== undefined ? this._logo : this.tour?.logo ?? null; }

  set logo(v) {
    this._logo = v;
    this._applyLogo();
  }

  _applyLogo() {
    const L = this.logo, m = this.logoMark, t = this.logoTitle;
    if (!L?.file || !this.base) {
      m.hidden = t.hidden = true;
      m.removeAttribute('src'); t.removeAttribute('src');
      return;
    }
    const src = new URL(L.file, this.base).href;
    if (m.getAttribute('src') !== src) { m.src = src; t.src = src; }
    this.style.setProperty('--logo-h', `${L.size ?? 40}px`);
    this.style.setProperty('--logo-o', L.opacity ?? 0.85);
    this.style.setProperty('--title-w', `${L.titleSize ?? 40}%`);
    m.dataset.align = L.align || 'center';
    m.hidden = t.hidden = false;
    m.classList.toggle('on', !this._titleTimer);
  }

  // Fade the logo up large in the middle, then (after TITLE ms, or sooner via _endTitle when
  // the camera moves off) out again, leaving the watermark. Returns ms until it fades, or 0.
  _showTitle() {
    const L = this.logo;
    if (!L?.file || L.title === false) return 0;
    const t = this.logoTitle;
    clearTimeout(this._titleTimer);
    this.logoMark.classList.remove('on');
    if (!t.classList.contains('on')) {
      t.classList.remove('out');
      void t.offsetWidth;   // restart the transition
      t.classList.add('on');
    }
    this._titleTimer = setTimeout(() => this._endTitle(), TITLE.in + TITLE.hold);
    return TITLE.in + TITLE.hold;
  }

  _endTitle() {
    if (!this._titleTimer) return;
    clearTimeout(this._titleTimer);
    this._titleTimer = 0;
    this.logoTitle.classList.replace('on', 'out');
    if (this.logo?.file) this.logoMark.classList.add('on');
  }

  // Flythrough: visit the tour stops in order. Each leg's turn is one smooth curve that
  // starts near the end of the hold (only `turnShare` of it happens standing still), keeps
  // going as the camera moves off and lands with it, so turning and travelling blend.
  // Targets: the next stop's arrival view, else the direction of travel.
  // opts.stops / opts.views / opts.pacing (or the playOrder / playViews / playPacing
  // properties, e.g. an editor's unsaved edits) override the tour's.
  async play(opts = {}) {
    const order = (opts.stops || this.playOrder || this.tour?.tour || this.tour?.stops || []).filter((id) => this.byId.has(id));
    if (order.length < 2 || this.playing) return;
    const views = opts.views || this.playViews || {};
    const viewOf = (id) => views[id] ?? this.byId.get(id).view ?? null;
    this.playing = true;
    const token = (this._playToken = {});
    this._setPlayUI();
    let titleMs = this._showTitle();
    const live = () => this.playing && this._playToken === token;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const heading = (a, b) => {
      const A = this.byId.get(a).position, B = this.byId.get(b).position;
      return Math.atan2(B[0] - A[0], -(B[2] - A[2]));
    };
    let i = order.indexOf(this.current?.id);
    if (i < 0) {
      i = 0;
      await this.show(order[0], viewOf(order[0]) ?? { yaw: heading(order[0], order[1]), pitch: 0 });
    }
    while (live()) {
      const pace = { ...FLY_DEFAULTS, ...this.tour?.flythrough, ...(opts.pacing || this.playPacing) };
      const loop = opts.loop ?? this.loops;
      const nextI = i + 1 < order.length ? i + 1 : loop ? 0 : -1;
      if (nextI < 0) { await sleep(pace.hold * 1000); break; }
      const next = order[nextI];
      const target = viewOf(next) ?? { yaw: heading(this.current.id, next), pitch: 0 };
      // Travel time grows gently with distance (reference hop: 3 m).
      const dist = Math.hypot(...sub(this.byId.get(next).position, this.current.position));
      const travel = pace.travel * 1000 * Math.min(1.6, Math.max(0.7, Math.sqrt(dist / 3)));
      // One smoothstep over [turn start, arrival] that is `turnShare` done when the move begins.
      const x = invSmooth(Math.min(0.9, Math.max(0, pace.turnShare)));
      const pre = Math.min(pace.hold * 1000, (travel * x) / (1 - x));
      this._ensure(this.byId.get(next)).catch(() => {});
      // Under the opening title, start turning off as it fades rather than after a full hold.
      await sleep(titleMs || pace.hold * 1000 - pre);
      titleMs = 0;
      if (!live()) break;
      this._endTitle();
      this._turnTo(target, pre + travel);
      await sleep(pre);
      if (!live()) break;
      await this._ensure(this.byId.get(next), true);
      if (!live()) break;
      await this.goTo(next, { yaw: target.yaw, pitch: target.pitch ?? 0, dur: travel, turn: this._turn });
      while (this.anim && live()) await sleep(50);
      this._turn = null;
      i = nextI;
    }
    if (this._playToken === token) this.stop();
  }

  // Whether play() wraps from the last stop back to the first. Default on; a `loop="false"`
  // attribute or the tour's flythrough.loop turns it off; setting `loop` (the button) wins.
  get loops() {
    if (this._loop != null) return this._loop;
    if (this.hasAttribute('loop')) return this.getAttribute('loop') !== 'false';
    return ({ ...FLY_DEFAULTS, ...this.tour?.flythrough, ...this.playPacing }).loop !== false;
  }

  set loop(v) {
    this._loop = v == null ? null : !!v;
    this._setPlayUI();
  }

  // ----- phone motion: the phone becomes a window into the space -----

  // Must be called from a tap (iOS asks for permission). Resolves true when it's running.
  async startMotion() {
    if (this._gyro) return true;
    if (!window.isSecureContext) { this._toast('Moving the phone to look around needs an https:// page'); return false; }
    const DOE = window.DeviceOrientationEvent;
    if (typeof DOE?.requestPermission === 'function') {
      try {
        if ((await DOE.requestPermission()) !== 'granted') { this._toast('Motion access was not allowed'); return false; }
      } catch { this._toast('Motion access was not allowed'); return false; }
    }
    if (this.playing) this.stop();
    const g = (this._gyro = { off: null, yaw: 0, pitch: 0, seen: false });
    g.handler = (e) => this._onOrientation(e);
    window.addEventListener('deviceorientation', g.handler);
    setTimeout(() => { if (this._gyro === g && !g.seen) { this.stopMotion(); this._toast('No motion sensor found'); } }, 1500);
    this.motionBtn.setAttribute('aria-pressed', 'true');
    return true;
  }

  stopMotion() {
    if (!this._gyro) return;
    window.removeEventListener('deviceorientation', this._gyro.handler);
    this._gyro = null;
    this.motionBtn.setAttribute('aria-pressed', 'false');
  }

  _onOrientation(e) {
    const g = this._gyro;
    if (!g || e.alpha == null) return;
    g.seen = true;
    // Direction out of the back of the phone, in Earth axes (x east, y north, z up), from
    // the W3C Z-X'-Y'' angles. It doesn't depend on portrait/landscape.
    const r = Math.PI / 180, a = e.alpha * r, b = e.beta * r, c = e.gamma * r;
    const ca = Math.cos(a), sa = Math.sin(a), sb = Math.sin(b), cb = Math.cos(b), sc = Math.sin(c), cc = Math.cos(c);
    const east = -(ca * sc + sa * sb * cc), north = -(sa * sc - ca * sb * cc), up = -cb * cc;
    const yaw = Math.atan2(east, north), pitch = Math.asin(Math.max(-1, Math.min(1, up)));
    // Heading is relative: keep whatever the view faces now, and let drags and moves shift it.
    if (g.off == null || this.anim || this._turn) g.off = this.yaw - yaw;
    g.yaw = yaw; g.pitch = pitch;
    if (this.anim || this._turn) return;
    const want = yaw + g.off;
    this.tgt.yaw += wrapAngle(want - this.tgt.yaw);
    this.tgt.pitch = Math.max(-1.5, Math.min(1.5, pitch));
    this.vel.yaw = this.vel.pitch = 0;
    this._requestFrame();
  }

  _toast(text) {
    this.toast.textContent = text;
    this.toast.classList.add('on');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => this.toast.classList.remove('on'), 2600);
  }

  // Ease the view to `view` over `ms` along one smoothstep (continued by the move, see play).
  _turnTo(view, ms) {
    const dy = wrapAngle(view.yaw - this.yaw);
    this._turn = { t0: performance.now(), ms, yaw0: this.yaw, yaw1: this.yaw + dy, pitch0: this.pitch, pitch1: view.pitch ?? 0 };
    this._requestFrame();
  }

  stop() {
    this.playing = false;
    this._turn = null;
    this._playToken = null;
    this._setPlayUI();
  }

  _setPlayUI() {
    const b = this.playBtn;
    b.querySelector('span').textContent = this.playing ? 'Pause' : 'Play tour';
    b.querySelector('path').setAttribute('d', this.playing ? 'M2 1h3v10H2zM7 1h3v10H7z' : 'M2 1l9 5-9 5z');
    const l = this.loops;
    this.loopBtn.setAttribute('aria-pressed', l);
    this.loopBtn.title = l ? 'Looping · click to stop at the last stop' : 'Plays once · click to loop';
    this.dispatchEvent(new CustomEvent('playstate', { detail: { playing: this.playing } }));
    this._requestFrame();
  }

  // Jump straight to a pano (no transition), optionally setting the view.
  async show(id, opts = {}) {
    const p = this.byId?.get(id);
    if (!p) return;
    this.anim = null;
    await this._ensure(p, true);
    this.current = p;
    if (opts.yaw != null) this.yaw = opts.yaw;
    if (opts.pitch != null) this.pitch = opts.pitch;
    this._prefetchNeighbours(p);
    this._requestFrame();
    this._announce();
  }

  async goTo(id, opts = {}) {
    const target = this.byId.get(id);
    if (!target || target === this.current || this.anim) return;
    await this._ensure(target, true);
    const from = this.current;
    const dist = Math.hypot(...sub(target.position, from.position));
    const endYaw = opts.yaw ?? this.yaw, endPitch = opts.pitch ?? this.pitch;
    this.anim = {
      from, to: target, t0: performance.now(), dur: opts.dur ?? Math.min(1400, 500 + dist * 180),
      yaw0: this.yaw, pitch0: this.pitch,
      dyaw: wrapAngle(endYaw - this.yaw), pitch1: endPitch,
      turn: opts.turn || null,
    };
    this.vel.yaw = this.vel.pitch = 0;
    this._requestFrame();
  }

  // ----- GL setup -----

  _initGL() {
    const gl = this.canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) { this.msg.textContent = 'WebGL2 is not available in this browser.'; return; }
    this.gl = gl;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.bindAttribLocation(prog, 0, 'aDir');
    gl.bindAttribLocation(prog, 1, 'aDepth');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.loc = {};
    for (const n of ['uViewProj', 'uCentre', 'uToPano', 'uLo', 'uHi0', 'uHi1', 'uHasHi', 'uAlpha', 'uGrade', 'uHasGrade'])
      this.loc[n] = gl.getUniformLocation(prog, n);
    gl.clearColor(0.07, 0.07, 0.08, 1);
    this.ext = gl.getExtension('EXT_texture_filter_anisotropic');
    this.gradeTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.gradeTex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this._gradeDirty = true;
  }

  // Colour grade: the tour's `grade` unless set here (an editor's live edits; `false` = off).
  get grade() { return this._grade !== undefined ? this._grade : this.tour?.grade ?? null; }

  set grade(g) {
    this._grade = g;
    this._gradeDirty = true;
    this._requestFrame();
  }

  _syncGrade() {
    if (!this._gradeDirty || !this.gl) return;
    this._gradeDirty = false;
    const lut = gradeLUT(this.grade || null), gl = this.gl;
    this._hasGrade = !!lut;
    if (!lut) return;
    gl.bindTexture(gl.TEXTURE_2D, this.gradeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
  }

  // Shared lat-long grid (directions + triangle indices) matched to the tour's depth resolution.
  _initGrid() {
    const gl = this.gl;
    const GRID_W = this.gridW = Math.min(256, this.tour.depth.width);
    const GRID_H = this.gridH = Math.min(128, this.tour.depth.height);
    const dirs = new Float32Array((GRID_W + 1) * (GRID_H + 1) * 3);
    let k = 0;
    for (let j = 0; j <= GRID_H; j++) for (let i = 0; i <= GRID_W; i++) {
      const d = dirFromUV(i / GRID_W, j / GRID_H);
      dirs[k++] = d[0]; dirs[k++] = d[1]; dirs[k++] = d[2];
    }
    // 257 x 129 vertices at most, so 16-bit indices suffice.
    const idx = new Uint16Array(GRID_W * GRID_H * 6);
    k = 0;
    for (let j = 0; j < GRID_H; j++) for (let i = 0; i < GRID_W; i++) {
      const a = j * (GRID_W + 1) + i, b = a + 1, c = a + GRID_W + 1, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    gl.bindVertexArray(null);
    if (this.dirBuf) { gl.deleteBuffer(this.dirBuf); gl.deleteBuffer(this.idxBuf); }
    this.dirBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dirBuf);
    gl.bufferData(gl.ARRAY_BUFFER, dirs, gl.STATIC_DRAW);
    this.idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.idxCount = idx.length;
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.clientWidth * dpr)), h = Math.max(1, Math.round(this.clientHeight * dpr));
    for (const c of [this.canvas, this.overlay]) { c.width = w; c.height = h; }
    this.dpr = dpr;
    this._requestFrame();
  }

  // ----- loading & cache -----

  _url(p) { return new URL(p, this.base).href; }

  // Fetch + decode off the main thread, then upload in strips from the frame loop so a
  // big texture never stalls a frame. Strips are cut with a 2D canvas (drawImage), which
  // every browser handles; cropped createImageBitmap is unreliable on iOS Safari and
  // repeats the first strip. `wanted()` lets stale uploads abort early.
  async _texture(url, wrap, wanted = () => true) {
    const blob = await (await fetch(url)).blob();
    const bmp = await createImageBitmap(blob);
    const { width: w, height: h } = bmp;
    const rows = Math.max(32, Math.floor(UPLOAD_PIXELS / w));
    return new Promise((resolve) => {
      const gl = this.gl;
      let tex = null, y = 0, strip = null, sctx = null;
      this.uploads.push(() => {
        if (!wanted()) {
          if (tex) gl.deleteTexture(tex);
          bmp.close?.();
          resolve(null);
          return true;
        }
        if (!tex) {
          tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGB8, w, h);
        }
        const n = Math.min(rows, h - y);
        if (!strip || strip.height !== n) {
          // The source must be exactly the strip's size, so resize for the last (short) strip.
          strip = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, n)
            : Object.assign(document.createElement('canvas'), { width: w, height: n });
          sctx = strip.getContext('2d');
        }
        sctx.drawImage(bmp, 0, y, w, n, 0, 0, w, n);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, w, n, gl.RGB, gl.UNSIGNED_BYTE, strip);
        y += n;
        if (y < h) return false;
        bmp.close?.();
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (this.ext) gl.texParameterf(gl.TEXTURE_2D, this.ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        resolve(tex);
        return true;
      });
      this._requestFrame();
    });
  }

  // Run queued upload steps within the per-frame budget (never during a transition).
  _pumpUploads() {
    if (this.anim) return;
    const job = this.uploads[0];
    if (job && job()) this.uploads.shift();
  }

  async _depth(p) {
    const buf = await (await fetch(this._url(`depth/${p.id}.bin`))).arrayBuffer();
    const { width: W, height: H } = this.tour.depth;
    const raw = new Uint16Array(buf);
    const at = (x, y) => raw[Math.min(H - 1, Math.max(0, y)) * W + ((x % W) + W) % W] / 1000;
    const sample = (u, v) => {
      const x = u * W - 0.5, y = v * H - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    };
    const gw = this.gridW, gh = this.gridH;
    const vert = new Float32Array((gw + 1) * (gh + 1));
    let k = 0;
    for (let j = 0; j <= gh; j++) for (let i = 0; i <= gw; i++) vert[k++] = sample(i / gw, j / gh);
    return { sample, vert };
  }

  // Preview texture + depth mesh: everything needed to show or travel to a pano.
  async _ensure(p, wait) {
    let e = this.cache.get(p.id);
    if (!e) {
      e = { used: 0 };
      this.cache.set(p.id, e);
      e.ready = Promise.all([this._texture(this._url(`img/${p.id}_lo.jpg`), true), this._depth(p)])
        .then(([tex, depth]) => {
          const gl = this.gl;
          e.lo = tex; e.depth = depth;
          e.vbuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, e.vbuf);
          gl.bufferData(gl.ARRAY_BUFFER, depth.vert, gl.STATIC_DRAW);
          e.vao = gl.createVertexArray();
          gl.bindVertexArray(e.vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, this.dirBuf);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, e.vbuf);
          gl.enableVertexAttribArray(1);
          gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
          gl.bindVertexArray(null);
          // Row-major rotation uploaded as-is is its transpose in GLSL: world -> pano.
          e.toPano = new Float32Array(p.rotation.flat());
          this._requestFrame();
        });
    }
    e.used = performance.now();
    if (wait) await e.ready;
    this._evict();
    return e;
  }

  // Does the screen need more than the 2048 px texture resolves (~326 px/radian)?
  _needsFullRes() {
    const w = this.canvas.width, h = this.canvas.height;
    const hfov = 2 * Math.atan(Math.tan((this.fov * Math.PI) / 360) * (w / h));
    return w / hfov > (2048 / (2 * Math.PI)) * 1.15;
  }

  // Sharpen the current pano once idle: 2048 px first, then full-res halves if needed.
  _upgrade(p) {
    const e = this.cache.get(p.id);
    if (!e?.lo) return;
    const wanted = () => this.current === p && this.cache.get(p.id) === e;
    if (!e.mdReq) {
      e.mdReq = this._texture(this._url(`img/${p.id}_md.jpg`), true, wanted)
        .then((t) => { if (t) { e.md = t; this._requestFrame(); } else e.mdReq = null; })
        .catch(() => {});
    }
    if (e.md && !e.hiReq && this._needsFullRes()) {
      e.hiReq = Promise.all([0, 1].map((k) => this._texture(this._url(`img/${p.id}_${k}.jpg`), false, wanted)))
        .then(([a, b]) => {
          if (a && b) { e.hi = [a, b]; this._requestFrame(); return; }
          [a, b].forEach((t) => t && this.gl.deleteTexture(t));
          e.hiReq = null;
        })
        .catch(() => {});
    }
  }

  // Full-res textures are ~90 MB of GPU memory per pano: only the current pano keeps them.
  _releaseDetail() {
    const gl = this.gl;
    const keep = new Set([this.current?.id, this.anim?.from.id, this.anim?.to.id]);
    const withMd = [];
    for (const [id, e] of this.cache) {
      if (keep.has(id)) continue;
      if (e.hi) { e.hi.forEach((t) => gl.deleteTexture(t)); e.hi = null; e.hiReq = null; }
      if (e.md) withMd.push([id, e]);
    }
    withMd.sort((a, b) => b[1].used - a[1].used);
    for (const [, e] of withMd.slice(KEEP_MD)) { gl.deleteTexture(e.md); e.md = null; e.mdReq = null; }
  }

  _evict() {
    if (this.cache.size <= CACHE_SIZE) return;
    const keep = new Set([this.current?.id, this.anim?.to.id, this.anim?.from.id]);
    const old = [...this.cache.entries()].filter(([id, e]) => !keep.has(id) && e.lo)
      .sort((a, b) => a[1].used - b[1].used);
    for (const [id, e] of old.slice(0, this.cache.size - CACHE_SIZE)) {
      this._free(e);
      this.cache.delete(id);
    }
  }

  _free(e) {
    const gl = this.gl;
    if (e.lo) gl.deleteTexture(e.lo);
    if (e.md) gl.deleteTexture(e.md);
    e.hi?.forEach((t) => gl.deleteTexture(t));
    if (e.vbuf) gl.deleteBuffer(e.vbuf);
    if (e.vao) gl.deleteVertexArray(e.vao);
  }

  _prefetchNeighbours(p) {
    for (const id of p.neighbours || []) {
      const n = this.byId.get(id);
      if (n) this._ensure(n).catch(() => {});
    }
  }

  // ----- picking -----

  // World direction under a canvas pixel.
  _rayAt(px, py) {
    const w = this.canvas.width, h = this.canvas.height;
    const t = Math.tan((this.fov * Math.PI) / 360);
    const x = ((px * this.dpr) / w * 2 - 1) * t * (w / h), y = (1 - (py * this.dpr) / h * 2) * t;
    const f = dirFromYawPitch(this.yaw, this.pitch);
    const r = [Math.cos(this.yaw), 0, Math.sin(this.yaw)];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const d = [f[0] + r[0] * x + u[0] * y, f[1] + r[1] * x + u[1] * y, f[2] + r[2] * x + u[2] * y];
    const n = Math.hypot(...d);
    return [d[0] / n, d[1] / n, d[2] / n];
  }

  _depthAlong(p, dir) {
    const e = this.cache.get(p.id);
    return e?.depth ? e.depth.sample(...uvFromDir(dir)) : 5;
  }

  _visibleFrom(a, b) {
    const v = sub(b.position, a.position);
    const dist = Math.hypot(...v);
    return dist > MIN_HOP && dist <= this._depthAlong(a, v) * 1.1 + 0.3;
  }

  // Is the floor spot under `pos` in view from the current pano (not behind a person, plinth, wall)?
  _floorVisible(pos) {
    const v = sub([pos[0], 0.02, pos[2]], this.current.position);
    return Math.hypot(...v) <= this._depthAlong(this.current, v) * 1.1 + 0.2;
  }

  // Pano to move to when the user clicks along `dir`, plus the 3D point hit.
  _pickTarget(dir) {
    const a = this.current;
    const hit = lerp3(a.position, [a.position[0] + dir[0], a.position[1] + dir[1], a.position[2] + dir[2]],
      this._depthAlong(a, dir));
    const hd = Math.hypot(dir[0], dir[2]) || 1;
    let best = null, bestScore = Infinity;
    // Only linked panos are reachable: links are authored (the build checks line of sight,
    // the editor can add or remove them), so a removed link can never be clicked through.
    for (const id of a.neighbours || []) {
      const p = this.byId.get(id);
      if (!p || p === a) continue;
      const v = sub(p.position, a.position);
      const vd = Math.hypot(v[0], v[2]);
      const cos = (v[0] * dir[0] + v[2] * dir[2]) / (vd * hd);
      if (cos < 0.6) continue;
      const toHit = Math.hypot(p.position[0] - hit[0], p.position[2] - hit[2]);
      const ahead = Math.hypot(hit[0] - a.position[0], hit[2] - a.position[2]);
      // Prefer panos near the clicked point, but never ones well beyond it.
      if (vd > ahead + 1.0) continue;
      const score = toHit + (1 - cos) * 2;
      if (score < bestScore) { bestScore = score; best = p; }
    }
    return best ? { pano: best, hit } : null;
  }

  // ----- input -----

  _bindInput() {
    const c = this.canvas;
    const ptrs = new Map();
    let drag = null, pinch = null, moved = false;
    c.addEventListener('pointerdown', (ev) => {
      if (this.playing) this.stop();
      this._endTitle();
      c.setPointerCapture(ev.pointerId);
      ptrs.set(ev.pointerId, [ev.offsetX, ev.offsetY]);
      moved = false;
      this._syncTargets();
      if (ptrs.size === 1) {
        // Grabbing stops any glide.
        this.vel.yaw = this.vel.pitch = 0;
        drag = { x: ev.offsetX, y: ev.offsetY, yaw: this.tgt.yaw, pitch: this.tgt.pitch, samples: [], off: this._gyro?.off };
      }
      else if (ptrs.size === 2) {
        const [p, q] = [...ptrs.values()];
        pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), fov: this.tgt.fov };
        drag = null;
      }
    });
    c.addEventListener('pointermove', (ev) => {
      if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, [ev.offsetX, ev.offsetY]);
      if (pinch && ptrs.size === 2) {
        const [p, q] = [...ptrs.values()];
        this._setFov(pinch.fov * pinch.d / Math.max(10, Math.hypot(p[0] - q[0], p[1] - q[1])));
        moved = true;
      } else if (drag) {
        const dx = ev.offsetX - drag.x, dy = ev.offsetY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) { moved = true; c.classList.add('dragging'); }
        const k = (this.fov * Math.PI) / 180 / this.clientHeight;
        if (this._gyro?.off != null && drag.off != null) {
          // Phone motion owns pitch; a sideways drag turns the whole space around you.
          this._gyro.off = drag.off - dx * k;
          this.tgt.yaw += wrapAngle(this._gyro.yaw + this._gyro.off - this.tgt.yaw);
          this._requestFrame();
          return;
        }
        this.tgt.yaw = drag.yaw - dx * k;
        this.tgt.pitch = Math.max(-1.5, Math.min(1.5, drag.pitch + dy * k));
        const now = performance.now();
        drag.samples.push([now, this.tgt.yaw, this.tgt.pitch]);
        while (drag.samples.length > 2 && now - drag.samples[0][0] > 90) drag.samples.shift();
        this._requestFrame();
      }
      if (!drag && !pinch) this._updateHover(ev.offsetX, ev.offsetY);
    });
    const up = (ev) => {
      ptrs.delete(ev.pointerId);
      c.classList.remove('dragging');
      if (drag && !moved && ev.type === 'pointerup') this._click(ev.offsetX, ev.offsetY, ev.pointerType);
      if (drag && moved) this._fling(drag.samples);
      if (ptrs.size < 2) pinch = null;
      drag = null;
      if (ev.pointerType === 'mouse') this._updateHover(ev.offsetX, ev.offsetY);
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => {
      this.hover = null; this.hoverHotspot = null;
      if (!this._pinned) this._showCard(null);
      this._requestFrame();
    });
    c.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      this._setFov(this.tgt.fov * Math.exp(ev.deltaY * 0.0015));
    }, { passive: false });
    this.tabIndex = 0;
    this.addEventListener('keydown', (ev) => {
      const step = 0.08;
      if (ev.key === 'ArrowLeft') this.tgt.yaw -= step;
      else if (ev.key === 'ArrowRight') this.tgt.yaw += step;
      else if (ev.key === 'ArrowUp' || ev.key === 'w') { this._moveForward(); }
      else if (ev.key === '+' || ev.key === '=') this._setFov(this.tgt.fov / 1.15);
      else if (ev.key === '-') this._setFov(this.tgt.fov * 1.15);
      else return;
      ev.preventDefault();
      this._requestFrame();
    });
  }

  _setFov(f) {
    this.tgt.fov = Math.max(FOV_MIN, Math.min(FOV_MAX, f));
    this._requestFrame();
  }

  // Release velocity from the last ~90 ms of drag; a pause before lifting means no glide.
  _fling(samples) {
    const now = performance.now();
    if (samples.length < 2 || now - samples[samples.length - 1][0] > 60) return;
    const [t0, y0, p0] = samples[0], [t1, y1, p1] = samples[samples.length - 1];
    const dt = Math.max(16, t1 - t0) / 1000;
    const cap = 4.5;  // rad/s, so a hard flick glides at most ~75 degrees
    this.vel.yaw = Math.max(-cap, Math.min(cap, (y1 - y0) / dt));
    this.vel.pitch = Math.max(-cap, Math.min(cap, (p1 - p0) / dt)) * 0.6;
    this._requestFrame();
  }

  // Ease the view toward its targets and apply momentum. Returns true while still moving.
  _motion(dt) {
    this._syncTargets();
    if (this.anim) { this.vel.yaw = this.vel.pitch = 0; this._remember(); return false; }
    if (this._turn && !this.anim) {
      // Follow the curve exactly (no extra smoothing), so the hand-over to the move is seamless.
      const T = this._turn, k = smooth(Math.min(1, (performance.now() - T.t0) / T.ms));
      this.yaw = this.tgt.yaw = T.yaw0 + (T.yaw1 - T.yaw0) * k;
      this.pitch = this.tgt.pitch = T.pitch0 + (T.pitch1 - T.pitch0) * k;
    }
    if (this.vel.yaw || this.vel.pitch) {
      this.tgt.yaw += this.vel.yaw * dt;
      this.tgt.pitch = Math.max(-1.5, Math.min(1.5, this.tgt.pitch + this.vel.pitch * dt));
      const f = Math.exp(-dt / GLIDE_S);
      this.vel.yaw *= f; this.vel.pitch *= f;
      if (Math.hypot(this.vel.yaw, this.vel.pitch) < 0.01) this.vel.yaw = this.vel.pitch = 0;
    }
    const a = 1 - Math.exp(-dt / SMOOTH_S);
    this.yaw += (this.tgt.yaw - this.yaw) * a;
    this.pitch += (this.tgt.pitch - this.pitch) * a;
    this.fov += (this.tgt.fov - this.fov) * a;
    const settled = Math.abs(this.tgt.yaw - this.yaw) < 1e-4 && Math.abs(this.tgt.pitch - this.pitch) < 1e-4
      && Math.abs(this.tgt.fov - this.fov) < 1e-3 && !this.vel.yaw && !this.vel.pitch;
    if (settled) { this.yaw = this.tgt.yaw; this.pitch = this.tgt.pitch; this.fov = this.tgt.fov; }
    this._remember();
    return !settled;
  }

  // Anything that set yaw/pitch/fov directly (API, transitions, tests) becomes the new target.
  _syncTargets() {
    for (const k of ['yaw', 'pitch', 'fov']) if (this[k] !== this._seen[k]) this.tgt[k] = this[k];
    this._remember();
  }

  _remember() { this._seen.yaw = this.yaw; this._seen.pitch = this.pitch; this._seen.fov = this.fov; }

  _updateHover(x, y) {
    if (!this.current || this.anim) return;
    const dir = this._rayAt(x, y);
    const hs = this._pickHotspot(dir);
    if (hs || !this._pinned) this._showCard(hs, x, y, false);
    this.hoverHotspot = hs;
    const t = hs ? null : this._pickTarget(dir);
    this.hover = t ? { ...t, dir } : null;
    this.canvas.classList.toggle('go', !!t || !!hs);
    if (t) this._ensure(t.pano).catch(() => {});
    this._requestFrame();
  }

  _click(x, y, pointerType) {
    if (this.anim) return;
    if (this.onPick && this.onPick(x, y) === true) return;
    const dir = this._rayAt(x, y);
    const hs = this._pickHotspot(dir);
    if (hs) {
      // Touch has no hover: the first tap shows the card, then tapping the card (or the work again) opens it.
      if (pointerType === 'touch' && !this.editMode && this._pinned !== hs) { this._showCard(hs, x, y, true); return; }
      this._openHotspot(hs);
      return;
    }
    this._showCard(null);
    const t = this._pickTarget(dir);
    if (!t) return;
    this._travel(t.pano, t.hit);
  }

  // ----- artwork hotspots -----

  _hotspotList() { return this.hotspots ?? this.tour?.hotspots ?? []; }

  // Nearest hotspot under a ray that isn't hidden behind the room (depth map).
  _pickHotspot(dir) {
    if (!this.current) return null;
    const eye = this.current.position, limit = this._depthAlong(this.current, dir) * 1.1 + 0.25;
    let best = null, bt = Infinity;
    for (const h of this._hotspotList()) {
      const t = rayBox(eye, dir, h);
      if (t != null && t < bt && t <= limit) { bt = t; best = h; }
    }
    return best;
  }

  _hotspotVisible(h) {
    const v = sub(h.position, this.current.position);
    return Math.hypot(...v) <= this._depthAlong(this.current, v) * 1.15 + 0.3;
  }

  _showCard(h, x, y, pinned) {
    const card = this.card;
    this._pinned = pinned ? h : null;
    if (!h || !h.title) { card.style.display = 'none'; card.classList.remove('pinned'); return; }
    // Visitors see just the work's title; the zone itself stays invisible.
    const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    card.innerHTML = esc(h.title);
    card.classList.toggle('pinned', !!pinned);
    card.style.display = 'block';
    const W = this.clientWidth, H = this.clientHeight, cw = card.offsetWidth, ch = card.offsetHeight;
    card.style.left = `${Math.max(8, Math.min(W - cw - 8, x + 16))}px`;
    card.style.top = `${Math.max(8, Math.min(H - ch - 8, y + 16))}px`;
    card.onclick = pinned && h.url ? () => this._openHotspot(h) : null;
  }

  _openHotspot(h) {
    const ok = this.dispatchEvent(new CustomEvent('hotspotclick', { detail: { hotspot: h }, cancelable: true, bubbles: true, composed: true }));
    this._showCard(null);
    if (ok && h.url && !this.editMode) window.open(h.url, h.newTab === false ? '_self' : '_blank', 'noopener');
  }

  // 3D point and surface normal under a screen position (for placing hotspots).
  pickSurface(x, y) {
    if (!this.current) return null;
    const eye = this.current.position;
    const at = (px, py) => {
      const d = this._rayAt(px, py), t = this._depthAlong(this.current, d);
      return { d, p: [eye[0] + d[0] * t, eye[1] + d[1] * t, eye[2] + d[2] * t] };
    };
    const c = at(x, y), a = at(x + 8, y), b = at(x, y + 8);
    const u = sub(a.p, c.p), v = sub(b.p, c.p);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (n[0] * c.d[0] + n[1] * c.d[1] + n[2] * c.d[2] > 0) n = n.map((k) => -k);
    // Artworks hang on walls: treat near-vertical surfaces as exactly vertical.
    if (Math.abs(n[1]) < 0.6 * Math.hypot(...n)) n[1] = 0;
    const len = Math.hypot(...n) || 1;
    return { point: c.p, normal: n.map((k) => k / len) };
  }

  _announce() {
    const p = this.current;
    this.dispatchEvent(new CustomEvent('panochange', { detail: { id: p.id, label: p.label || '', stop: p.stop !== false } }));
  }

  _drawHotspots(ctx, vp, w, h) {
    for (const hs of this._hotspotList()) {
      if (!this.editMode && !this._hotspotVisible(hs)) continue;
      const corners = hotspotCorners(hs);
      const faces = (hs.size?.[2] ?? 0) < FLAT ? [BOX_FACES[5]] : BOX_FACES;
      const sel = this.editMode && this.selectedHotspot === hs.id, hov = this.hoverHotspot === hs;
      ctx.fillStyle = sel ? 'rgba(91,140,255,0.22)' : hov ? 'rgba(255,255,255,0.2)' : 'rgba(255,255,255,0.06)';
      ctx.strokeStyle = sel ? 'rgba(91,140,255,1)' : hov ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.45)';
      ctx.lineWidth = (sel || hov ? 2.2 : 1.3) * this.dpr;
      for (const f of faces) {
        const poly = clipProject(vp, f.map((i) => corners[i]), w, h);
        if (poly.length < 3) continue;
        ctx.beginPath();
        poly.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
        ctx.closePath();
        ctx.fill(); ctx.stroke();
      }
    }
  }

  _moveForward() {
    if (this.anim || !this.current) return;
    const t = this._pickTarget(dirFromYawPitch(this.yaw, -0.25));
    if (t) this._travel(t.pano, t.hit);
  }

  _travel(p, hit) {
    // Look at what was clicked if it's away from the destination; otherwise keep heading.
    const v = sub(hit, p.position);
    const far = Math.hypot(v[0], v[2]) > 1.2;
    const yaw = far ? Math.atan2(v[0], -v[2]) : this.yaw;
    const pitch = far ? Math.max(-0.5, Math.min(0.5, Math.atan2(v[1], Math.hypot(v[0], v[2])))) : this.pitch;
    this.hover = null;
    this.goTo(p.id, { yaw, pitch });
  }

  // ----- rendering -----

  _requestFrame() {
    if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this._frame(); });
  }

  _drawPano(p, eye, viewProj, alpha) {
    const gl = this.gl, e = this.cache.get(p.id);
    if (!e?.vao) return;
    e.used = performance.now();
    gl.uniform3fv(this.loc.uCentre, p.position);
    gl.uniformMatrix3fv(this.loc.uToPano, false, e.toPano);
    gl.uniform1f(this.loc.uAlpha, alpha);
    const hasHi = !!e.hi;
    gl.uniform1i(this.loc.uHasHi, hasHi ? 1 : 0);
    const base = e.md || e.lo;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, base);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, hasHi ? e.hi[0] : base);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, hasHi ? e.hi[1] : base);
    gl.bindVertexArray(e.vao);
    gl.drawElements(gl.TRIANGLES, this.idxCount, gl.UNSIGNED_SHORT, 0);
  }

  _frame() {
    const gl = this.gl;
    if (!gl) return;
    this._pumpUploads();
    if (!this.current) { if (this.uploads.length) this._requestFrame(); return; }
    const now = performance.now();
    const dt = Math.min(0.05, (now - (this._lastFrame ?? now)) / 1000);
    this._lastFrame = now;
    const moving = this._motion(dt);
    let eye = this.current.position, from = null, to = null, t = 0;
    if (this.anim) {
      const a = this.anim;
      t = Math.min(1, (performance.now() - a.t0) / a.dur);
      const s = smooth(t);
      from = a.from; to = a.to;
      eye = lerp3(from.position, to.position, s);
      if (a.turn) {
        // The flythrough's turn began before the move and runs on its own curve to arrival.
        const T = a.turn, k = smooth(Math.min(1, (performance.now() - T.t0) / T.ms));
        this.yaw = T.yaw0 + (T.yaw1 - T.yaw0) * k;
        this.pitch = T.pitch0 + (T.pitch1 - T.pitch0) * k;
      } else {
        this.yaw = a.yaw0 + a.dyaw * s;
        this.pitch = a.pitch0 + (a.pitch1 - a.pitch0) * s;
      }
      if (t >= 1) {
        this.current = to; this.anim = null; eye = to.position; from = to = null;
        this._remember();
        this._releaseDetail();
        this._prefetchNeighbours(this.current);
        this._announce();
      }
    }
    const w = this.canvas.width, h = this.canvas.height;
    gl.viewport(0, 0, w, h);
    const proj = perspective((this.fov * Math.PI) / 180, w / h, 0.05, 200);
    const vp = mul4(proj, viewMatrix(eye, this.yaw, this.pitch));
    this.viewProj = vp;

    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.loc.uViewProj, false, vp);
    gl.uniform1i(this.loc.uLo, 0); gl.uniform1i(this.loc.uHi0, 1); gl.uniform1i(this.loc.uHi1, 2);
    this._syncGrade();
    gl.uniform1i(this.loc.uHasGrade, this._hasGrade ? 1 : 0);
    gl.uniform1i(this.loc.uGrade, 3);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.gradeTex);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    if (from) {
      this._drawPano(from, eye, vp, 1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      // Hold A a little longer at the start, so the morph reads as motion first.
      this._drawPano(to, eye, vp, smooth(Math.min(1, Math.max(0, (t - 0.15) / 0.7))));
    } else {
      this._drawPano(this.current, eye, vp, 1);
    }
    this._drawOverlay(eye, vp);
    if (!this.anim) this._upgrade(this.current);
    if (this.anim || moving || this.uploads.length || this.playing) this._requestFrame();
    else this._lastFrame = null;
  }

  _floorRing(ctx, vp, centre, radius, w, h) {
    ctx.beginPath();
    let ok = true;
    for (let k = 0; k <= 40; k++) {
      const a = (k / 40) * Math.PI * 2;
      const s = project(vp, [centre[0] + Math.cos(a) * radius, 0.02, centre[2] + Math.sin(a) * radius]);
      if (!s) { ok = false; break; }
      const x = (s[0] * 0.5 + 0.5) * w, y = (0.5 - s[1] * 0.5) * h;
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    return ok;
  }

  _drawOverlay(eye, vp) {
    const ctx = this.overlay.getContext('2d'), w = this.overlay.width, h = this.overlay.height;
    ctx.clearRect(0, 0, w, h);
    if (this.anim || !this.current) { if (this.card.style.display !== 'none') this._showCard(null); return; }
    if (this.editMode) this._drawHotspots(ctx, vp, w, h);
    ctx.lineWidth = 2 * this.dpr;
    // Hotspots on the floor for visible nearby panos.
    for (const id of this.current.neighbours || []) {
      const p = this.byId.get(id);
      if (!p || !this._visibleFrom(this.current, p) || !this._floorVisible(p.position)) continue;
      const active = this.hover?.pano === p;
      if (!this._floorRing(ctx, vp, p.position, MARKER_RADIUS * (active ? 1.25 : 1), w, h)) continue;
      ctx.fillStyle = active ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.18)';
      ctx.strokeStyle = active ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.75)';
      ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6 * this.dpr;
      ctx.fill(); ctx.stroke();
    }
    ctx.shadowBlur = 0;
    // Cursor puck where the pointer meets the floor.
    if (this.hover && this.hover.hit[1] < 0.15) {
      if (this._floorRing(ctx, vp, this.hover.hit, 0.22, w, h)) {
        ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.setLineDash([4 * this.dpr, 4 * this.dpr]);
        ctx.stroke(); ctx.setLineDash([]);
      }
    }
  }
}

customElements.define('pano-tour', PanoTour);
export { PanoTour, hotspotCorners, curveFn };
