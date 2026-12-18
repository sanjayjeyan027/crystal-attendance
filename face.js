// =====================================================================
//  Crystal Packaging - face engine (runs on the phone, in the browser)
//  Human 3.3.6 (MIT licence, github.com/vladmandic/human) on TensorFlow.js:
//    blazeface   finds faces             facemesh  468 points (head turn, alignment)
//    iris        eye model: follows the eyelids, used only while waiting for a blink
//    antispoof   photo / screen check    liveness  live-person check
//  Recognition: InsightFace "mobilenet-swish" (ArcFace-type, 512 numbers; TFJS port,
//  MIT licence, github.com/vladmandic/insightface). The face is first ALIGNED to the
//  standard 112 x 112 ArcFace position (eyes, nose tip, mouth corners from the mesh),
//  and the descriptor is the average of the picture and its mirror image.
//  Calibrated on Human's sample photos (13 Nov 2026): same person front-facing median
//  cosine 0.57 (lowest 0.37), different people 99% below 0.30, highest 0.46.
//  Nothing here decides WHO the person is: the descriptor goes to the server,
//  which compares it with the encrypted templates. No photo is uploaded for attendance.
// =====================================================================

export const MODEL = 'arcface-mobilenet-swish-aligned-v1'; // must equal CONFIG.MODEL in Code.gs
const BASE = 'https://cdn.jsdelivr.net/npm/@vladmandic/human@3.3.6/';
const ARC_URL = 'https://cdn.jsdelivr.net/gh/vladmandic/insightface@c972aafea46d7481273c606cff4c6d5135ae1dc3/models/insightface-mobilenet-swish.json';
const ARC_CACHE = 'indexeddb://cp-arcface-mobilenet-swish-v1';
const DIM = 512;
// ArcFace 112 x 112 template: picture-left eye, picture-right eye, nose tip, picture-left and picture-right mouth corner
const TPL = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

const CFG = {
  modelBasePath: BASE + 'models/',
  cacheModels: true,          // models are kept in the browser after the first download
  cacheSensitivity: 0,        // never reuse a previous person's result
  warmup: 'face',
  debug: false,
  filter: { enabled: true, equalization: false, flip: false },
  face: {
    enabled: true,
    detector: { rotation: true, maxDetected: 2, minConfidence: 0.45, skipFrames: 0, skipTime: 0, return: false },
    mesh: { enabled: true },
    attention: { enabled: false },
    iris: { enabled: true },    // loaded at start; switched on only for EYES frames (below)
    emotion: { enabled: false },
    description: { enabled: false },
    antispoof: { enabled: true, skipFrames: 0, skipTime: 0 },
    liveness: { enabled: true, skipFrames: 0, skipTime: 0 },
  },
  body: { enabled: false }, hand: { enabled: false }, object: { enabled: false },
  gesture: { enabled: false }, segmentation: { enabled: false },
};
// Human keeps every per-call setting for the next call, so each frame type sets all three.
// LIGHT frames (tracking, head turn) skip the eye model, anti-spoof, liveness and the descriptor.
// FULL frames (recognition) never use the eye model: it moves the eye-corner points that line the
// face up for recognition, and the registered templates were made without it.
// EYES frames (only while waiting for a blink) add the eye model.
const LIGHT = { face: { iris: { enabled: false }, antispoof: { enabled: false }, liveness: { enabled: false } } };
const FULL = { face: { iris: { enabled: false }, antispoof: { enabled: true }, liveness: { enabled: true } } };
const EYES = { face: { iris: { enabled: true }, antispoof: { enabled: false }, liveness: { enabled: false } } };

const T = {
  minFacePx: 150,       // face box must be at least this many camera pixels wide
  minFaceFrac: 0.2,     // ... and this share of the picture width
  frontYaw: 0.17,       // |yaw| below this = looking at the camera
  turnYaw: 0.3,         // |yaw| above this = head turned (about 17 degrees)
  blinkYaw: 0.3,        // eyes are only measured for the blink when |yaw| is below this
  sideMax: 0.6,         // registration side views: not more than this
  maxJump: 0.22,        // face centre may not jump more than this between frames (no swapping)
  attemptMs: 12000,     // part A (straight-on frames)
  challengeMs: 8000,    // blink / head turn, counted on its own
  afterMs: 5000,        // part C (one more straight-on frame)
  sideMs: 10000,        // registration: time for the two side views together, then they are skipped (was 30 s)
};

