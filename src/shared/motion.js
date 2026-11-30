/**
 * Calibrated Animation Bank engine for Nuk'web (Vanilla ESM + WAAPI + WebGL).
 * Implements motion-patterns.md curves, spring physics, sequential micro-interactions,
 * reactive reduced-motion safety, and DPR-clamped WebGL shader components.
 */

export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';

export const SPRING_REORDER = Object.freeze({ stiffness: 320, damping: 30, mass: 1 });
export const SPRING_GOOEY = Object.freeze({ stiffness: 200, damping: 28, mass: 1 });
export const SPRING_POP = Object.freeze({ stiffness: 520, damping: 30, mass: 1 });
export const SPRING_SETTLE = Object.freeze({ stiffness: 320, damping: 36, mass: 1 });
export const SPRING_MORPH = Object.freeze({ duration: 0.5, bounce: 0.16 });
export const SPRING_EXPAND = Object.freeze({ duration: 0.62, bounce: 0.2 });
export const SPRING_DURATION = Object.freeze({ visualDuration: 0.35, bounce: 0.18 });
export const INSTANT = Object.freeze({ duration: 0 });

const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';
const ACTIVE_TRACKS = new WeakMap();
const SPRING_CACHE = new Map();

export function isReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_QUERY).matches
  );
}

/**
 * Subscribe to live OS/browser prefers-reduced-motion changes.
 */
export function onReducedMotionChange(listener) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function' || !listener) {
    return () => {};
  }
  const mq = window.matchMedia(REDUCED_QUERY);
  const handler = () => listener(mq.matches);
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }
  if (typeof mq.addListener === 'function') {
    mq.addListener(handler);
    return () => mq.removeListener(handler);
  }
  return () => {};
}

function resolveSpringPhysics(spring = SPRING_REORDER) {
  if (typeof spring.visualDuration === 'number' || typeof spring.duration === 'number') {
    const dur = Math.max(0.18, spring.visualDuration ?? spring.duration ?? 0.35);
    const bounce = Math.max(-0.4, Math.min(0.6, spring.bounce ?? 0.18));
    const zeta = Math.max(0.25, Math.min(1, 1 - bounce));
    const w0 = (2 * Math.PI) / dur;
    return { w0, zeta, durationSec: Math.min(0.68, dur) };
  }
  const stiffness = spring.stiffness ?? 320;
  const damping = spring.damping ?? 30;
  const mass = spring.mass ?? 1;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  const durationSec = Math.min(0.62, Math.max(0.2, 4.2 / Math.max(1, zeta * w0)));
  return { w0, zeta, durationSec };
}

/**
 * Solves an underdamped/critically damped harmonic spring into a WAAPI CSS linear() easing curve.
 */
function buildSpringLinear(spring = SPRING_REORDER, steps = 48) {
  const { w0, zeta, durationSec } = resolveSpringPhysics(spring);
  const points = [];

  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * durationSec;
    let x;
    if (zeta < 1) {
      const wd = w0 * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-zeta * w0 * t);
      x = 1 - decay * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
    } else {
      const decay = Math.exp(-w0 * t);
      x = 1 - decay * (1 + w0 * t);
    }
    if (i === steps) x = 1;
    points.push(Number(x.toFixed(4)));
  }

  return {
    easing: `linear(${points.join(', ')})`,
    duration: Math.round(durationSec * 1000)
  };
}

export function getSpringSpec(spring = SPRING_REORDER) {
  const key = JSON.stringify(spring);
  if (!SPRING_CACHE.has(key)) {
    SPRING_CACHE.set(key, buildSpringLinear(spring));
  }
  return SPRING_CACHE.get(key);
}

/**
 * Runs a single-channel WAAPI animation per element, cancelling stale animations
 * on the same channel and committing styles safely when finished to avoid leaks.
 */
