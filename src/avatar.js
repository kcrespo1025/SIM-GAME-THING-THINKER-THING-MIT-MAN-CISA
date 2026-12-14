// Shared character avatar: normalises a Mixamo rig, retargets the Soldier clips,
// handles idle/walk/run blending and exposes a root node for Player/Companion.
import * as THREE from 'three';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

const PALETTES = {
  jeremiah: {
    shoes: 0x2a2724, pants: 0x3c4a5d, shirt: 0x9c4a35,
    skin: 0xb97f5c, hair: 0x241813, belt: 0x2b211b,
  },
  juan: {
    shoes: 0x272a28, pants: 0x35452f, shirt: 0x3c6482,
    skin: 0xb27954, hair: 0x1b1512, belt: 0x241e19,
  },
  ghali: {
    shoes: 0x2a2724, pants: 0x3b4354, shirt: 0x3e6b5b,
    skin: 0xa9734e, hair: 0x191310, belt: 0x28211b,
  },
};

function hash(i) {
  let n = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  n ^= n >>> 13;
  n = Math.imul(n, 0xc2b2ae35);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function mixColor(out, a, b, t) {
  out.copy(a).lerp(b, clamp(t, 0, 1));
  return out;
}

let fallbackPaletteTexture;

function makePaletteTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f1eee6';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(75,63,49,0.09)' : 'rgba(255,255,255,0.16)';
    ctx.fillRect(0, y, size, 1);
  }
  for (let x = 0; x < size; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(75,63,49,0.07)' : 'rgba(255,255,255,0.12)';
    ctx.fillRect(x, 0, 1, size);
  }

  for (let i = 0; i < 18000; i++) {
    const x = hash(i * 3 + 17) * size;
    const y = hash(i * 3 + 29) * size;
    const light = hash(i * 3 + 43) > 0.5;
    ctx.fillStyle = light ? 'rgba(255,255,255,0.13)' : 'rgba(66,53,40,0.08)';
    ctx.fillRect(x, y, 1 + hash(i * 3 + 71) * 2, 1);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(4, 4);
  texture.anisotropy = 8;
  return texture;
}

function textureHasImage(texture) {
  const image = texture?.image || texture?.source?.data;
  return !!image && (image.naturalWidth || image.videoWidth || image.width || 0) > 1;
}