let human = null;
let arc = null;
// live diagnostics (frames seen, why the last frame was not used, time per frame) for the test screens
export const STATS = { frames: 0, faces: 0, why: '', yaw: 0, real: null, live: null, emb: false, ms: 0, det: 0, arcMs: 0, eye: null };
// start-up timings in ms (shown on the App screen) and the step now running
export const LOAD = { step: '', since: 0, pct: null, lib: 0, models: 0, arc: 0, arcFrom: '', warm: 0, total: 0 };
let loading = null;
const listeners = new Set();
function stage(step, pct) {
  LOAD.step = step; LOAD.pct = pct === undefined ? null : pct;
  listeners.forEach(f => { try { f(loadText()); } catch (e) { /* screen gone */ } });
}
// "Loading face models (first time only, about 20 MB)… 12 s"
export function loadText() {
  if (human) return 'Face engine ready';
  const s = LOAD.since ? Math.round((now() - LOAD.since) / 1000) : 0;
  return (LOAD.step || 'Loading face engine…') + (LOAD.pct !== null ? ' ' + LOAD.pct + '%' : '') + (s >= 3 ? ' · ' + s + ' s' : '');
}
// a phone can be told to use one engine backend (tests, or a phone with a faulty GPU driver):
// localStorage 'cp-att-backend' = 'webgl' | 'webgpu' | 'wasm'; empty = Human's choice
function forcedBackend() { try { return localStorage.getItem('cp-att-backend') || ''; } catch (e) { return ''; } }

// Loads the libraries and models once per app start. Any screen may call it early (the app starts
// it in the background) and again later with its own progress callback: every caller gets the
// progress text while the one shared load runs.
export async function loadEngine(progress) {
  if (human) return human;
  if (progress) { listeners.add(progress); progress(loadText()); }
  if (!loading) {
    const tick = setInterval(() => stage(LOAD.step, LOAD.pct), 1000); // seconds counter on screen
    loading = (async () => {
      LOAD.since = now();
      let t = now();
      const lap = () => { const d = Math.round(now() - t); t = now(); return d; };
      stage('Loading face library…');
      const H = await import(BASE + 'dist/human.esm.js');
      LOAD.lib = lap();
      const cfg = Object.assign({}, CFG);
      if (forcedBackend()) cfg.backend = forcedBackend();
      const h = new H.Human(cfg);
      stage('Loading face models (first time only, about 20 MB)…');
      await h.load();
      LOAD.models = lap();
      try { arc = await h.tf.loadGraphModel(ARC_CACHE); LOAD.arcFrom = 'phone'; } catch (e) { arc = null; }
      if (!arc) {
        stage('Downloading the recognition model (first time only, 12 MB)…', 0);
        arc = await h.tf.loadGraphModel(ARC_URL, { onProgress: p => stage(LOAD.step, Math.round(p * 100)) });
        LOAD.arcFrom = 'internet';
        try { await arc.save(ARC_CACHE); } catch (e) { /* private mode: no cache */ }
      }
      LOAD.arc = lap();
      stage('Preparing the face engine for this phone (the first time can take a minute)…');
      await h.warmup();
      // the recognition model too, in the shape arcEmbed() uses (picture + mirror image), and wait
      // for the result, so the first real capture does not stop to prepare the graphics programs
      const y = h.tf.tidy(() => arc.execute(h.tf.zeros([2, 112, 112, 3])));
      await (Array.isArray(y) ? y[0] : y).data();
      h.tf.dispose(y);
      LOAD.warm = lap();
      LOAD.total = Math.round(now() - LOAD.since);
      human = h;
      stage('Face engine ready');
      listeners.clear();
      return h;
    })().catch(e => {
      const x = new Error('The face engine could not start (' + ((e && e.message) || e) + '). Check the internet connection and try again.');
      x.code = 'ENGINE';
      throw x;
    });
    loading.then(() => clearInterval(tick), () => { clearInterval(tick); loading = null; LOAD.step = ''; listeners.clear(); });
  }
  try { return await loading; } finally { if (progress) listeners.delete(progress); }
}

export function engineInfo() {
  return human ? { version: human.version, backend: human.tf && human.tf.getBackend ? human.tf.getBackend() : '', load: Object.assign({}, LOAD) } : null;
}