function runTrack(el, channel, keyframes, options, { commitStyles = false, finalStyles = null } = {}) {
  if (!el || typeof el.animate !== 'function') return null;

  let channels = ACTIVE_TRACKS.get(el);
  if (!channels) {
    channels = new Map();
    ACTIVE_TRACKS.set(el, channels);
  }
  const prev = channels.get(channel);
  if (prev) {
    try { prev.cancel(); } catch {}
    channels.delete(channel);
  }

  if (isReducedMotion()) {
    if (finalStyles) Object.assign(el.style, finalStyles);
    return null;
  }

  const anim = el.animate(keyframes, options);
  channels.set(channel, anim);
  anim.onfinish = () => {
    if (channels.get(channel) === anim) channels.delete(channel);
    if (commitStyles && options.fill === 'forwards') {
      if (finalStyles) {
        Object.assign(el.style, finalStyles);
      } else {
        try {
          if (el.isConnected && el.getClientRects().length > 0) anim.commitStyles();
        } catch {}
      }
      try { anim.cancel(); } catch {}
    }
  };
  anim.oncancel = () => {
    if (channels.get(channel) === anim) channels.delete(channel);
  };
  return anim;
}

export function springAnimate(el, keyframes, spring = SPRING_REORDER, channel = 'spring') {
  if (!el || typeof el.animate !== 'function') return null;
  const lastFrame = Array.isArray(keyframes) ? keyframes[keyframes.length - 1] : null;
  if (isReducedMotion()) {
    if (lastFrame) {
      if ('transform' in lastFrame) el.style.transform = lastFrame.transform;
      if ('opacity' in lastFrame) el.style.opacity = String(lastFrame.opacity);
    }
    return null;
  }
  const spec = getSpringSpec(spring);
  return runTrack(
    el,
    channel,
    keyframes,
    { duration: spec.duration, easing: spec.easing, fill: 'forwards' },
    { commitStyles: true, finalStyles: lastFrame || null }
  );
}

export function popElement(el, scaleFrom = 0.86, channel = 'pop') {
  if (!el || typeof el.animate !== 'function' || isReducedMotion()) return;
  const spec = getSpringSpec(SPRING_POP);
  runTrack(
    el,
    channel,
    [
      { opacity: 0.72, transform: `scale(${scaleFrom})` },
      { opacity: 1, transform: 'scale(1)' }
    ],
    { duration: spec.duration, easing: spec.easing }
  );
}

/**
 * Smooth directional slide + fade for view or tab panels (SPRING_SETTLE).
 */
export function slideView(el, direction = 1) {
  if (!el || typeof el.animate !== 'function') return;
  if (isReducedMotion()) {
    el.style.opacity = '1';
    el.style.transform = 'none';
    return;
  }
  const spec = getSpringSpec(SPRING_SETTLE);
  const xOffset = direction * 14;
  runTrack(
    el,
    'view-slide',
    [
      { opacity: 0, transform: `translateX(${xOffset}px)` },
      { opacity: 1, transform: 'translateX(0px)' }
    ],
    { duration: Math.min(280, spec.duration), easing: EASE_OUT }
  );
}

/**
 * Staggered card/row reveal using Animation Bank EASE_OUT deceleration.
 */
export function staggerReveal(elements, { y = 8, duration = 220, staggerMs = 36, baseDelayMs = 0 } = {}) {
  const list = Array.from(elements || []).filter(Boolean);
  if (!list.length) return;
  if (isReducedMotion()) {
    list.forEach((node) => {
      node.style.opacity = '1';
      node.style.transform = 'none';
    });
    return;
  }
  list.forEach((node, idx) => {
    runTrack(
      node,
      'reveal',
      [
        { opacity: 0, transform: `translateY(${y}px)` },
        { opacity: 1, transform: 'translateY(0)' }
      ],
      {
        duration,
        delay: baseDelayMs + idx * staggerMs,
        easing: EASE_OUT,
        fill: 'backwards'
      }
    );
  });
}

/**
 * Tactile spring press/release physics for interactive buttons and pills.
 */
