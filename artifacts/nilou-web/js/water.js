// Full-screen WebGL water: caustic light on a dark pool, ripples from the pointer and from the
// dancer's spot, and a warm spotlight. Colour grade follows the scroll: stage gold at the top,
// hydro blue as you dive towards the end. Falls back to the CSS gradient if WebGL is missing.

const VERT = `
attribute vec2 p;
void main(){ gl_Position = vec4(p, 0.0, 1.0); }
`;

const FRAG = `
precision mediump float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uMouse;
uniform float uScroll;
uniform float uDim;
uniform float uPulse;

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return v;
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float t = uTime;

  // Pool floor: darker at the top (the house), lighter towards the stage floor.
  vec3 velvet = vec3(0.040, 0.027, 0.085);
  vec3 col = mix(velvet * 0.7, vec3(0.105, 0.045, 0.17), smoothstep(1.0, 0.0, uv.y));

  // Caustics: two warped layers of ridged noise.
  vec2 q = p * 2.6 + vec2(t * 0.035, -t * 0.028);
  float w = fbm(q * 1.4 + vec2(t * 0.07, 0.0));
  float n = fbm(q + w * 1.6);
  float ridge = 1.0 - abs(n * 2.0 - 1.0);
  float caustic = pow(ridge, 7.0);
  float n2 = fbm(q * 1.9 - w * 1.2 + 4.0);
  caustic += 0.6 * pow(1.0 - abs(n2 * 2.0 - 1.0), 9.0);

  vec3 hydro = vec3(0.31, 0.82, 0.91);
  vec3 gold = vec3(0.95, 0.78, 0.48);
  vec3 crimson = vec3(0.91, 0.25, 0.34);

  float dive = smoothstep(0.55, 1.0, uScroll);
  vec3 light = mix(gold, hydro, 0.25 + 0.75 * dive);
  float floorMask = smoothstep(0.75, 0.0, uv.y) * 0.8 + 0.2;
  col += light * caustic * (0.10 + 0.14 * dive) * floorMask;

  // Spotlight cone from above the dancer.
  vec2 s = p - vec2(0.18, 0.62);
  float cone = smoothstep(0.62, 0.0, abs(s.x) / (0.12 + (0.62 - p.y) * 0.62));
  cone *= smoothstep(-0.55, 0.5, p.y + 0.2) * (1.0 - dive * 0.7);
  col += gold * cone * 0.085;

  // Warm pool of light where she stands, ripples spreading from it.
  vec2 feet = p - vec2(0.18, -0.30);
  float fd = length(feet * vec2(1.0, 2.4));
  float glow = exp(-fd * 3.2);
  col += mix(crimson, gold, 0.5) * glow * 0.16 * (1.0 - dive * 0.8);
  float ring = sin(fd * 34.0 - t * 2.2) * exp(-fd * 2.6);
  col += light * max(ring, 0.0) * 0.07 * (1.0 - dive * 0.5);

  // Pointer ripples.
  vec2 m = (uMouse - 0.5 * uRes) / uRes.y;
  float md = length(p - m);
  float mring = sin(md * 46.0 - t * 3.4) * exp(-md * 5.5);
  col += hydro * max(mring, 0.0) * 0.10 + hydro * exp(-md * 9.0) * 0.05;

  // Click pulse.
  col += gold * exp(-length(p - m) * 5.0) * uPulse * 0.25;

  // Crimson haze from the curtains at the screen edges.
  col += crimson * pow(abs(uv.x - 0.5) * 2.0, 5.0) * 0.07 * (1.0 - dive);

  // Vignette + faint grain.
  float vig = smoothstep(1.25, 0.25, length(p * vec2(0.9, 1.0)));
  col *= mix(0.55, 1.0, vig);
  col += (hash(gl_FragCoord.xy + t) - 0.5) * 0.018;

  col *= uDim;
  gl_FragColor = vec4(col, 1.0);
}
`;

export function startWater(canvas) {
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return { setScroll() {}, setDim() {}, setFps() {}, pulse() {}, ok: false };

  const compile = (type, src) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn("Water shader failed:", gl.getShaderInfoLog(shader));
      return null;
    }
    return shader;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return { setScroll() {}, setDim() {}, setFps() {}, pulse() {}, ok: false };

  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return { setScroll() {}, setDim() {}, setFps() {}, pulse() {}, ok: false };
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const u = Object.fromEntries(["uRes", "uTime", "uMouse", "uScroll", "uDim", "uPulse"].map((n) => [n, gl.getUniformLocation(program, n)]));

  const state = { scroll: 0, scrollTarget: 0, dim: 1, dimTarget: 1, fps: 60, mouse: [0.5, 0.5], mouseTarget: [0.5, 0.5], pulse: 0, last: 0, running: true };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const scale = Math.min(window.devicePixelRatio || 1, 1) * 0.55; // render small, let CSS stretch: it's soft light anyway

  const resize = () => {
    canvas.width = Math.max(2, Math.floor(innerWidth * scale));
    canvas.height = Math.max(2, Math.floor(innerHeight * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
  };
  resize();
  addEventListener("resize", resize);

  addEventListener("pointermove", (e) => {
    state.mouseTarget = [e.clientX / innerWidth, 1 - e.clientY / innerHeight];
  }, { passive: true });
  addEventListener("pointerdown", () => { state.pulse = 1; }, { passive: true });
  document.addEventListener("visibilitychange", () => { state.running = !document.hidden; if (state.running) requestAnimationFrame(frame); });

  const t0 = performance.now();
  function frame(now) {
    if (!state.running) return;
    requestAnimationFrame(frame);
    if (now - state.last < 1000 / state.fps - 1) return;
    state.last = now;
    const dt = Math.min(0.25, Math.max(0.001, (now - (state.prev || now)) / 1000));
    state.prev = now;
    const k = (rate) => 1 - Math.exp(-rate * dt);
    state.scroll += (state.scrollTarget - state.scroll) * k(3.5);
    state.dim += (state.dimTarget - state.dim) * k(3.5);
    state.mouse[0] += (state.mouseTarget[0] - state.mouse[0]) * k(8);
    state.mouse[1] += (state.mouseTarget[1] - state.mouse[1]) * k(8);
    state.pulse *= Math.exp(-4.5 * dt);
    gl.uniform1f(u.uTime, reduced ? 4.0 : (now - t0) / 1000);
    gl.uniform2f(u.uMouse, state.mouse[0] * canvas.width, state.mouse[1] * canvas.height);
    gl.uniform1f(u.uScroll, state.scroll);
    gl.uniform1f(u.uDim, state.dim);
    gl.uniform1f(u.uPulse, state.pulse);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  requestAnimationFrame(frame);

  return {
    ok: true,
    setScroll(v) { state.scrollTarget = Math.min(1, Math.max(0, v)); },
    setDim(v) { state.dimTarget = v; },
    setFps(v) { state.fps = v; },
    pulse() { state.pulse = 1; },
  };
}
