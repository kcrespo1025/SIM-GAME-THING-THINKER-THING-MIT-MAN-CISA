/**
 * Lightweight river ribbon, bed and banks with an animated water surface.
 * The surface avoids per-frame offscreen simulation passes.
 */

import * as THREE from 'three';
import { RIVER_POINTS, RIVER_WIDTH } from './world.js';

// ---------------------------------------------------------------------------
//  Tunables
// ---------------------------------------------------------------------------
const SIM_SIZE    = 256;    // simulation texture side (power-of-two)
const SEG_L       = 160;    // mesh segments along river length
const SEG_W       = 32;     // mesh segments across river width
const CAUSTIC_RES = 512;    // caustic render-target size
const DROP_RATE   = 0.05;   // seconds between automatic ripple injections
const DAMPING     = 0.9965; // wave energy kept per simulation step
const WAVE_HEIGHT = 0.13;   // vertex displacement scale (metres)
const SPLASH_KERNEL_RADIUS = 0.52;
const SPLASH_REST_DENSITY = 4 * Math.PI * SPLASH_KERNEL_RADIUS ** 3 / (30 * 0.3 ** 3);
const SPLASH_REST_NEAR_DENSITY = 4 * Math.PI * SPLASH_KERNEL_RADIUS ** 3 / (60 * 0.3 ** 3);

const RIVER_VERTEX = /* glsl */`
uniform float uTime;
uniform vec3 uSplashPos;
uniform float uSplashTime;
uniform float uSplashStrength;
out vec3 vWorldPos;
out vec2 vUv;

void main() {
  vec3 displaced = position;
  float alongFlow = displaced.z + displaced.x * 0.18;
  float crossFlow = displaced.x - displaced.z * 0.32;
  displaced.y += sin(alongFlow * 0.75 + uTime * 1.25) * 0.08
               + sin(crossFlow * 2.0 + uTime * 1.8) * 0.04
               + sin((displaced.x + displaced.z * 0.46) * 3.0 + uTime * 2.6) * 0.018;
  float splashAge = uTime - uSplashTime;
  float splashRadius = splashAge * 3.8;
  float splashDistance = distance(position.xz, uSplashPos.xz);
  float splashRing = sin((splashDistance - splashRadius) * 8.0)
                   * exp(-abs(splashDistance - splashRadius) * 1.4)
                   * exp(-max(splashAge, 0.0) * 1.1)
                   * step(0.0, splashAge);
  displaced.y += splashRing * uSplashStrength * 0.07;

  vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = worldPos.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const RIVER_FRAGMENT = /* glsl */`
precision highp float;

uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uDaylight;
uniform float uTime;
uniform vec3 uSplashPos;
uniform float uSplashTime;
uniform float uSplashStrength;

in vec3 vWorldPos;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float edgeDistance = min(vUv.x, 1.0 - vUv.x);
  float depth = smoothstep(0.015, 0.42, edgeDistance);

  vec3 normal = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
  if (normal.y < 0.0) normal = -normal;

  vec3 viewDir = normalize(uCameraPos - vWorldPos);
  vec3 water = mix(uShallowColor, uDeepColor, depth);

  float phaseA = (vWorldPos.z + vWorldPos.x * 0.18) * 1.7 + uTime * 1.5;
  float phaseB = (vWorldPos.z - vWorldPos.x * 0.34) * 3.2 + uTime * 2.2;
  float flowA = sin(phaseA);
  float flowB = sin(phaseB);
  float ripple = flowA * flowB;
  normal = normalize(normal + vec3(
    cos(phaseA) * 0.09 + cos(phaseB) * 0.05,
    0.0,
    cos(phaseB) * 0.12 + cos(phaseA) * 0.04
  ));
  water += vec3(0.045, 0.075, 0.065) * smoothstep(0.4, 0.95, ripple);

  float splashAge = uTime - uSplashTime;
  float splashRadius = splashAge * 3.8;
  float splashDistance = distance(vWorldPos.xz, uSplashPos.xz);
  float splashRing = exp(-abs(splashDistance - splashRadius) * 1.6)
                   * exp(-max(splashAge, 0.0) * 0.85)
                   * step(0.0, splashAge);
  water += vec3(0.18, 0.25, 0.23) * splashRing * uSplashStrength;

  vec3 reflected = reflect(-viewDir, normal);
  vec3 skyReflection = mix(
    uSkyHorizon,
    uSkyZenith,
    pow(clamp(reflected.y, 0.0, 1.0), 0.6)
  ) * 0.22;
  float fresnel = 0.012 + 0.14 * pow(1.0 - max(dot(normal, viewDir), 0.0), 5.0);
  water = mix(water, skyReflection, clamp(fresnel, 0.0, 0.08));

  float sunHighlight = pow(
    max(dot(reflect(-normalize(uSunDir), normal), viewDir), 0.0),
    72.0
  );
  water += uSunColor * sunHighlight * (0.04 + 0.18 * uDaylight);

  float shoreNoise = flowA * 0.5 + flowB * 0.5;
  float foam = (1.0 - smoothstep(0.0, 0.085, edgeDistance))
             * smoothstep(0.36, 0.82, shoreNoise) * 0.14;
  water = mix(water, vec3(0.48, 0.58, 0.51), foam);

  float fog = 1.0 - exp(-uFogDensity * uFogDensity
                        * distance(uCameraPos, vWorldPos)
                        * distance(uCameraPos, vWorldPos));
  water = mix(water, uFogColor, clamp(fog, 0.0, 1.0));

  float alpha = mix(0.58, 0.9, depth);
  vec4 outputColor = vec4(water, alpha);
  #ifdef TONE_MAPPING
    outputColor.rgb = toneMapping(outputColor.rgb);
  #endif
  outputColor = linearToOutputTexel(outputColor);
  fragColor = outputColor;
}
`;

// ---------------------------------------------------------------------------
//  Ping-pong render-target helper
// ---------------------------------------------------------------------------
class PingPong {
  constructor(renderer, size) {
    const opts = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format:    THREE.RGBAFormat,
      type:      THREE.FloatType,
      depthBuffer: false,
    };
    // Try float; fall back to half-float on mobile
    this._renderer = renderer;
    try {
      this.a = new THREE.WebGLRenderTarget(size, size, opts);
      this.b = new THREE.WebGLRenderTarget(size, size, opts);
      // quick validation — if float render targets fail we'll catch below
    } catch (_) {
      opts.type = THREE.HalfFloatType;
      this.a = new THREE.WebGLRenderTarget(size, size, opts);
      this.b = new THREE.WebGLRenderTarget(size, size, opts);
    }
    this._cam   = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._scene = new THREE.Scene();
    this._quad  = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this._quad.frustumCulled = false;
    this._scene.add(this._quad);
  }

  /** Run one fragment-shader pass: source = this.a, dest = this.b, then swap. */
  pass(material) {
    this._quad.material = material;
    this._renderer.setRenderTarget(this.b);
    this._renderer.render(this._scene, this._cam);
    // swap
    const tmp = this.a; this.a = this.b; this.b = tmp;
  }

  get texture() { return this.a.texture; }

  dispose() {
    this.a.dispose();
    this.b.dispose();
  }
}

// ---------------------------------------------------------------------------
//  Shader sources
//  All simulation shaders use GLSL 1.00 (ShaderMaterial default).
//  The water surface shader uses GLSL 3.00 (WebGL2, set via glslVersion).
// ---------------------------------------------------------------------------

// Shared: full-screen quad UV pass-through
const VERT_PASSTHRU = /* glsl */`
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// 1. Add a drop impulse
const FRAG_DROP = /* glsl */`
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2  uCenter;
uniform float uRadius;
uniform float uStrength;
void main() {
  vec4 info = texture2D(uTex, vUv);
  float d = length(uCenter - vUv);
  float drop = max(0.0, 1.0 - d / uRadius);
  drop = 0.5 - cos(drop * 3.14159265) * 0.5;
  info.r += drop * uStrength;
  gl_FragColor = info;
}
`;

