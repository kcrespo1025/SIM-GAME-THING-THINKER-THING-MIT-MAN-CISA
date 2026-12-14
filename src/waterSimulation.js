import * as THREE from 'three';

// Heightfield ripple simulation inspired by Evan Wallace's WebGL Water demo:
// https://github.com/evanw/webgl-water (Copyright 2011 Evan Wallace, MIT).
const SIM_SIZE = 256;
const MAX_DROPS = 8;
const X_MIN = -90;
const X_MAX = -20;
const Z_MIN = -125;
const Z_MAX = 25;

const SIM_VERTEX = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const SIM_DROP_FRAGMENT = /* glsl */`
  precision highp float;
  uniform sampler2D uState;
  uniform vec4 uDrops[8];
  uniform float uDropStrengths[8];
  uniform int uDropCount;
  varying vec2 vUv;

  void main() {
    vec4 info = texture2D(uState, vUv);
    for (int i = 0; i < 8; i++) {
      if (i >= uDropCount) break;
      vec2 ellipse = (vUv - uDrops[i].xy) / max(uDrops[i].zw, vec2(0.00001));
      float drop = max(0.0, 1.0 - length(ellipse));
      drop = 0.5 - cos(drop * 3.14159265359) * 0.5;
      info.r += drop * uDropStrengths[i];
    }
    gl_FragColor = info;
  }
`;

const SIM_STEP_FRAGMENT = /* glsl */`
  precision highp float;
  uniform sampler2D uState;
  uniform vec2 uTexel;
  varying vec2 vUv;

  void main() {
    vec4 info = texture2D(uState, vUv);
    float leftHeight = texture2D(uState, vUv - vec2(uTexel.x, 0.0)).r;
    float rightHeight = texture2D(uState, vUv + vec2(uTexel.x, 0.0)).r;
    float downHeight = texture2D(uState, vUv - vec2(0.0, uTexel.y)).r;
    float upHeight = texture2D(uState, vUv + vec2(0.0, uTexel.y)).r;
    float average = (leftHeight + rightHeight + downHeight + upHeight) * 0.25;
    info.g = (info.g + (average - info.r) * 2.0) * 0.995;
    info.r += info.g;

    vec3 dx = vec3(uTexel.x, rightHeight - info.r, 0.0);
    vec3 dy = vec3(0.0, upHeight - info.r, uTexel.y);
    info.ba = normalize(cross(dy, dx)).xz;
    gl_FragColor = info;
  }
`;

export class WaterSimulation {
  constructor() {
    this.enabled = false;
    this.accumulator = 0;
    this.drops = [];
    this.targetA = null;
    this.targetB = null;
    this.state = null;
    this.scene = null;
    this.camera = null;
    this.dropMaterial = null;
    this.stepMaterial = null;
    this.quad = null;
    this._initialize();
  }

  _initialize() {
    const targetOptions = {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    };
    this.targetA = new THREE.WebGLRenderTarget(SIM_SIZE, SIM_SIZE, targetOptions);
    this.targetB = new THREE.WebGLRenderTarget(SIM_SIZE, SIM_SIZE, targetOptions);
    this.targetA.texture.colorSpace = THREE.NoColorSpace;
    this.targetB.texture.colorSpace = THREE.NoColorSpace;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.dropMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX,
      fragmentShader: SIM_DROP_FRAGMENT,
      uniforms: {
        uState: { value: this.targetA.texture },
        uDrops: { value: Array.from({ length: MAX_DROPS }, () => new THREE.Vector4()) },
        uDropStrengths: { value: new Float32Array(MAX_DROPS) },
        uDropCount: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.stepMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX,
      fragmentShader: SIM_STEP_FRAGMENT,
      uniforms: {
        uState: { value: this.targetA.texture },
        uTexel: { value: new THREE.Vector2(1 / SIM_SIZE, 1 / SIM_SIZE) },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.dropMaterial);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.state = this.targetA;
  }

  get texture() {
    return this.state?.texture || null;
  }

  uvAt(x, z, target = new THREE.Vector2()) {
    return target.set(
      (x - X_MIN) / (X_MAX - X_MIN),
      (z - Z_MIN) / (Z_MAX - Z_MIN)
    );
  }

  addDrop(x, z, radius = 0.8, strength = 0.12) {
    if (x < X_MIN || x > X_MAX || z < Z_MIN || z > Z_MAX) return;
    if (this.drops.length >= MAX_DROPS) this.drops.shift();
    this.drops.push({
      x: (x - X_MIN) / (X_MAX - X_MIN),
      y: (z - Z_MIN) / (Z_MAX - Z_MIN),
      radiusX: radius / (X_MAX - X_MIN),
      radiusY: radius / (Z_MAX - Z_MIN),
      strength,
    });
  }

  _renderPass(renderer, material, target) {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
    const previous = this.state;
    this.state = target;
    return previous;
  }

  _applyDrops(renderer) {
    const count = Math.min(this.drops.length, MAX_DROPS);
    const dropUniforms = this.dropMaterial.uniforms;
    dropUniforms.uState.value = this.state.texture;
    dropUniforms.uDropCount.value = count;
    for (let i = 0; i < count; i++) {
      const drop = this.drops[i];
      dropUniforms.uDrops.value[i].set(drop.x, drop.y, drop.radiusX, drop.radiusY);
      dropUniforms.uDropStrengths.value[i] = drop.strength;
    }
    const next = this.state === this.targetA ? this.targetB : this.targetA;
    this._renderPass(renderer, this.dropMaterial, next);
    this.drops.length = 0;
  }

  _step(renderer) {
    const stepUniforms = this.stepMaterial.uniforms;
    stepUniforms.uState.value = this.state.texture;
    const next = this.state === this.targetA ? this.targetB : this.targetA;
    this._renderPass(renderer, this.stepMaterial, next);
  }

  update(renderer, dt) {
    if (!this.enabled || !renderer) return;

    const previousTarget = renderer.getRenderTarget();
    try {
      if (this.drops.length) this._applyDrops(renderer);

      this.accumulator = Math.min(this.accumulator + Math.min(dt, 0.1), 0.1);
      const fixedStep = 1 / 30;
      let updates = 0;
      while (this.accumulator >= fixedStep && updates < 3) {
        this._step(renderer);
        this._step(renderer);
        this.accumulator -= fixedStep;
        updates++;
      }
    } finally {
      renderer.setRenderTarget(previousTarget);
    }
  }

  enable(renderer) {
    const canRenderHalfFloat = renderer.capabilities.isWebGL2
      && (
        renderer.extensions.has('EXT_color_buffer_float')
        || renderer.extensions.has('EXT_color_buffer_half_float')
      );
    if (!canRenderHalfFloat) return false;

    const previousTarget = renderer.getRenderTarget();
    try {
      for (const target of [this.targetA, this.targetB]) {
        renderer.setRenderTarget(target);
        renderer.clear(true, false, false);
      }
      this.state = this.targetA;
      this.enabled = true;
      return true;
    } finally {
      renderer.setRenderTarget(previousTarget);
    }
  }
}