// Cosine similarity, same as Code.gs similarity_(): 1 = identical, 0 = unrelated.
export function similarity(a, b) {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x > 0 && y > 0 ? d / Math.sqrt(x * y) : 0;
}

function unit(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, x => x / n);
}

export function meanVec(list) {
  const m = new Array(list[0].length).fill(0);
  list.forEach(v => { const u = unit(v); for (let i = 0; i < m.length; i++) m[i] += u[i]; });
  return unit(m);
}

// Least-squares similarity transform (rotation + scale + shift) from the 5 face points to TPL.
function simT(src, dst) {
  let px = 0, py = 0, qx = 0, qy = 0;
  src.forEach((p, i) => { px += p[0]; py += p[1]; qx += dst[i][0]; qy += dst[i][1]; });
  px /= 5; py /= 5; qx /= 5; qy /= 5;
  let s = 0, a = 0, b = 0;
  src.forEach((p, i) => { const x = p[0] - px, y = p[1] - py, u = dst[i][0] - qx, v = dst[i][1] - qy; s += x * x + y * y; a += x * u + y * v; b += x * v - y * u; });
  a /= s; b /= s;
  return { a: a, b: b, tx: qx - (a * px - b * py), ty: qy - (b * px + a * py) };
}

let alignCanvas = null;
// ArcFace descriptor of one face: align, run the picture + its mirror, average, unit length.
function arcEmbed(source, mesh) {
  if (!arc || !mesh || mesh.length < 468) return null;
  const mid = (i, j) => [(mesh[i][0] + mesh[j][0]) / 2, (mesh[i][1] + mesh[j][1]) / 2];
  const t = simT([mid(33, 133), mid(362, 263), [mesh[1][0], mesh[1][1]], [mesh[61][0], mesh[61][1]], [mesh[291][0], mesh[291][1]]], TPL);
  if (!isFinite(t.a) || !isFinite(t.b)) return null;
  if (!alignCanvas) { alignCanvas = document.createElement('canvas'); alignCanvas.width = 112; alignCanvas.height = 112; }
  const g = alignCanvas.getContext('2d', { willReadFrequently: true });
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 112, 112);
  g.setTransform(t.a, t.b, -t.b, t.a, t.tx, t.ty);
  g.drawImage(source, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  const tf = human.tf;
  return tf.tidy(() => {
    const x = tf.expandDims(tf.div(tf.cast(tf.browser.fromPixels(alignCanvas), 'float32'), 255), 0);
    const b = tf.concat([x, tf.reverse(x, 2)], 0);
    let e = arc.execute(b);
    if (Array.isArray(e)) e = e[0];
    e = tf.reshape(e, [2, -1]);
    e = tf.div(e, tf.norm(e, 'euclidean', 1, true));
    return unit(tf.sum(e, 0).dataSync());
  });
}

const round4 = v => Array.from(v, x => Math.round(x * 10000) / 10000);
const avg = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const now = () => performance.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Reads the useful numbers out of one Human face result.
function info(f, W, H) {
  const m = f.mesh || [];
  let yaw = 0, eyes = null;
  if (m.length >= 468) {
    const xd = m[33][0] - m[263][0];
    const zd = (m[33][2] || 0) - (m[263][2] || 0);
    yaw = xd !== 0 ? zd / xd : 0;
    // openness of each eye: eyelid gap / height of the eye area (Human's blink measure, as distances)
    const d = (i, j) => Math.hypot(m[i][0] - m[j][0], m[i][1] - m[j][1]);
    eyes = [d(386, 374) / Math.max(1e-6, d(443, 450)), d(159, 145) / Math.max(1e-6, d(223, 230))];
  }
  const [x, y, w, h] = f.box;
  return {
    box: f.box, w: w, frac: w / Math.max(1, W), cx: (x + w / 2) / W, cy: (y + h / 2) / H,
    yaw: yaw, eyes: eyes, score: f.faceScore || f.boxScore || f.score || 0,
    real: typeof f.real === 'number' ? f.real : null, live: typeof f.live === 'number' ? f.live : null,
    emb: null, mesh: m,
  };
}

// descriptor for the biggest face of a FULL frame
function addEmb(faces, source) {
  const f = faces.slice().sort((a, b) => b.w - a.w)[0];
  if (f) { const e = arcEmbed(source, f.mesh); f.emb = e && e.length === DIM ? e : null; }
  return faces;
}