// 2. Wave propagation step (Wallace + directional flow bias)
const FRAG_SIM = /* glsl */`
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2  uDelta;
uniform float uDamping;
uniform vec2  uFlowUV;   // per-texel flow offset direction
void main() {
  vec4 info = texture2D(uTex, vUv);
  vec2 dx = vec2(uDelta.x, 0.0);
  vec2 dy = vec2(0.0, uDelta.y);
  float avg = (
    texture2D(uTex, vUv - dx).r +
    texture2D(uTex, vUv + dx).r +
    texture2D(uTex, vUv - dy).r +
    texture2D(uTex, vUv + dy).r
  ) * 0.25;
  info.g += (avg - info.r) * 2.0;
  // Flow bias: sample slightly downstream and nudge velocity
  float down = texture2D(uTex, clamp(vUv + uFlowUV * 3.0, 0.001, 0.999)).r;
  info.g += (down - info.r) * 0.018;
  info.g *= uDamping;
  info.r += info.g;
  gl_FragColor = info;
}
`;

// 3. Normal update (packed into BA channels, Wallace formula)
const FRAG_NORMAL = /* glsl */`
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDelta;
void main() {
  vec4 info = texture2D(uTex, vUv);
  vec3 ddx = vec3(uDelta.x,
    texture2D(uTex, vUv + vec2(uDelta.x, 0.0)).r - info.r, 0.0);
  vec3 ddy = vec3(0.0,
    texture2D(uTex, vUv + vec2(0.0, uDelta.y)).r - info.r, uDelta.y);
  info.ba = normalize(cross(ddy, ddx)).xz;
  gl_FragColor = info;
}
`;

// 4. Caustic projection — GLSL 3.00 so dFdx/dFdy are available
const VERT_CAUSTIC = /* glsl */`
uniform sampler2D uWater;
uniform vec3      uLightDir;
out vec3 vOld;
out vec3 vNew;

const float DEPTH = 1.5;
const float IOR   = 0.75;

vec3 projectRay(vec3 origin, vec3 ray) {
  float t = -(origin.y + DEPTH) / ray.y;
  return origin + ray * max(t, 0.0);
}

void main() {
  vec2 uv   = position.xy * 0.5 + 0.5;
  vec4 info = texture(uWater, uv);
  info.ba  *= 0.5;
  vec3 N    = vec3(info.b,
                   sqrt(max(0.0, 1.0 - dot(info.ba, info.ba))),
                   info.a);
  vec3 flatRay = refract(-uLightDir, vec3(0.0, 1.0, 0.0), IOR);
  vec3 bent = refract(-uLightDir, N, IOR);
  vec3 vPos = vec3(position.x, info.r, position.y);
  vOld = projectRay(vPos, flatRay);
  vNew = projectRay(vPos, bent);
  gl_Position = vec4(0.75 * vNew.xz, 0.0, 1.0);
}
`;