export function attachPressSpring(el, { pressScale = 0.965, spring = SPRING_POP } = {}) {
  if (!el || el.dataset.pressSpringBound === '1') return () => {};
  el.dataset.pressSpringBound = '1';

  let pressed = false;
  const spec = getSpringSpec(spring);

  const press = () => {
    if (pressed || el.disabled || isReducedMotion()) return;
    pressed = true;
    runTrack(
      el,
      'press',
      [{ transform: 'scale(1)' }, { transform: `scale(${pressScale})` }],
      { duration: 95, easing: EASE_OUT, fill: 'forwards' }
    );
  };

  const release = () => {
    if (!pressed) return;
    pressed = false;
    if (isReducedMotion()) {
      el.style.transform = '';
      return;
    }
    runTrack(
      el,
      'press',
      [{ transform: `scale(${pressScale})` }, { transform: 'scale(1)' }],
      { duration: spec.duration, easing: spec.easing, fill: 'forwards' },
      { commitStyles: true, finalStyles: { transform: '' } }
    );
  };

  const onKeyDown = (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) press();
  };
  const onKeyUp = (e) => {
    if (e.key === 'Enter' || e.key === ' ') release();
  };

  el.addEventListener('pointerdown', press, { passive: true });
  el.addEventListener('pointerup', release, { passive: true });
  el.addEventListener('pointercancel', release, { passive: true });
  el.addEventListener('pointerleave', release, { passive: true });
  el.addEventListener('keydown', onKeyDown);
  el.addEventListener('keyup', onKeyUp);
  el.addEventListener('blur', release, { passive: true });

  return () => {
    delete el.dataset.pressSpringBound;
    el.removeEventListener('pointerdown', press);
    el.removeEventListener('pointerup', release);
    el.removeEventListener('pointercancel', release);
    el.removeEventListener('pointerleave', release);
    el.removeEventListener('keydown', onKeyDown);
    el.removeEventListener('keyup', onKeyUp);
    el.removeEventListener('blur', release);
  };
}

const MODE_OFFSET_MAP = {
  tab: '0px',
  window: 'calc(100% + 4px)',
  screen: 'calc(200% + 8px)'
};

/**
 * Elastic segmented glider slide across capture modes using SPRING_REORDER physics.
 */
export function animateSegmentedGlider(gliderEl, fromMode, toMode, activeBtn = null) {
  if (!gliderEl) return;
  const toVal = MODE_OFFSET_MAP[toMode] || MODE_OFFSET_MAP.tab;
  const fromVal = MODE_OFFSET_MAP[fromMode] || MODE_OFFSET_MAP.tab;

  if (fromMode === null || fromMode === toMode || isReducedMotion()) {
    gliderEl.style.transform = `translateX(${toVal})`;
    return;
  }

  springAnimate(
    gliderEl,
    [{ transform: `translateX(${fromVal})` }, { transform: `translateX(${toVal})` }],
    SPRING_REORDER,
    'glider-slide'
  );

  const iconEl = activeBtn?.querySelector('svg');
  if (iconEl) popElement(iconEl, 0.78, 'seg-icon');
}

/**
 * Horizontal error nudge + reveal matching Animation Bank error-feedback patterns.
 */
export function shakeError(el) {
  if (!el || typeof el.animate !== 'function' || isReducedMotion()) return;
  runTrack(
    el,
    'error-shake',
    [
      { opacity: 0.75, transform: 'translateX(0px)' },
      { opacity: 1, transform: 'translateX(-6px)' },
      { transform: 'translateX(6px)' },
      { transform: 'translateX(-4px)' },
      { transform: 'translateX(3px)' },
      { opacity: 1, transform: 'translateX(0px)' }
    ],
    { duration: 320, easing: EASE_OUT }
  );
}

/**
 * SVG stroke draw-in with optional arrival delay (Rare UI toast/task-list checkmark pattern).
 */