// For tests and diagnostics: analyse a still picture.
export async function analyzeImage(img) {
  const h = await loadEngine();
  const r = await h.detect(img, FULL);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  return (r.face || []).map(f => { const x = info(f, W, H); const e = arcEmbed(img, f.mesh); x.emb = e && e.length === DIM ? e : null; return x; });
}

// ---------------------------------------------------------------- camera
export async function openCamera(video, facing) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw camErr('NOSUPPORT');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing || 'user', width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (e) {
    throw camErr(e && e.name);
  }
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  await new Promise((res, rej) => {
    if (video.readyState >= 2) return res();
    video.onloadeddata = () => res();
    setTimeout(() => rej(camErr('TIMEOUT')), 10000);
  });
  await video.play().catch(() => {});
  return stream;
}

export function stopCamera(video) {
  const s = video && video.srcObject;
  if (s && s.getTracks) s.getTracks().forEach(t => t.stop());
  if (video) video.srcObject = null;
}

function camErr(name) {
  const msg = {
    NotAllowedError: 'Camera permission was refused. Allow the camera for this app in the browser settings (lock icon → Permissions → Camera).',
    SecurityError: 'Camera needs a secure (https) page.',
    NotFoundError: 'No camera found on this device.',
    NotReadableError: 'The camera is being used by another app. Close it and try again.',
    OverconstrainedError: 'This camera mode is not available.',
    NOSUPPORT: 'This browser cannot use the camera. Use Google Chrome on Android.',
    TIMEOUT: 'The camera did not start. Close other camera apps and try again.',
  }[name] || ('Camera error: ' + name);
  const e = new Error(msg);
  e.code = 'CAMERA';
  return e;
}

// Crops the face into a 240 x 240 JPEG for the ID photo (kept encrypted on the server).
export function cropPhoto(video, box) {
  const [x, y, w, h] = box;
  const side = Math.max(w, h) * 1.7;
  const cx = x + w / 2, cy = y + h / 2 - h * 0.05;
  const c = document.createElement('canvas');
  c.width = 240; c.height = 240;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 240, 240);
  g.drawImage(video, cx - side / 2, cy - side / 2, side, side, 0, 0, 240, 240);
  let q = 0.82, url = c.toDataURL('image/jpeg', q);
  while (url.length * 0.75 > 33000 && q > 0.4) { q -= 0.12; url = c.toDataURL('image/jpeg', q); }
  return url;
}

// ---------------------------------------------------------------- frame loop helper
class FrameSource {
  constructor(video, canvas, mirror) { this.video = video; this.canvas = canvas; this.mirror = mirror; this.stopped = false; }
  // mode: false = LIGHT, true = FULL (with descriptor), 'eyes' = EYES (blink)
  async frame(mode) {
    if (this.stopped) throw stopErr();
    const full = mode === true;
    // next camera frame; the timer keeps the loop going if the browser pauses frame callbacks
    await new Promise(r => {
      let done = false;
      const fin = () => { if (!done) { done = true; r(); } };
      if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(fin); else requestAnimationFrame(fin);
      setTimeout(fin, 150);
    });
    if (this.stopped) throw stopErr();
    const W = this.video.videoWidth, H = this.video.videoHeight;
    const d0 = now();
    const res = await human.detect(this.video, full ? FULL : mode === 'eyes' ? EYES : LIGHT);
    STATS.det = Math.round(now() - d0);
    if (this.stopped) throw stopErr();
    const faces = (res.face || []).filter(f => (f.faceScore || f.boxScore || 0) > 0.4).map(f => info(f, W, H));
    if (full) { const a0 = now(); addEmb(faces, this.video); STATS.arcMs = Math.round(now() - a0); }
    this.draw(faces, W, H);
    STATS.frames++; STATS.faces = faces.length; STATS.ms = Math.round(now() - this.lastT || 0); this.lastT = now();
    if (faces[0]) { STATS.yaw = +faces[0].yaw.toFixed(2); STATS.real = faces[0].real; STATS.live = faces[0].live; STATS.emb = !!faces[0].emb; }
    return { faces: faces, W: W, H: H, t: now() };
  }
  draw(faces, W, H, color) {
    const c = this.canvas;
    if (!c) return;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    g.lineWidth = Math.max(3, W / 160);
    faces.forEach(f => {
      const [x, y, w, h] = f.box;
      const k = Math.min(w, h) * 0.22;
      g.strokeStyle = color || this.color || 'rgba(255,255,255,.9)';
      g.beginPath();
      [[x, y + k, x, y, x + k, y], [x + w - k, y, x + w, y, x + w, y + k], [x + w, y + h - k, x + w, y + h, x + w - k, y + h], [x + k, y + h, x, y + h, x, y + h - k]]
        .forEach(p => { g.moveTo(p[0], p[1]); g.lineTo(p[2], p[3]); g.lineTo(p[4], p[5]); });
      g.stroke();
    });
  }
  stop() { this.stopped = true; }
}
function stopErr() { const e = new Error('stopped'); e.code = 'STOPPED'; return e; }