const FRAG_CAUSTIC = /* glsl */`
precision highp float;
in  vec3 vOld;
in  vec3 vNew;
out vec4 fragColor;
void main() {
  float oldArea = length(dFdx(vOld)) * length(dFdy(vOld));
  float newArea = length(dFdx(vNew)) * length(dFdy(vNew));
  float i = clamp(oldArea / max(newArea, 1e-5) * 0.18, 0.0, 6.0);
  fragColor = vec4(i, i * 0.88, i * 0.65, 1.0);
}
`;

// 5. Water surface — GLSL 3.00
const VERT_WATER = /* glsl */`
uniform sampler2D uWater;
uniform float     uWaveHeight;

out vec3  vWorldPos;
out vec2  vSimUv;
out float vEdgeFade;

void main() {
  vSimUv     = uv;
  // Edge fade: 0 at banks/ends, 1 in the middle
  vEdgeFade  = smoothstep(0.0, 0.12, min(uv.x, 1.0 - uv.x)) *
               smoothstep(0.0, 0.04, min(uv.y, 1.0 - uv.y));

  vec4 info  = texture(uWater, uv);
  info.ba   *= 0.5;
  // Displace up by wave height (normal is up for the river plane)
  vec3 disp  = position + vec3(0.0, 1.0, 0.0) * info.r * uWaveHeight;
  vWorldPos  = (modelMatrix * vec4(disp, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(disp, 1.0);
}
`;

// Water fragment — no Three.js chunk includes, manual sRGB / tone-map free
// (renderer already applies ACESFilmic tonemapping + sRGB output)
const FRAG_WATER = /* glsl */`
precision highp float;

uniform sampler2D uWater;
uniform sampler2D uCaustic;

// Sky colours passed in from world uniforms
uniform vec3  uSkyZenith;
uniform vec3  uSkyHorizon;
uniform vec3  uSunDir;
uniform vec3  uSunColor;
uniform float uDaylight;    // 0=night 1=day

// Water appearance
uniform vec3  uShallowColor;
uniform vec3  uDeepColor;
uniform vec3  uCameraPos;
uniform float uTime;
uniform float uFlowSpeed;
uniform vec2  uFlowDir;     // normalised 2-D flow in UV space
uniform float uFoamThresh;
uniform float uWaveHeight;

in  vec3  vWorldPos;
in  vec2  vSimUv;
in  float vEdgeFade;
out vec4  fragColor;

// --- helpers ----------------------------------------------------------------
float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + 1.0), f.x),
    f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p  = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}

// Schlick Fresnel
float fresnel(float cosTheta) {
  const float F0 = 0.02; // water at normal incidence
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

// Approximate sky radiance for a given direction
vec3 skyColor(vec3 dir) {
  float h = clamp(dir.y, 0.0, 1.0);
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(h, 0.6));
  // Sun disc
  float sd = max(dot(dir, normalize(uSunDir)), 0.0);
  col += uSunColor * pow(sd, 800.0) * 4.0;
  col += uSunColor * pow(sd, 12.0)  * 0.08;
  return col;
}

void main() {
  // --- reconstruct surface normal from sim texture ------------------------
  vec4 info  = texture(uWater, vSimUv);
  info.ba   *= 0.5;

  // Also sample a flow-shifted copy for sub-texel detail
  vec2 flowOff = uFlowDir * uTime * uFlowSpeed * 0.003;
  vec4 infoF   = texture(uWater, fract(vSimUv + flowOff));
  infoF.ba    *= 0.5;

  // Blend both samples
  vec2 nxz = mix(info.ba, infoF.ba, 0.4);
  vec3 N   = normalize(vec3(nxz.x,
                             sqrt(max(0.0, 1.0 - dot(nxz, nxz))),
                             nxz.y));

  // Fine noise detail on normal
  float detail = fbm(vWorldPos.xz * 1.6 + uFlowDir * uTime * uFlowSpeed * 0.07) - 0.5;
  N.xz += detail * 0.055;
  N = normalize(N);

  // --- view & reflection --------------------------------------------------
  vec3  V  = normalize(uCameraPos - vWorldPos);
  vec3  R  = reflect(-V, N);
  float fr = fresnel(max(dot(N, V), 0.0));

  // Sky reflection (analytical, no cube map needed)
  vec3 refl = skyColor(R);

  // --- refraction / water body colour ------------------------------------
  float depth = vEdgeFade;   // 0=edge 1=middle — proxy for optical depth
  vec3 waterBody = mix(uShallowColor, uDeepColor, clamp(depth * 1.2, 0.0, 1.0));

  // Caustic brightening on the bed (shallow areas only)
  vec2 causticUv = vSimUv * 2.5 + uFlowDir * uTime * uFlowSpeed * 0.011;
  vec3 caustic   = texture(uCaustic, fract(causticUv)).rgb;
  waterBody     += caustic * (1.0 - clamp(depth, 0.0, 1.0)) * 0.6;

  // --- Fresnel blend ------------------------------------------------------
  vec3 water = mix(waterBody, refl, fr);

  // --- foam ---------------------------------------------------------------
  float waveAmp   = abs(info.r) / max(uWaveHeight, 0.001);
  float crestFoam = smoothstep(0.55, 1.0, waveAmp);
  float edgeFoam  = (1.0 - smoothstep(0.0, 0.07, vEdgeFade)) * 0.6;
  float foamMask  = max(crestFoam, edgeFoam);
  float foamNoise = fbm(vWorldPos.xz * 3.8 + uTime * uFlowSpeed * 0.05);
  foamMask       *= 0.5 + foamNoise * 0.5;
  vec3 foamColor  = vec3(0.90, 0.93, 0.96);
  water = mix(water, foamColor, foamMask * 0.72);

  // --- sky ambient SSS ----------------------------------------------------
  float skyAmt = max(dot(N, vec3(0.0, 1.0, 0.0)), 0.0);
  water += uSkyHorizon * skyAmt * 0.06 * uDaylight;

  // Alpha: opaque in deep sections, slightly transparent at edges
  float alpha = mix(0.78, 0.96, vEdgeFade);
  alpha = mix(alpha, 0.72, foamMask * 0.4);

  fragColor = vec4(water, alpha);
}
`;