// Keep FBX color/normal maps when present; use a woven fallback for exports
// whose linked texture files were not included.
function applyPalette(root, palette) {
  const box = new THREE.Box3().setFromObject(root);
  const minY = box.min.y, maxY = box.max.y;
  const span = Math.max(1e-5, maxY - minY);

  const shoes = new THREE.Color(palette.shoes);
  const pants = new THREE.Color(palette.pants);
  const shirt = new THREE.Color(palette.shirt);
  const skin  = new THREE.Color(palette.skin);
  const hair  = new THREE.Color(palette.hair);
  const belt  = new THREE.Color(palette.belt);
  const out   = new THREE.Color();
  const tmp   = new THREE.Color();
  const v     = new THREE.Vector3();

  root.updateMatrixWorld(true);
  const seen = new Set();

  root.traverse((o) => {
    if (!(o.isMesh || o.isSkinnedMesh)) return;
    const geo = o.geometry;
    if (!geo || !geo.attributes.position) return;

    const key = geo.uuid;
    if (!seen.has(key)) {
      seen.add(key);
      const pos = geo.attributes.position;
      const colors = new Float32Array(pos.count * 3);

      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        o.localToWorld(v);
        const t = clamp((v.y - minY) / span, 0, 1);
        const n = hash(i * 7 + 13);

        if (t < 0.055) {
          mixColor(out, shoes, pants, t / 0.055);
        } else if (t < 0.40) {
          out.copy(pants);
        } else if (t < 0.455) {
          mixColor(out, pants, belt, (t - 0.40) / 0.055);
        } else if (t < 0.495) {
          mixColor(out, belt, shirt, (t - 0.455) / 0.04);
        } else if (t < 0.655) {
          out.copy(shirt);
        } else if (t < 0.79) {
          // collar: fade shirt into skin
          mixColor(out, shirt, shirt, 0);
          tmp.copy(shirt).lerp(skin, 0.08);
          out.lerp(tmp, (t - 0.655) / 0.135);
        } else if (t < 0.815) {
          mixColor(out, shirt, skin, (t - 0.79) / 0.025);
        } else if (t < 0.925) {
          out.copy(skin);
        } else if (t < 0.955) {
          mixColor(out, skin, hair, (t - 0.925) / 0.03);
        } else {
          out.copy(hair);
        }

        // subtle weave / skin variation
        const shade = 0.9 + n * 0.18;
        out.multiplyScalar(shade);

        colors[i * 3]     = out.r;
        colors[i * 3 + 1] = out.g;
        colors[i * 3 + 2] = out.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    const sourceMaterials = Array.isArray(o.material) ? o.material : [o.material];
    const sourceMap = sourceMaterials.find((m) => textureHasImage(m?.map))?.map;
    const sourceNormal = sourceMaterials.find((m) => textureHasImage(m?.normalMap))?.normalMap;
    const map = sourceMap ? sourceMap.clone() : (fallbackPaletteTexture || (fallbackPaletteTexture = makePaletteTexture()));
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    const normalMap = sourceNormal ? sourceNormal.clone() : null;
    if (normalMap) normalMap.anisotropy = 8;

    const mat = new THREE.MeshStandardMaterial({
      map,
      normalMap,
      vertexColors: true,
      roughness: 0.82,
      metalness: 0.02,
    });
    mat.name = 'character-palette';
    o.material = mat;
  });
}

// Minimal SkeletonUtils.clone: clones a skinned hierarchy while sharing geometry
// and bind matrices, so several characters can use one cached source scene.
export function cloneSkinned(source) {
  const sourceLookup = new Map();
  const cloneLookup = new Map();
  const clone = source.clone();

  (function parallel(a, b) {
    sourceLookup.set(b, a);
    cloneLookup.set(a, b);
    for (let i = 0; i < a.children.length; i++) parallel(a.children[i], b.children[i]);
  })(source, clone);

  clone.traverse((node) => {
    if (!node.isSkinnedMesh) return;
    const src = sourceLookup.get(node);
    if (!src) return;
    node.skeleton = src.skeleton.clone();
    node.bindMatrix.copy(src.bindMatrix);
    node.skeleton.bones = src.skeleton.bones.map(b => cloneLookup.get(b) || b);
    node.bind(node.skeleton, node.bindMatrix);
  });

  return clone;
}

function detectFaceYaw(model) {
  const bone = {};
  model.traverse((o) => { if (o.isBone) bone[o.name] = o; });
  const l = bone.mixamorigLeftUpLeg;
  const r = bone.mixamorigRightUpLeg;
  const h = bone.mixamorigHips;
  const head = bone.mixamorigHead;
  if (!l || !r || !h || !head) return 0;

  const lp = l.getWorldPosition(new THREE.Vector3());
  const rp = r.getWorldPosition(new THREE.Vector3());
  const hp = h.getWorldPosition(new THREE.Vector3());
  const hd = head.getWorldPosition(new THREE.Vector3());
  const fwd = new THREE.Vector3().crossVectors(lp.sub(rp), hd.sub(hp));
  if (Math.hypot(fwd.x, fwd.z) < 1e-6) return 0;
  return Math.atan2(-fwd.x, fwd.z);
}

function isPlaceholderMesh(o) {
  return /^Icosphere/i.test(o.name || '') ||
         (o.isMesh && o.geometry?.attributes?.position?.count < 400 && /sphere/i.test(o.name || ''));
}

export class CharacterAvatar {
  constructor(sourceScene, animations, {
    height = 1.82,
    palette = null,
    textured = false,
    name = 'character',
  } = {}) {
    this.name = name;
    this.root = new THREE.Group();
    this.root.name = `avatar:${name}`;

    const model = cloneSkinned(sourceScene);

    // The FBX exports carry a giant invisible icosphere placeholder.
    const junk = [];
    model.traverse((o) => { if (isPlaceholderMesh(o)) junk.push(o); });
    for (const o of junk) o.parent?.remove(o);

    model.updateMatrixWorld(true);

    if (palette) applyPalette(model, PALETTES[palette] || PALETTES.jeremiah);

    // Materials: keep the scanned textures for character.glb, clone them so
    // player/companion instances don't fight over the same material objects.
    model.traverse((o) => {
      if (!(o.isMesh || o.isSkinnedMesh)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false;
      const fix = (m) => {
        if (!m) return m;
        const c = m.clone();
        if (c.map) {
          c.map.anisotropy = 8;
          c.map.colorSpace = THREE.SRGBColorSpace;
        }
        if (c.normalMap) c.normalMap.anisotropy = 8;
        return c;
      };
      if (!palette) o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
    });

    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {};
    for (const clip of animations) {
      const action = this.mixer.clipAction(clip);
      action.enabled = true;
      action.setEffectiveWeight(0);
      action.play();
      this.actions[clip.name] = action;
    }

    const idle = this.actions.Idle;
    if (idle) idle.setEffectiveWeight(1);
    this.mixer.update(0.0001);

    // The mixer just posed the rig, but bone matrices are only uploaded by the
    // renderer. Refresh them here so the normalisation measures the real pose.
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (o.isSkinnedMesh) {
        o.skeleton.update();
        o.boundingBox = null;
        o.boundingSphere = null;
      }
    });

    // face direction + normalised height from the now-posed model
    this.autoYaw = detectFaceYaw(model);
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = height / Math.max(0.001, size.y);
    this.scale = scale;

    const wrap = new THREE.Group();
    wrap.rotation.y = this.autoYaw;

    // pose group lets us squash/lean without disturbing normalisation
    this.pose = new THREE.Group();
    wrap.add(this.pose);

    const inner = new THREE.Group();
    inner.scale.setScalar(scale);
    inner.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    inner.add(model);
    this.pose.add(inner);

    this.root.add(wrap);
    this.model = model;

    this._speedSm = 0;
    this._wIdle = 1;
    this._wWalk = 0;
    this._wRun = 0;
    this._crouch = 0;
    this._air = 0;
    this._time = 0;

    let n = 0;
    model.traverse(o => { if (o.isBone) n++; });
    this.boneCount = n;
    this.height = height;
    this.ready = true;
  }

  get visible() { return this.root.visible; }
  set visible(v) { this.root.visible = v; }

  setCrouch(amount) {
    this._targetCrouch = clamp(amount, 0, 1);
  }

  update(dt, state = {}) {
    if (!this.ready) return;
    dt = Math.min(dt, 1 / 20);
    this._time += dt;

    const speed = Math.max(0, state.speed || 0);
    const grounded = state.grounded !== false;

    this._speedSm = lerp(this._speedSm, speed, 1 - Math.exp(-10 * dt));
    const sp = this._speedSm;

    let tIdle, tWalk, tRun;
    if (sp < 0.45) {
      tIdle = 1; tWalk = 0; tRun = 0;
    } else if (sp < 4.5) {
      const t = clamp((sp - 0.45) / 4.05, 0, 1);
      tIdle = 1 - t; tWalk = t; tRun = 0;
    } else {
      const t = clamp((sp - 4.5) / 3.8, 0, 1);
      tIdle = 0; tWalk = 1 - t; tRun = t;
    }

    if (!grounded) {
      // keep a readable running silhouette while airborne, but slow it down
      const air = clamp(Math.abs(state.vy || 0) / 8, 0, 1);
      tIdle = 0.55; tWalk = 0.25; tRun = 0.2 + air * 0.15;
    }

    const br = 1 - Math.exp(-9 * dt);
    this._wIdle = lerp(this._wIdle, tIdle, br);
    this._wWalk = lerp(this._wWalk, tWalk, br);
    this._wRun = lerp(this._wRun, tRun, br);

    this._setW('Idle', this._wIdle);
    this._setW('Walk', this._wWalk);
    this._setW('Run', this._wRun);

    const wa = this.actions.Walk;
    const ra = this.actions.Run;
    if (wa) wa.setEffectiveTimeScale(clamp(sp / 4.0, 0.35, 2.6));
    if (ra) ra.setEffectiveTimeScale(clamp(sp / 7.2, 0.35, 2.0));

    this._crouch = lerp(this._crouch, this._targetCrouch || 0, 1 - Math.exp(-12 * dt));
    this._air = lerp(this._air, grounded ? 0 : 1, 1 - Math.exp(-8 * dt));

    const lean = clamp(sp / 9, 0, 1) * 0.07 + this._air * 0.09;
    this.pose.rotation.x = lean;
    this.pose.scale.y = 1 - 0.20 * this._crouch;
    this.pose.position.y = -0.02 * this._crouch;

    this.mixer.update(dt);
  }

  _setW(name, w) {
    const a = this.actions[name];
    if (!a) return;
    a.enabled = true;
    a.setEffectiveWeight(w);
  }

  setTransform(position, facing) {
    this.root.position.copy(position);
    this.root.rotation.y = facing;
  }
}