// Opens the camera and loads the engine at the same time, so the picture shows while the
// engine is still getting ready (onCamera), with the loading text through onLoad.
// A screen closed while this runs gets STOPPED and the camera is switched off again; closing
// (or switching camera) does not wait for a slow first-time engine load, which carries on.
async function startBoth(o) {
  const halt = new Promise((_, rej) => { o.halt = () => rej(stopErr()); }); // stop() rejects it
  halt.catch(() => {});
  const eng = loadEngine(o.onLoad);
  eng.catch(() => {}); // reported below, after the camera
  try {
    await openCamera(o.video, o.facing); // not interrupted: a stream that opens late would stay on
    if (o.closed) throw stopErr();
    if (o.onCamera) o.onCamera();
    await Promise.race([eng, halt]);
    if (o.closed) throw stopErr();
  } catch (e) {
    stopCamera(o.video);
    throw e;
  } finally {
    o.halt = null;
  }
  o.src = new FrameSource(o.video, o.canvas, o.facing === 'user');
}

// ---------------------------------------------------------------- blink
// A blink = the eyes close well below this person's OWN open-eye level, then open again.
// Openness comes from EYES frames: the eye model follows the eyelids, the face mesh alone hardly
// moves when the eyes close. Measured 17 Dec 2026 on Human's sample photos (same person):
//   face mesh only   eyes open 0.32-0.42   tightly shut 0.19 / 0.25   a wink 0.36 / 0.36 (no change)
//   with eye model   eyes open 0.37-0.50   tightly shut 0.05 / 0.15   a wink 0.31 / 0.17
// The old test (below 0.20, or 60% of the level) missed most real blinks.
// With the head turned, Human refines only the nearer eye, so one eye far down also counts.
const BLINK = { warm: 3, keep: 12, level: 0.7, closeAvg: 0.6, closeOne: 0.45, reopen: 0.75 };
export class BlinkWatch {
  constructor() { this.hist = [[], []]; this.closed = false; this.rel = null; }
  // eyes = [left, right] openness of one EYES frame. Returns true when a whole blink was seen.
  push(eyes) {
    if (!eyes || !isFinite(eyes[0]) || !isFinite(eyes[1])) return false;
    const ref = this.hist.map(a => pick(a, BLINK.level));
    if (this.hist[0].length < BLINK.warm || !(ref[0] > 0.01) || !(ref[1] > 0.01)) { this.keep(eyes); return false; }
    const rel = [eyes[0] / ref[0], eyes[1] / ref[1]];
    this.rel = (rel[0] + rel[1]) / 2;
    if (!this.closed) {
      if (this.rel < BLINK.closeAvg || Math.min(rel[0], rel[1]) < BLINK.closeOne) this.closed = true;
      else this.keep(eyes);
      return false;
    }
    return this.rel > BLINK.reopen;
  }
  keep(eyes) { this.hist.forEach((a, i) => { a.push(eyes[i]); if (a.length > BLINK.keep) a.shift(); }); }
}
// value at fraction p of the sorted list (0.7 = a typical open-eye frame, not the widest)
function pick(a, p) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; }