// ---------------------------------------------------------------------------
//  Helpers
// ---------------------------------------------------------------------------
const _clamp = (v, a, b) => v < a ? a : v > b ? b : v;

function _mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function _makeRockGeo(rng) {
  const geo = new THREE.SphereGeometry(1, 10, 7);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = 0.74 + rng() * 0.44;
    pos.setXYZ(i, x * n, Math.max(y * 0.68, -0.45), z * n);
  }
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
//  RiverSystem
// ---------------------------------------------------------------------------
export class RiverSystem {
  /**
   * @param {THREE.Scene}          scene
   * @param {THREE.WebGLRenderer}  renderer
   * @param {(x:number,z:number)=>number} terrainFn
   * @param {object} opts  lighting and shared river profile functions
   */
  constructor(scene, renderer, terrainFn, opts = {}) {
    this.scene      = scene;
    this.renderer   = renderer;
    this.terrain    = terrainFn;
    this.surface    = opts.surfaceFn || terrainFn;
    this.riverDistance = opts.distanceFn || (() => Infinity);

    // Live light state (updated by World.setTimeOfDay via setSunLight)
    this.sunDir     = (opts.sunDir    || new THREE.Vector3(0.55, 0.62, 0.42)).clone().normalize();
    this.sunColor   = (opts.sunColor  || new THREE.Color(0xfff0d2)).clone();
    this.skyZenith  = (opts.skyZenith || new THREE.Color(0x3f78b8)).clone();
    this.skyHorizon = (opts.skyHorizon|| new THREE.Color(0xd8e6ea)).clone();
    this.daylight   = opts.daylight   ?? 1.0;

    this._elapsed   = 0;
    this._dropTimer = 0;
    this._phase     = 0;
    this._frame     = 0;
    this._simOk     = false;

    this._splashTime = -100;
    this._splashStrength = 0;
    this._lastPlayer = null;
    this._particleCursor = 0;
    this._ringCursor = -1;

    this._buildPath();
    this._buildMesh();
    this._buildBed();
    this._buildBanks();
    this._buildSplashEffects();
  }

  // ── Path ──────────────────────────────────────────────────────────────────
  _buildPath() {
    const raw = RIVER_POINTS.map(([x, z]) => {
      return new THREE.Vector3(x, 0, z);
    });

    this.path = new THREE.CatmullRomCurve3(raw, false, 'centripetal');
    this._samples = this.path.getSpacedPoints(SEG_L);
  }

  // ── GPU simulation ────────────────────────────────────────────────────────
  _buildSim() {
    this._sim = new PingPong(this.renderer, SIM_SIZE);

    const delta = new THREE.Vector2(1 / SIM_SIZE, 1 / SIM_SIZE);
    // Flow goes roughly from V=0 (source) toward V=1 (mouth) in UV space
    const flowUV = new THREE.Vector2(0.0, 1.0 / SIM_SIZE); // one texel per step

    this._mDrop = new THREE.ShaderMaterial({
      uniforms: {
        uTex:      { value: null },
        uCenter:   { value: new THREE.Vector2() },
        uRadius:   { value: 0.03 },
        uStrength: { value: 0.012 },
      },
      vertexShader:   VERT_PASSTHRU,
      fragmentShader: FRAG_DROP,
      depthTest: false, depthWrite: false,
    });

    this._mSim = new THREE.ShaderMaterial({
      uniforms: {
        uTex:     { value: null },
        uDelta:   { value: delta },
        uDamping: { value: DAMPING },
        uFlowUV:  { value: flowUV },
      },
      vertexShader:   VERT_PASSTHRU,
      fragmentShader: FRAG_SIM,
      depthTest: false, depthWrite: false,
    });

    this._mNormal = new THREE.ShaderMaterial({
      uniforms: {
        uTex:   { value: null },
        uDelta: { value: delta },
      },
      vertexShader:   VERT_PASSTHRU,
      fragmentShader: FRAG_NORMAL,
      depthTest: false, depthWrite: false,
    });
  }

  // ── Caustics ──────────────────────────────────────────────────────────────
  _buildCaustics() {
    this._causticRT = new THREE.WebGLRenderTarget(CAUSTIC_RES, CAUSTIC_RES, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format:    THREE.RGBAFormat,
      depthBuffer: false,
    });

    // Grid geometry for the caustic projection pass
    const geo = new THREE.PlaneGeometry(2, 2, SIM_SIZE / 4, SIM_SIZE / 4);
    this._causticMat = new THREE.ShaderMaterial({
      uniforms: {
        uWater:    { value: null },
        uLightDir: { value: this.sunDir.clone() },
      },
      vertexShader:   VERT_CAUSTIC,
      fragmentShader: FRAG_CAUSTIC,
      glslVersion:    THREE.GLSL3,
      depthTest: false, depthWrite: false,
    });

