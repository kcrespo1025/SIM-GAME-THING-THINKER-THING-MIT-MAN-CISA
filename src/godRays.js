import * as THREE from 'three';

export class GodRayPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      depthBuffer: true,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    this.target.texture.colorSpace = THREE.NoColorSpace;
    this.target.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    this.target.depthTexture.format = THREE.DepthFormat;
    this.target.depthTexture.minFilter = THREE.NearestFilter;
    this.target.depthTexture.magFilter = THREE.NearestFilter;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.target.texture },
        tDepth: { value: this.target.depthTexture },
        uLightPosition: { value: new THREE.Vector2(-2, -2) },
        uIntensity: { value: 0 },
        uCloudCover: { value: 0.72 },
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        varying vec2 vUv;
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        uniform vec2 uLightPosition;
        uniform float uIntensity;
        uniform float uCloudCover;

        void main() {
          vec4 base = texture2D(tColor, vUv);
          vec2 toLight = uLightPosition - vUv;
          float shafts = 0.0;

          for (int i = 1; i <= 12; i++) {
            float t = float(i) / 12.0;
            vec2 sampleUv = vUv + toLight * t;
            float depth = texture2D(tDepth, sampleUv).r;
            float sky = smoothstep(0.9996, 1.0, depth);
            vec3 sampleColor = texture2D(tColor, sampleUv).rgb;
            float luminance = dot(sampleColor, vec3(0.2126, 0.7152, 0.0722));
            float skyLight = mix(0.48, 1.0, smoothstep(0.12, 0.7, luminance));
            shafts += sky * skyLight * (1.0 - t);
          }

          float distanceToLight = length(toLight);
          float fade = 1.0 - smoothstep(0.2, 1.0, distanceToLight);
          float clearAir = 1.0 - 0.62 * clamp(uCloudCover, 0.0, 1.0);
          float angle = atan(vUv.y - uLightPosition.y, vUv.x - uLightPosition.x);
          float beamWave = 0.5 + 0.5 * cos(angle * 11.0 + sin(angle * 3.0) * 0.45);
          float beamPattern = 0.35 + 0.9 * pow(beamWave, 6.0);
          vec3 rayColor = vec3(1.0, 0.83, 0.62);
          gl_FragColor = vec4(base.rgb + rayColor * shafts * beamPattern * (0.38 / 12.0) * uIntensity * fade * clearAir, base.a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      depthTest: false,
      depthWrite: false,
      toneMapped: true,
    });

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    this.camera.position.z = 1;
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
    this.resize();
  }

  resize() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(
      Math.max(1, Math.floor(size.x * 0.4)),
      Math.max(1, Math.floor(size.y * 0.4))
    );
  }

  render(scene, camera, light, intensity, cloudCover) {
    camera.updateMatrixWorld(true);
    const projectedLight = light.getWorldPosition(new THREE.Vector3()).project(camera);
    const onScreen = projectedLight.z > -1 && projectedLight.z < 1 &&
      Math.abs(projectedLight.x) < 1 && Math.abs(projectedLight.y) < 1;
    this.material.uniforms.uLightPosition.value.set(
      projectedLight.x * 0.5 + 0.5,
      projectedLight.y * 0.5 + 0.5
    );
    this.material.uniforms.uIntensity.value = onScreen ? intensity : 0;
    this.material.uniforms.uCloudCover.value = cloudCover;

    const toneMapping = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    try {
      this.renderer.setRenderTarget(this.target);
      this.renderer.render(scene, camera);
    } finally {
      this.renderer.setRenderTarget(null);
      this.renderer.toneMapping = toneMapping;
    }
    this.renderer.render(this.scene, this.camera);
  }
}