const MSG = {
  noface: ['Look at the camera', 'கேமராவைப் பாருங்கள்'],
  many: ['One person at a time', 'ஒருவர் மட்டும் நில்லுங்கள்'],
  closer: ['Come a little closer', 'சற்று அருகில் வாருங்கள்'],
  centre: ['Keep your face in the circle', 'முகத்தை வட்டத்திற்குள் வையுங்கள்'],
  front: ['Look straight at the camera', 'நேராக கேமராவைப் பாருங்கள்'],
  hold: ['Hold still…', 'அசையாமல் இருங்கள்…'],
  blink: ['Blink your eyes slowly', 'கண்களை மெதுவாக சிமிட்டுங்கள்'],
  turn: ['Turn your head a little to one side, then back', 'தலையை சற்று ஒரு பக்கம் திருப்பி, மீண்டும் நேராகப் பாருங்கள்'],
  back: ['Now look straight again', 'இப்போது மீண்டும் நேராகப் பாருங்கள்'],
  checking: ['Checking…', 'சரிபார்க்கிறது…'],
  left: ['Turn your head slightly to one side', 'தலையை சற்று ஒரு பக்கம் திருப்புங்கள்'],
  other: ['Now slightly to the OTHER side', 'இப்போது மறு பக்கம் சற்று திருப்புங்கள்'],
};

// One person, big enough, inside the circle. Returns [face] or [null, messageKey].
function pickFace(fr) {
  if (!fr.faces.length) return [null, 'noface'];
  if (fr.faces.length > 1) {
    const big = fr.faces.slice().sort((a, b) => b.w - a.w);
    if (big[1].w > big[0].w * 0.55) return [null, 'many'];
  }
  const f = fr.faces.slice().sort((a, b) => b.w - a.w)[0];
  if (f.w < T.minFacePx || f.frac < T.minFaceFrac) return [null, 'closer'];
  if (Math.abs(f.cx - 0.5) > 0.24 || Math.abs(f.cy - 0.48) > 0.28) return [null, 'centre'];
  return [f, null];
}

// =====================================================================
//  ATTENDANCE SCANNER: waits for a face, runs one liveness-checked attempt,
//  returns { embedding, liveness } for the server.  rules come from the server.
// =====================================================================
export class Scanner {
  constructor(video, canvas, opts) {
    this.video = video; this.canvas = canvas;
    this.rules = opts.rules || { challenge: 'blink', antispoofMin: 0.6, livenessMin: 0.6 };
    this.onPrompt = opts.onPrompt || (() => {});
    this.onLoad = opts.onLoad || null;     // loading text while the engine gets ready
    this.onCamera = opts.onCamera || null; // the camera picture is showing
    this.facing = opts.facing || 'user'; // 'environment' = back camera, the supervisor points the phone at the worker
    this.src = null;
    this.closed = false;
    this.halt = null;
    this.busy = false;
    this.lastEmb = null; // face of the last completed scan (waitForClear)
  }

  async start() { await startBoth(this); }

  stop() {
    this.closed = true;
    if (this.halt) this.halt();
    if (this.src) this.src.stop();
    stopCamera(this.video);
  }

  prompt(key, extra) { const m = MSG[key] || [key, '']; this.onPrompt({ key: key, en: m[0], ta: m[1], extra: extra || null }); }

  // Resolves when a person has stood in front of the camera for a moment.
  async waitForPerson() {
    let since = 0;
    for (;;) {
      const fr = await this.src.frame(false);
      const [f, why] = pickFace(fr);
      if (!f) { since = 0; this.prompt(why === 'noface' ? 'noface' : why); continue; }
      if (Math.abs(f.yaw) > T.frontYaw) { since = 0; this.prompt('front'); continue; }
      if (!since) since = fr.t;
      this.prompt('hold');
      if (fr.t - since > 250) return f;
    }
  }

  // Waits until the face has left, or a DIFFERENT person is in front (a queue, with the
  // supervisor moving the phone to the next worker), or a few seconds passed, so one
  // person is not scanned twice in a row.
  async waitForClear(maxMs) {
    const t0 = now();
    let gone = 0, n = 0;
    while (now() - t0 < (maxMs || 6000)) {
      const full = !!this.lastEmb && n++ % 3 === 2; // every third frame: whose face is it?
      const fr = await this.src.frame(full);
      if (!fr.faces.length) { if (!gone) gone = fr.t; if (fr.t - gone > 700) return; continue; }
      gone = 0;
      if (full) {
        const [f] = pickFace(fr);
        // different people score below 0.35 (calibration: p99 0.30); the same person in the same minute far above
        if (f && f.emb && similarity(this.lastEmb, f.emb) < 0.35) return;
      }
    }
  }