export function drawSvgStroke(pathEl, delayMs = 140, duration = 240) {
  if (!pathEl) return;
  let length = 24;
  try {
    if (typeof pathEl.getTotalLength === 'function') {
      length = Math.max(8, Math.ceil(pathEl.getTotalLength()));
    }
  } catch {}
  pathEl.style.strokeDasharray = `${length}`;
  if (isReducedMotion()) {
    pathEl.style.strokeDashoffset = '0';
    return;
  }
  pathEl.style.strokeDashoffset = `${length}`;
  runTrack(
    pathEl,
    'stroke-draw',
    [{ strokeDashoffset: length }, { strokeDashoffset: 0 }],
    { duration, delay: delayMs, easing: EASE_OUT, fill: 'forwards' },
    { commitStyles: true, finalStyles: { strokeDashoffset: '0' } }
  );
}

/**
 * Subtle text/hint cross-nudge when settings selections change.
 */
export function crossFadeHint(el) {
  if (!el || typeof el.animate !== 'function' || isReducedMotion()) return;
  runTrack(
    el,
    'hint-fade',
    [
      { opacity: 0.35, transform: 'translateY(3px)' },
      { opacity: 1, transform: 'translateY(0px)' }
    ],
    { duration: 190, easing: EASE_OUT }
  );
}

export function emitRipple(hostEl) {
  if (!hostEl || isReducedMotion()) return;
  const ring = document.createElement('span');
  ring.className = 'fx-pulse-ring';
  hostEl.appendChild(ring);
  const anim = ring.animate(
    [
      { opacity: 0.78, transform: 'scale(0.84)' },
      { opacity: 0, transform: 'scale(1.38)' }
    ],
    { duration: 340, easing: EASE_OUT }
  );
  anim.onfinish = () => ring.remove();
}

/**
 * Eased odometer timer ("00:00") with sliding digit wheels and multi-stop edge masks.
 */
export class OdometerTimer {
  constructor(container) {
    this.container = container;
    this.slots = [];
    this.lastText = '';
    this._build('00:00');
  }

  _build(initialText) {
    if (!this.container) return;
    this.container.classList.add('odo-root');
    this.container.replaceChildren();
    this.slots = [];

    for (const ch of initialText) {
      if (ch === ':') {
        const sep = document.createElement('span');
        sep.className = 'odo-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = ':';
        this.container.appendChild(sep);
        this.slots.push({ type: 'sep', value: ':' });
        continue;
      }

      const windowEl = document.createElement('span');
      windowEl.className = 'odo-digit-window';
      windowEl.setAttribute('aria-hidden', 'true');
      const stack = document.createElement('span');
      stack.className = 'odo-digit-stack';
      for (let d = 0; d <= 9; d++) {
        const digitEl = document.createElement('span');
        digitEl.className = 'odo-digit';
        digitEl.textContent = String(d);
        stack.appendChild(digitEl);
      }
      windowEl.appendChild(stack);
      this.container.appendChild(windowEl);
      const val = Number(ch) || 0;
      stack.style.transform = `translateY(-${val * 10}%)`;
      this.slots.push({ type: 'digit', stack, value: val });
    }
    this.container.dataset.time = initialText;
    this.container.setAttribute('aria-label', initialText);
    this.lastText = initialText;
  }