    this._causticMesh = new THREE.Mesh(geo, this._causticMat);
    this._causticMesh.frustumCulled = false;
    this._causticScene  = new THREE.Scene();
    this._causticCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._causticScene.add(this._causticMesh);
  }

  // ── River ribbon mesh ─────────────────────────────────────────────────────
  _buildMesh() {
    const geo      = this._buildRibbonGeometry();
    this._waterUni = {
      uSkyZenith:   { value: this.skyZenith.clone() },
      uSkyHorizon:  { value: this.skyHorizon.clone() },
      uSunDir:      { value: this.sunDir.clone() },
      uSunColor:    { value: this.sunColor.clone() },
      uDaylight:    { value: this.daylight },
      uShallowColor:{ value: new THREE.Color(0x315d57) },
      uDeepColor:   { value: new THREE.Color(0x112f34) },
      uCameraPos:   { value: new THREE.Vector3() },
      uTime:        { value: 0.0 },
      uFogColor:    { value: this.scene.fog?.color?.clone() || new THREE.Color(0xc8d6d4) },
      uFogDensity:  { value: this.scene.fog?.density ?? 0.003 },
      uSplashPos:   { value: new THREE.Vector3() },
      uSplashTime:  { value: -100 },
      uSplashStrength: { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this._waterUni,
      vertexShader: RIVER_VERTEX,
      fragmentShader: RIVER_FRAGMENT,
      glslVersion: THREE.GLSL3,
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this._mesh = new THREE.Mesh(geo, mat);
    this._mesh.renderOrder    = 2;
    this._mesh.frustumCulled  = false;
    this._mesh.receiveShadow  = false;
    this.scene.add(this._mesh);
  }

  // ── River bed ─────────────────────────────────────────────────────────────
  _buildBed() {
    const geo  = this._buildRibbonGeometry(-0.88, 0.58);
    const mat  = new THREE.MeshStandardMaterial({
      color:     0x1e1b17,
      roughness: 0.98,
      metalness: 0.0,
    });
    this._bed = new THREE.Mesh(geo, mat);
    this._bed.receiveShadow = true;
    this.scene.add(this._bed);
  }

  // ── Shared ribbon geometry builder ────────────────────────────────────────
  _buildRibbonGeometry(yOffset = 0, widthScale = 1) {
    const L = SEG_L, W = SEG_W;
    const vCount = (L + 1) * (W + 1);
    const pos = new Float32Array(vCount * 3);
    const nor = new Float32Array(vCount * 3);
    const uvs = new Float32Array(vCount * 2);

    // Width variation along the path
    const widthAt = () => RIVER_WIDTH * widthScale;

    let vi = 0, ui = 0;
    for (let i = 0; i <= L; i++) {
      const t   = i / L;
      const pt  = this._samples[i];
      const tgt = this.path.getTangent(Math.min(t, 0.9999)).normalize();
      const up  = new THREE.Vector3(0, 1, 0);
      const rt  = new THREE.Vector3().crossVectors(tgt, up).normalize();
      const w   = widthAt(t);
      const surfaceY = this.surface(pt.x, pt.z);

      for (let j = 0; j <= W; j++) {
        const ss = j / W;                   // 0=left bank 1=right bank
        const ofs = (ss - 0.5) * w;
        const wx = pt.x + rt.x * ofs;
        const wz = pt.z + rt.z * ofs;
        const wy = surfaceY + yOffset;

        pos[vi * 3]     = wx;
        pos[vi * 3 + 1] = wy;
        pos[vi * 3 + 2] = wz;
        nor[vi * 3]     = 0;
        nor[vi * 3 + 1] = 1;
        nor[vi * 3 + 2] = 0;
        uvs[ui++] = ss;
        uvs[ui++] = t;
        vi++;
      }
    }

    const idxCount = L * W * 6;
    const idx = new Uint32Array(idxCount);
    let ii = 0;
    for (let i = 0; i < L; i++) {
      for (let j = 0; j < W; j++) {
        const a = i * (W + 1) + j;
        const b = a + 1;
        const c = a + (W + 1);
        const d = c + 1;
        idx[ii++] = a; idx[ii++] = c; idx[ii++] = b;
        idx[ii++] = b; idx[ii++] = c; idx[ii++] = d;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal',   new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv',       new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }

  // ── Wet-rock riverbanks ───────────────────────────────────────────────────
  _buildBanks() {
    const rng = _mulberry32(7723);
    this._banks = new THREE.Group();

    for (let i = 0; i < this._samples.length; i += 5) {
      const pt  = this._samples[i];
      const t   = i / this._samples.length;
      const tgt = this.path.getTangent(Math.min(t, 0.9999)).normalize();
      const up  = new THREE.Vector3(0, 1, 0);
      const rt  = new THREE.Vector3().crossVectors(tgt, up).normalize();
      const w   = RIVER_WIDTH * (1.0 + 0.07 * Math.sin(t * Math.PI * 3.6 + 0.5));

      for (const side of [-1, 1]) {
        const n = 1 + (rng() * 2 | 0);
        for (let k = 0; k < n; k++) {
          const spread = (3.0 + rng() * 2.8) * side;
          const along  = (rng() - 0.5) * 3.5;
          const rx = pt.x + rt.x * (w * 0.5 + spread) + tgt.x * along;
          const rz = pt.z + rt.z * (w * 0.5 + spread) + tgt.z * along;
          const ry = this.terrain(rx, rz);

          const size = 0.25 + rng() * 0.65;
          const geo  = _makeRockGeo(rng);
          geo.scale(size, size * 0.65, size);
          geo.translate(rx, ry + size * 0.25, rz);

          // Wet darkening: closer to water surface → darker + slightly shinier
          const waterY = this.surface(pt.x, pt.z);
          const wetness = _clamp(1.0 - (ry - waterY) / 0.55, 0, 1);
          const col = new THREE.Color(0x3c3a36).lerp(new THREE.Color(0x18201f), wetness * 0.7);
          const mat = new THREE.MeshStandardMaterial({
            color:     col,
            roughness: 0.9 - wetness * 0.25,
            metalness: 0.03,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow    = true;
          mesh.receiveShadow = true;
          this._banks.add(mesh);
        }
      }
    }
    this.scene.add(this._banks);
  }

  _buildSplashEffects() {
    const particleCount = 72;
    this._particles = Array.from({ length: particleCount }, () => ({
      position: new THREE.Vector3(),
      previous: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      life: 0,
      surfaceY: 0,
      density: 0,
      nearDensity: 0,
    }));
    const maxPairs = particleCount * (particleCount - 1) / 2;
    this._pairI = new Uint16Array(maxPairs);
    this._pairJ = new Uint16Array(maxPairs);
    this._pairQ = new Float32Array(maxPairs);
    this._pairX = new Float32Array(maxPairs);
    this._pairY = new Float32Array(maxPairs);
    this._pairZ = new Float32Array(maxPairs);
    this._displacement = new Float32Array(particleCount * 3);
    this._particleMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.055, 6, 5),
      new THREE.MeshBasicMaterial({
        color: 0xb9e8e2,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
      particleCount
    );
    this._particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const hidden = new THREE.Object3D();
    hidden.scale.setScalar(0);
    hidden.updateMatrix();
    for (let i = 0; i < particleCount; i++) this._particleMesh.setMatrixAt(i, hidden.matrix);
    this.scene.add(this._particleMesh);

    this._rings = [];
    for (let i = 0; i < 3; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0xb9e8e2,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 36), material);
      mesh.rotation.x = -Math.PI * 0.5;
      mesh.visible = false;
      mesh.renderOrder = 3;
      this.scene.add(mesh);
      this._rings.push({ mesh, age: 0, life: 1 });
    }

    this._splashMatrix = new THREE.Object3D();
  }

  _spawnSplash(x, y, z, strength) {
    this._splashTime = this._elapsed;
    this._splashStrength = strength;
    this._waterUni.uSplashPos.value.set(x, y, z);
    this._waterUni.uSplashTime.value = this._splashTime;
    this._waterUni.uSplashStrength.value = strength;

    const count = Math.min(this._particles.length, Math.round(32 + strength * 12));
    for (let i = 0; i < count; i++) {
      const particle = this._particles[this._particleCursor];
      this._particleCursor = (this._particleCursor + 1) % this._particles.length;
      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = 0.8 + Math.random() * 2.2;
      const spawnRadius = Math.random() * 0.22;
      particle.position.set(
        x + Math.cos(angle) * spawnRadius,
        y + 0.04,
        z + Math.sin(angle) * spawnRadius
      );
      particle.previous.copy(particle.position);
      particle.velocity.set(
        Math.cos(angle) * radialSpeed * strength,
        (1.8 + Math.random() * 3.0) * strength,
        Math.sin(angle) * radialSpeed * strength
      );
      particle.surfaceY = y;
      particle.life = 0.5 + Math.random() * 0.7;
    }

    this._ringCursor = (this._ringCursor + 1) % this._rings.length;
    const ring = this._rings[this._ringCursor];
    ring.age = 0;
    ring.life = 1.1;
    ring.mesh.position.set(x, y + 0.015, z);
    ring.mesh.scale.setScalar(0.16);
    ring.mesh.material.opacity = 0.76;
    ring.mesh.visible = true;
  }

  _simulateSplashStep(dt, player) {
    const particles = this._particles;
    const active = [];
    for (let i = 0; i < particles.length; i++) {
      const particle = particles[i];
      if (particle.life <= 0) continue;
      particle.previous.copy(particle.position);
      particle.velocity.y -= 9.8 * dt;
      particle.velocity.multiplyScalar(Math.max(0, 1 - 0.12 * dt));
      particle.position.addScaledVector(particle.velocity, dt);
      if (particle.position.y <= particle.surfaceY && particle.velocity.y < 0) {
        particle.life = 0;
        continue;
      }
      particle.density = 0;
      particle.nearDensity = 0;
      active.push(i);
    }

    let pairCount = 0;
    const radiusSq = SPLASH_KERNEL_RADIUS * SPLASH_KERNEL_RADIUS;
    for (let a = 0; a < active.length; a++) {
      const i = active[a];
      const pi = particles[i];
      for (let b = a + 1; b < active.length; b++) {
        const j = active[b];
        const pj = particles[j];
        const dx = pj.position.x - pi.position.x;
        const dy = pj.position.y - pi.position.y;
        const dz = pj.position.z - pi.position.z;
        const distanceSq = dx * dx + dy * dy + dz * dz;
        if (distanceSq >= radiusSq || distanceSq < 1e-8) continue;
        const distance = Math.sqrt(distanceSq);
        const q = 1 - distance / SPLASH_KERNEL_RADIUS;
        const pair = pairCount++;
        this._pairI[pair] = i;
        this._pairJ[pair] = j;
        this._pairQ[pair] = q;
        this._pairX[pair] = dx / distance;
        this._pairY[pair] = dy / distance;
        this._pairZ[pair] = dz / distance;
        const q2 = q * q;
        pi.density += q2;
        pi.nearDensity += q2 * q;
        pj.density += q2;
        pj.nearDensity += q2 * q;
      }
    }

    this._displacement.fill(0);
    for (let pair = 0; pair < pairCount; pair++) {
      const i = this._pairI[pair];
      const j = this._pairJ[pair];
      const q = this._pairQ[pair];
      const pi = particles[i];
      const pj = particles[j];
      const pressure = Math.max(0, (pi.density + pj.density) * 0.5 - SPLASH_REST_DENSITY);
      const nearPressure = Math.max(
        0,
        (pi.nearDensity + pj.nearDensity) * 0.5 - SPLASH_REST_NEAR_DENSITY
      ) * 0.6;
      const shift = Math.min(
        0.08,
        0.06 * SPLASH_KERNEL_RADIUS * (pressure * q + nearPressure * q * q)
      );
      const halfShift = shift * 0.5;
      const offset = (particleIndex, sign) => {
        const index = particleIndex * 3;
        this._displacement[index] += this._pairX[pair] * halfShift * sign;
        this._displacement[index + 1] += this._pairY[pair] * halfShift * sign;
        this._displacement[index + 2] += this._pairZ[pair] * halfShift * sign;
      };
      offset(i, -1);
      offset(j, 1);
    }

    for (const i of active) {
      const particle = particles[i];
      const offset = i * 3;
      particle.position.x += this._displacement[offset];
      particle.position.y += this._displacement[offset + 1];
      particle.position.z += this._displacement[offset + 2];

      let collisionNormal = null;
      if (player) {
        const closestY = Math.max(
          player.pos.y + 0.15,
          Math.min(particle.position.y, player.pos.y + player.height - 0.15)
        );
        let dx = particle.position.x - player.pos.x;
        let dy = particle.position.y - closestY;
        let dz = particle.position.z - player.pos.z;
        const minimumDistance = player.radius + 0.075;
        const distanceSq = dx * dx + dy * dy + dz * dz;
        if (distanceSq < minimumDistance * minimumDistance) {
          const distance = Math.sqrt(distanceSq) || 0.001;
          dx /= distance;
          dy /= distance;
          dz /= distance;
          particle.position.set(
            player.pos.x + dx * minimumDistance,
            closestY + dy * minimumDistance,
            player.pos.z + dz * minimumDistance
          );
          collisionNormal = new THREE.Vector3(dx, dy, dz);
        }
      }

      particle.velocity.copy(particle.position).sub(particle.previous).multiplyScalar(1 / dt);
      if (collisionNormal) {
        const inwardSpeed = particle.velocity.dot(collisionNormal);
        if (inwardSpeed < 0) particle.velocity.addScaledVector(collisionNormal, -inwardSpeed * 1.25);
      }
      const speedSq = particle.velocity.lengthSq();
      if (speedSq > 100) particle.velocity.multiplyScalar(10 / Math.sqrt(speedSq));
    }

    for (let pair = 0; pair < pairCount; pair++) {
      const i = this._pairI[pair];
      const j = this._pairJ[pair];
      const pi = particles[i];
      const pj = particles[j];
      const relativeSpeed = (pi.velocity.x - pj.velocity.x) * this._pairX[pair]
        + (pi.velocity.y - pj.velocity.y) * this._pairY[pair]
        + (pi.velocity.z - pj.velocity.z) * this._pairZ[pair];
      if (relativeSpeed <= 0) continue;
      const impulse = 0.04 * this._pairQ[pair] * relativeSpeed;
      pi.velocity.x -= impulse * this._pairX[pair];
      pi.velocity.y -= impulse * this._pairY[pair];
      pi.velocity.z -= impulse * this._pairZ[pair];
      pj.velocity.x += impulse * this._pairX[pair];
      pj.velocity.y += impulse * this._pairY[pair];
      pj.velocity.z += impulse * this._pairZ[pair];
    }
  }

  _updateSplashEffects(dt, player) {
    const stepCount = Math.min(4, Math.max(1, Math.ceil(dt * 60)));
    const stepDt = dt / stepCount;
    if (dt > 0) {
      for (let step = 0; step < stepCount; step++) {
        this._simulateSplashStep(stepDt, player);
      }
    }

    const matrix = this._splashMatrix;
    for (let i = 0; i < this._particles.length; i++) {
      const particle = this._particles[i];
      if (particle.life > 0) particle.life -= dt;
      if (particle.life <= 0) {
        matrix.scale.setScalar(0);
      } else {
        const fade = Math.min(1, particle.life / 0.16);
        matrix.position.copy(particle.position);
        matrix.scale.setScalar(0.55 + fade * 0.85);
      }
      matrix.updateMatrix();
      this._particleMesh.setMatrixAt(i, matrix.matrix);
    }
    this._particleMesh.instanceMatrix.needsUpdate = true;

    for (const ring of this._rings) {
      if (!ring.mesh.visible) continue;
      ring.age += dt;
      const t = Math.min(1, ring.age / ring.life);
      ring.mesh.scale.setScalar(0.16 + t * 1.8);
      ring.mesh.material.opacity = (1 - t) * 0.76;
      if (t >= 1) ring.mesh.visible = false;
    }
  }

  // ── Seed initial waves so the surface is never flat at startup ────────────
  _seedWaves() {
    for (let i = 0; i < 35; i++) {
      this._drop(Math.random(), Math.random(),
        0.03 + Math.random() * 0.03,
        (Math.random() > 0.5 ? 1 : -1) * 0.011);
      this._simStep();
    }
    this._normalStep();
    this._causticStep();
  }

  // ── Simulation operations ─────────────────────────────────────────────────
  _drop(x, y, r = 0.03, s = 0.012) {
    this._mDrop.uniforms.uTex.value      = this._sim.texture;
    this._mDrop.uniforms.uCenter.value.set(x, y);
    this._mDrop.uniforms.uRadius.value   = r;
    this._mDrop.uniforms.uStrength.value = s;
    this._sim.pass(this._mDrop);
  }

  _simStep() {
    this._mSim.uniforms.uTex.value = this._sim.texture;
    this._sim.pass(this._mSim);
  }

  _normalStep() {
    this._mNormal.uniforms.uTex.value = this._sim.texture;
    this._sim.pass(this._mNormal);
  }

  _causticStep() {
    this._causticMat.uniforms.uWater.value = this._sim.texture;
    this._causticMat.uniforms.uLightDir.value.copy(this.sunDir);
    this.renderer.setRenderTarget(this._causticRT);
    this.renderer.clear();
    this.renderer.render(this._causticScene, this._causticCamera);
    this.renderer.setRenderTarget(null);
  }

  // ── Public update (call every frame) ─────────────────────────────────────
  update(dt, camera, player, paused = false) {
    this._elapsed   += dt;
    this._dropTimer += dt;
    this._frame++;

    if (player && !player.fly) {
      const { x, y, z } = player.pos;
      const distance = this.riverDistance(x, z);
      const surfaceY = this.surface(x, z);
      const bodyY = y + Math.min((player.height || 1.8) * 0.45, 0.8);
      const previous = this._lastPlayer;
      if (!paused && previous) {
        const crossedSurface = previous.bodyY > previous.surfaceY + 0.1
          && bodyY <= surfaceY + 0.1
          && distance <= RIVER_WIDTH * 0.5;
        const enteredSubmerged = previous.distance > RIVER_WIDTH * 0.5
          && distance <= RIVER_WIDTH * 0.5
          && bodyY <= surfaceY + 0.1
          && (player.vel.y < -1 || player.justLanded);
        if (crossedSurface || enteredSubmerged) {
          const strength = Math.max(0.65, Math.min(1.8, Math.abs(player.vel.y) / 11));
          this._spawnSplash(x, surfaceY, z, strength);
        }
      }
      this._lastPlayer = { bodyY, surfaceY, distance };
    } else {
      this._lastPlayer = null;
    }
    this._updateSplashEffects(dt, player);

    // Periodic ripple injection
    if (this._simOk && this._dropTimer >= DROP_RATE) {
      this._dropTimer = 0;
      this._phase    += 0.6180339887; // golden ratio avoids sync

      const p  = this._phase % 1.0;
      const p2 = (this._phase + 0.382) % 1.0;

      // Primary flow disturbance
      this._drop(p, 0.15 + (Math.sin(this._elapsed * 0.72) * 0.5 + 0.5) * 0.65,
        0.022 + Math.sin(this._elapsed * 1.1) * 0.006, 0.009);

      // Secondary cross-current ripple
      this._drop(0.2 + p2 * 0.6, p2,
        0.014, 0.006);

      // Occasional larger disturbance (boulder / rapid)
      if ((this._frame % 7) === 0) {
        const a = this._elapsed * 0.38;
        this._drop(
          0.5 + Math.cos(a) * 0.28,
          0.35 + Math.sin(a * 1.3) * 0.22,
          0.042, 0.016);
      }
    }

    // Two simulation steps per frame (matches Wallace's reference)
    if (this._simOk) {
      this._simStep();
      this._simStep();
      this._normalStep();

      // Caustics every other frame
      if ((this._frame & 1) === 0) this._causticStep();
    }

    // Keep the lightweight water shader in sync with the scene and camera.
    const u = this._waterUni;
    u.uTime.value = this._elapsed;
    u.uSkyZenith.value.copy(this.skyZenith);
    u.uSkyHorizon.value.copy(this.skyHorizon);
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(this.sunColor);
    u.uDaylight.value = this.daylight;
    if (camera) u.uCameraPos.value.copy(camera.position);
    if (this.scene.fog) {
      u.uFogColor.value.copy(this.scene.fog.color);
      u.uFogDensity.value = this.scene.fog.density;
    }
  }

  // ── Lighting sync (called by World.setTimeOfDay) ──────────────────────────
  setSunLight(sunDir, sunColor, skyZenith, skyHorizon, daylight) {
    this.sunDir.copy(sunDir);
    this.sunColor.copy(sunColor);
    this.skyZenith.copy(skyZenith);
    this.skyHorizon.copy(skyHorizon);
    this.daylight = daylight;

    // Night-shift water colours
    const nightCol = new THREE.Color(0x0d1824);
    const dayShallow = new THREE.Color(0x315d57);
    const dayDeep    = new THREE.Color(0x112f34);
    this._waterUni.uShallowColor.value.lerpColors(nightCol, dayShallow, daylight);
    this._waterUni.uDeepColor.value.lerpColors(
      nightCol.clone().multiplyScalar(0.35), dayDeep, daylight);
  }

  dispose() {
    this._sim?.dispose();
    this._causticRT?.dispose();
    this.scene.remove(this._mesh);
    this.scene.remove(this._bed);
    this.scene.remove(this._banks);
    this._mesh.geometry.dispose();
    this._mesh.material.dispose();
    this._bed.geometry.dispose();
    this._bed.material.dispose();
    this._particleMesh.geometry.dispose();
    this._particleMesh.material.dispose();
    for (const ring of this._rings) {
      ring.mesh.geometry.dispose();
      ring.mesh.material.dispose();
    }
  }
}