  // One full attempt. Throws {code:'RETRY', key} for "try again" situations.
  async attempt() {
    const R = this.rules;
    const t0 = now();
    const embs = [], reals = [], lives = [];
    let last = null, lostAt = 0;
    const timeLeft = () => T.attemptMs - (now() - t0);
    const track = (fr) => {
      const [f, why] = pickFace(fr);
      if (!f) {
        if (why === 'many') throw retry('many');
        if (!lostAt) lostAt = fr.t;
        if (fr.t - lostAt > 700) throw retry('noface');
        return null;
      }
      lostAt = 0;
      if (last && (Math.abs(f.cx - last.cx) > T.maxJump || Math.abs(f.cy - last.cy) > T.maxJump || f.w / last.w > 1.6 || f.w / last.w < 0.6)) throw retry('centre');
      last = f;
      return f;
    };
    // A: two straight-on frames with descriptor + anti-spoof + liveness
    this.prompt('hold');
    while (embs.length < 2) {
      if (timeLeft() < 0) throw retry('front');
      const fr = await this.src.frame(true);
      const f = track(fr);
      if (!f) continue;
      if (Math.abs(f.yaw) > T.frontYaw) { this.prompt('front'); continue; }
      if (f.emb && f.real !== null && f.live !== null) { embs.push(f.emb); reals.push(f.real); lives.push(f.live); }
    }
    // quick fail on obvious photos / screens before asking for a blink
    if (avg(reals) < R.antispoofMin * 0.6) throw retry('spoof', { real: avg(reals) });
    // B: challenge
    let ch = R.challenge;
    if (ch === 'random') ch = Math.random() < 0.5 ? 'blink' : 'turn';
    if (ch === 'both') ch = 'blink+turn';
    const need = ch === 'off' ? [] : ch.split('+');
    const done = [];
    for (const c of need) {
      this.prompt(c);
      const c0 = now();
      const bw = new BlinkWatch();
      let turned = false, away = false;
      for (;;) {
        if (now() - c0 > T.challengeMs) throw retry(c === 'blink' ? 'noblink' : 'noturn');
        const fr = await this.src.frame(c === 'blink' ? 'eyes' : false);
        const f = track(fr);
        if (!f) continue;
        if (c === 'blink') {
          // eyes are read only while the face looks roughly at the camera
          if (Math.abs(f.yaw) > T.blinkYaw) { if (!away) { away = true; this.prompt('front'); } continue; }
          if (away) { away = false; this.prompt('blink'); }
          const seen = bw.push(f.eyes);
          STATS.eye = bw.rel === null ? null : round2(bw.rel);
          if (seen) break;
        } else {
          if (!turned && Math.abs(f.yaw) > T.turnYaw) { turned = true; this.prompt('back'); }
          else if (turned && Math.abs(f.yaw) < T.frontYaw) break;
        }
      }
      done.push(c);
    }
    // C: one more straight-on frame after the challenge (same face?)
    this.prompt('checking');
    let after = null;
    const a0 = now();
    while (!after) {
      if (now() - a0 > T.afterMs) throw retry('front');
      const fr = await this.src.frame(true);
      const f = track(fr);
      if (!f || Math.abs(f.yaw) > T.frontYaw || !f.emb) continue;
      after = f;
    }
    reals.push(after.real); lives.push(after.live);
    const consistency = similarity(meanVec(embs), after.emb);
    if (consistency < 0.5) throw retry('changed');
    const embedding = meanVec(embs.concat([after.emb]));
    const L = { real: round2(avg(reals)), live: round2(avg(lives)), challenge: need.length ? done.join('+') : 'none', passed: need.length > 0 && done.length === need.length, consistency: round2(consistency), frames: embs.length + 1 };
    if (L.real < R.antispoofMin) throw retry('spoof', L);
    if (L.live < R.livenessMin) throw retry('notlive', L);
    this.lastEmb = embedding;
    return { embedding: round4(embedding), liveness: L, ms: Math.round(now() - t0) };
  }
}

function retry(key, data) { const e = new Error(key); e.code = 'RETRY'; e.key = key; e.data = data || null; return e; }
function round2(x) { return Math.round(x * 100) / 100; }