  setText(text) {
    if (!this.container || !text) return;
    if (text.length !== this.lastText.length || text.indexOf(':') !== this.lastText.indexOf(':')) {
      this._build(text);
      return;
    }
    if (text === this.lastText) return;

    this.container.dataset.time = text;
    this.container.setAttribute('aria-label', text);

    const spring = getSpringSpec(SPRING_SETTLE);
    const reduced = isReducedMotion();

    for (let i = 0; i < text.length; i++) {
      const slot = this.slots[i];
      if (!slot || slot.type !== 'digit') continue;
      const nextVal = Number(text[i]);
      if (!Number.isFinite(nextVal) || nextVal === slot.value) continue;

      const prevY = -slot.value * 10;
      const nextY = -nextVal * 10;
      slot.value = nextVal;

      if (reduced) {
        runTrack(slot.stack, 'odo-digit', [], { duration: 0 }, { finalStyles: { transform: `translateY(${nextY}%)` } });
        slot.stack.style.transform = `translateY(${nextY}%)`;
      } else {
        runTrack(
          slot.stack,
          'odo-digit',
          [{ transform: `translateY(${prevY}%)` }, { transform: `translateY(${nextY}%)` }],
          { duration: spring.duration, easing: spring.easing, fill: 'forwards' },
          { commitStyles: true, finalStyles: { transform: `translateY(${nextY}%)` } }
        );
      }
    }
    this.lastText = text;
  }
}

/**
 * Animated WebGL FBM Fluid Orb indicator (3-octave value noise, DPR <= 2,
 * reactive reduced-motion static fallback that cancels rAF cleanly).
 */
export function mountFluidOrb(canvas) {
  if (!canvas) {
    return { setState() {}, getFrameCount: () => 0, isAnimating: () => false, destroy() {} };
  }

  const gl =
    canvas.getContext('webgl2', { alpha: true, antialias: true }) ||
    canvas.getContext('webgl', { alpha: true, antialias: true });
  if (!gl) {
    return { setState() {}, getFrameCount: () => 0, isAnimating: () => false, destroy() {} };
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const logical = 24;
  canvas.width = Math.round(logical * dpr);
  canvas.height = Math.round(logical * dpr);
  gl.viewport(0, 0, canvas.width, canvas.height);

  const vsSrc = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }`;
  const fsSrc = `
    precision mediump float;
    varying vec2 vUv;
    uniform float uTime;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    uniform float uPulse;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }
    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
        f.y
      );
    }
    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 3; i++) {
        v += a * noise(p);
        p = p * 2.05 + vec2(1.7, 9.2);
        a *= 0.5;
      }
      return v;
    }
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float r = length(p);
      float mask = smoothstep(0.96, 0.80, r);
      if (mask <= 0.001) discard;

      float angle = atan(p.y, p.x);
      vec2 q = vec2(fbm(p * 1.9 + uTime * 0.35), fbm(p * 1.9 - uTime * 0.28 + 3.1));
      float band = fbm(p * 2.3 + q * 1.6 + vec2(cos(angle) * 0.25, uTime * 0.22));
      vec3 base = mix(uColorA, uColorB, clamp(band * 1.35 - 0.15, 0.0, 1.0));
      float spec = pow(max(0.0, 1.0 - length(p - vec2(-0.34, 0.36))), 4.0) * 0.45;
      float rim = smoothstep(0.45, 0.92, r) * (0.28 + 0.18 * sin(uTime * 3.0) * uPulse);
      vec3 col = base + spec + uColorB * rim;
      gl_FragColor = vec4(col * mask, mask);
    }`;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }

  const vsh = compile(gl.VERTEX_SHADER, vsSrc);
  const fsh = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vsh);
  gl.attachShader(prog, fsh);
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uColorA = gl.getUniformLocation(prog, 'uColorA');
  const uColorB = gl.getUniformLocation(prog, 'uColorB');
  const uPulse = gl.getUniformLocation(prog, 'uPulse');

  const PALETTES = {
    idle: { a: [0.16, 0.22, 0.34], b: [0.66, 0.78, 0.98], pulse: 0.2 },
    starting: { a: [0.22, 0.26, 0.56], b: [0.51, 0.65, 0.99], pulse: 0.7 },
    recording: { a: [0.60, 0.09, 0.14], b: [0.98, 0.36, 0.36], pulse: 1.0 },
    paused: { a: [0.55, 0.32, 0.06], b: [0.98, 0.75, 0.15], pulse: 0.45 },
    saved: { a: [0.06, 0.42, 0.28], b: [0.20, 0.83, 0.60], pulse: 0.4 },
    error: { a: [0.48, 0.08, 0.10], b: [0.96, 0.32, 0.32], pulse: 0.8 }
  };

  let curA = [...PALETTES.idle.a];
  let curB = [...PALETTES.idle.b];
  let curPulse = PALETTES.idle.pulse;
  let target = PALETTES.idle;
  let rafId = 0;
  let frameCount = 0;
  const startMs = performance.now();
  let stopped = false;

  const drawFrame = (tSec, snapColors = false) => {
    const k = snapColors ? 1 : 0.14;
    for (let i = 0; i < 3; i++) {
      curA[i] += (target.a[i] - curA[i]) * k;
      curB[i] += (target.b[i] - curB[i]) * k;
    }
    curPulse += (target.pulse - curPulse) * k;

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uTime, tSec);
    gl.uniform3fv(uColorA, curA);
    gl.uniform3fv(uColorB, curB);
    gl.uniform1f(uPulse, curPulse);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frameCount += 1;
  };

  const loop = (now) => {
    if (stopped || isReducedMotion()) {
      rafId = 0;
      return;
    }
    drawFrame((now - startMs) * 0.001, false);
    rafId = requestAnimationFrame(loop);
  };

  const syncReducedMotionState = (reduced) => {
    if (stopped) return;
    canvas.dataset.animating = reduced ? 'false' : 'true';
    if (reduced) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      drawFrame(1.4, true);
    } else if (!rafId) {
      rafId = requestAnimationFrame(loop);
    }
  };

  const unsubReduced = onReducedMotionChange(syncReducedMotionState);
  syncReducedMotionState(isReducedMotion());

  return {
    setState(mode) {
      target = PALETTES[mode] || PALETTES.idle;
      if (isReducedMotion()) {
        drawFrame(1.4, true);
      }
    },
    getFrameCount: () => frameCount,
    isAnimating: () => Boolean(rafId && !stopped && !isReducedMotion()),
    destroy() {
      stopped = true;
      unsubReduced();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      try {
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.deleteShader(vsh);
        gl.deleteShader(fsh);
      } catch {}
    }
  };
}

/**
 * Staggers SVG elbow leader lines for Archetype 1 radar callouts (50ms EASE_OUT path draw).
 */
export function staggerLeaderPaths(svgEl) {
  if (!svgEl) return;
  const paths = svgEl.querySelectorAll('.radar-leader');
  paths.forEach((pathEl, idx) => {
    drawSvgStroke(pathEl, idx * 50, 220);
  });
}

/**
 * Halftone Variable-Radius Dot Matrix (Archetype 4 micrographic):
 * DPR <= 2 clamped 2D canvas, 95/5 monochrome + single focal accent outlier dot,
 * reactive pointer modulation, and static seed-frame reduced-motion support.
 */
export function mountHalftoneMatrix(canvas, { cols = 14, rows = 6 } = {}) {
  if (!canvas) return { setMode() {}, setPointer() {}, destroy() {} };

  const ctx = canvas.getContext('2d');
  if (!ctx) return { setMode() {}, setPointer() {}, destroy() {} };

  const ACCENTS = {
    idle: '#a8c7fa',
    starting: '#818cf8',
    recording: '#ef4444',
    paused: '#f59e0b',
    saved: '#34d399',
    error: '#ef4444'
  };

  let mode = 'idle';
  let rafId = 0;
  let stopped = false;
  let pointerX = -1;
  let pointerY = -1;
  let smoothPx = 0.5;
  let smoothPy = 0.5;
  let logicalW = Number(canvas.dataset.logicalW || canvas.getAttribute('width')) || 110;
  let logicalH = Number(canvas.dataset.logicalH || canvas.getAttribute('height')) || 44;
  canvas.dataset.logicalW = String(logicalW);
  canvas.dataset.logicalH = String(logicalH);
  const startMs = performance.now();

  const resizeCanvas = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    if (cw > 0 && ch > 0) {
      logicalW = Math.round(cw);
      logicalH = Math.round(ch);
      canvas.dataset.logicalW = String(logicalW);
      canvas.dataset.logicalH = String(logicalH);
    }
    const targetPxW = Math.round(logicalW * dpr);
    const targetPxH = Math.round(logicalH * dpr);
    if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
      canvas.width = targetPxW;
      canvas.height = targetPxH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const drawFrame = (tSec) => {
    if (canvas.offsetParent === null && canvas.clientWidth === 0) return;
    resizeCanvas();
    const w = logicalW;
    const h = logicalH;
    ctx.clearRect(0, 0, w, h);

    if (pointerX >= 0 && pointerY >= 0) {
      smoothPx += (pointerX - smoothPx) * 0.14;
      smoothPy += (pointerY - smoothPy) * 0.14;
    }

    const padX = 6;
    const padY = 5;
    const stepX = cols > 1 ? (w - padX * 2) / (cols - 1) : 0;
    const stepY = rows > 1 ? (h - padY * 2) / (rows - 1) : 0;
    const maxR = Math.min(stepX, stepY) * 0.42;
    const minR = 0.75;
    const speed = mode === 'recording' ? 2.1 : mode === 'starting' ? 1.5 : 0.75;

    let outlierC = cols - 3;
    let outlierR = 1;
    let bestScore = -1;
    const dots = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = padX + c * stepX;
        const cy = padY + r * stepY;
        const nx = c / Math.max(1, cols - 1);
        const ny = r / Math.max(1, rows - 1);

        const waveA = Math.sin(nx * 4.4 - tSec * speed + ny * 1.9);
        const waveB = Math.cos(ny * 3.8 + tSec * speed * 0.72 - nx * 2.1);
        let energy = 0.5 + 0.25 * waveA + 0.25 * waveB;

        if (pointerX >= 0 && pointerY >= 0) {
          const dx = nx - smoothPx;
          const dy = ny - smoothPy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          energy = Math.min(1, energy + Math.max(0, 0.42 - dist) * 1.25);
        }

        energy = Math.max(0, Math.min(1, energy));
        if (energy > bestScore) {
          bestScore = energy;
          outlierC = c;
          outlierR = r;
        }

        dots.push({ c, r, cx, cy, energy });
      }
    }

    const accentHex = ACCENTS[mode] || ACCENTS.idle;

    for (const d of dots) {
      const radius = minR + (maxR - minR) * Math.pow(d.energy, 1.35);
      const isOutlier = d.c === outlierC && d.r === outlierR;

      ctx.beginPath();
      ctx.arc(d.cx, d.cy, isOutlier ? Math.min(maxR * 1.15, radius + 0.45) : radius, 0, Math.PI * 2);
      if (isOutlier) {
        ctx.fillStyle = accentHex;
        ctx.globalAlpha = 0.96;
      } else {
        ctx.fillStyle = d.energy > 0.52 ? '#e4e6eb' : '#6e7480';
        ctx.globalAlpha = 0.22 + d.energy * 0.68;
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  const loop = (now) => {
    if (stopped || isReducedMotion()) {
      rafId = 0;
      return;
    }
    drawFrame((now - startMs) * 0.001);
    rafId = requestAnimationFrame(loop);
  };

  const syncReduced = (reduced) => {
    if (stopped) return;
    canvas.dataset.animating = reduced ? 'false' : 'true';
    if (reduced) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      drawFrame(1.4);
    } else if (!rafId) {
      rafId = requestAnimationFrame(loop);
    }
  };

  const unsub = onReducedMotionChange(syncReduced);
  syncReduced(isReducedMotion());

  return {
    setMode(nextMode) {
      mode = ACCENTS[nextMode] ? nextMode : 'idle';
      if (isReducedMotion()) drawFrame(1.4);
    },
    setPointer(normX, normY) {
      pointerX = normX;
      pointerY = normY;
    },
    destroy() {
      stopped = true;
      unsub();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }
  };
}