// =====================================================================
//  FACE REGISTRATION (admin phone). Collects 3 straight + 2 side + 1 straight
//  descriptors, checks liveness, takes the ID photo. Calls onStep for the UI.
// =====================================================================
export class Enroller {
  constructor(video, canvas, opts) {
    this.video = video; this.canvas = canvas;
    this.rules = opts.rules || { challenge: 'blink', antispoofMin: 0.6, livenessMin: 0.6 };
    this.onStep = opts.onStep || (() => {});
    this.onLoad = opts.onLoad || null;
    this.onCamera = opts.onCamera || null;
    this.facing = opts.facing || 'user';
    this.src = null;
    this.closed = false;
    this.halt = null;
    this.skipSides = false;
  }

  async start() { await startBoth(this); }

  stop() { this.closed = true; if (this.halt) this.halt(); if (this.src) this.src.stop(); stopCamera(this.video); }

  step(key, n, total) { const m = MSG[key] || [key, '']; this.onStep({ key: key, en: m[0], ta: m[1], n: n, total: total }); }

  async run() {
    const R = this.rules;
    const out = [], reals = [], lives = [];
    let photo = null, bestFront = 0, lastAt = 0, last = null;
    const TOTAL = 6;
    // waits for a frame that passes want(); returns null if stopAt() becomes true first
    const grab = async (want, key, stopAt) => {
      let hint = key;
      for (;;) {
        if (stopAt && stopAt()) return null;
        this.step(hint, out.length, TOTAL);
        const fr = await this.src.frame(true);
        const [f, why] = pickFace(fr);
        hint = key;
        if (!f) { hint = why; STATS.why = why; continue; }
        if (!f.emb || f.real === null) { STATS.why = 'no descriptor'; continue; }
        if (!want(f)) { STATS.why = 'angle ' + f.yaw.toFixed(2); continue; }
        if (fr.t - lastAt < 350) { STATS.why = 'spacing'; continue; }
        if (last && similarity(last.emb, f.emb) < 0.25) { hint = 'many'; STATS.why = 'different face'; continue; }
        STATS.why = 'captured';
        lastAt = fr.t;
        last = f;
        out.push(f.emb); reals.push(f.real); lives.push(f.live);
        if (Math.abs(f.yaw) < T.frontYaw && f.score >= bestFront) { bestFront = f.score; photo = cropPhoto(this.video, f.box); }
        return f;
      }
    };
    const front = f => Math.abs(f.yaw) < T.frontYaw;
    for (let i = 0; i < 3; i++) await grab(front, 'front');
    // live person: blink once (unless the admin switched challenges off)
    if (R.challenge !== 'off') {
      this.step('blink', out.length, TOTAL);
      const bw = new BlinkWatch();
      const t0 = now();
      for (;;) {
        if (now() - t0 > 15000) throw retry('noblink');
        const fr = await this.src.frame('eyes');
        const [f] = pickFace(fr);
        if (!f || Math.abs(f.yaw) > T.blinkYaw) continue;
        const seen = bw.push(f.eyes);
        STATS.eye = bw.rel === null ? null : round2(bw.rel);
        if (seen) break;
      }
    }
    // side views make recognition work when people do not stand perfectly straight
    let sideSign = 0;
    const tSide = now();
    const side = f => Math.abs(f.yaw) > T.frontYaw + 0.03 && Math.abs(f.yaw) < T.sideMax && (sideSign === 0 || Math.sign(f.yaw) !== sideSign);
    const giveUp = () => this.skipSides || now() - tSide > T.sideMs;
    for (let i = 0; i < 2; i++) {
      const f = await grab(side, i === 0 ? 'left' : 'other', giveUp);
      if (!f) break;
      sideSign = Math.sign(f.yaw);
    }
    await grab(front, 'front');
    const minSelf = Math.min.apply(null, out.map((v, i) => similarity(v, meanVec(out.filter((_, j) => j !== i)))));
    const real = avg(reals), live = avg(lives);
    return { templates: out.map(round4), photo: photo, real: round2(real), live: round2(live), consistency: round2(minSelf), ok: real >= R.antispoofMin && live >= R.livenessMin };
  }

}

// =====================================================================
//  TEST SCAN for the admin: one liveness-checked capture, nothing recorded.
// =====================================================================
export async function testCapture(video, canvas, rules, onPrompt, facing) {
  const s = new Scanner(video, canvas, { rules: rules, onPrompt: onPrompt, facing: facing });
  await s.start();
  try {
    await s.waitForPerson();
    return await s.attempt();
  } finally {
    s.stop();
  }
}

export const MESSAGES = MSG;
export { sleep };
