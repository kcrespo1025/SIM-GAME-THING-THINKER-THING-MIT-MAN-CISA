// Rig: a small FK/IK evaluator for an arbitrary humanoid skeleton.
//
// The FBX has a full Mixamo skeleton but zero animation stacks, so nothing here
// plays clips. Instead every frame we drive the skeleton directly:
//   - analytic two-bone IK for the legs (foot planting, stride, jump tuck)
//   - two-bone IK for the arms (swing, idle, jump pose)
//   - rig-space rotations for hips/spine/neck
// All pose math happens in "rig space" = the model root's local space, with
// targets expressed in the skeleton's own units, so it is independent of the
// FBX's unit scale (cm vs m) and of the bone-local axes Mixamo happens to use.
import * as THREE from 'three';

const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _foot = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _m4 = new THREE.Matrix4();

// Mixamo renames bones to `mixamorigHips` (colon stripped by three's sanitizer),
// other exporters keep `mixamorig:Hips` or a namespaced suffix. Normalise all.
const norm = (name) => String(name).replace(/^mixamorig/i, '').replace(/[:_]/g, '').toLowerCase();

export class Rig {
  constructor(model) {
    this.model = model;
    this.nodes = [];
    this.byName = new Map();
    this.ready = false;
    this._build();
  }

  _build() {
    const model = this.model;
    model.updateMatrixWorld(true);

    const rootScale = new THREE.Vector3();
    model.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), rootScale);
    const rootS = Math.max(1e-6, rootScale.x);

    const invRoot = _m4.copy(model.matrixWorld).invert().clone();
    const bones = [];
    model.traverse((o) => { if (o.isBone) bones.push(o); });
    if (!bones.length) throw new Error('no bones in model');
    this.bones = bones;

    for (const bone of bones) {
      const node = {
        bone,
        parent: -1,
        bindPos: bone.position.clone(),
        localPos: bone.position.clone(),
        bindQuat: bone.quaternion.clone(),
        quat: bone.quaternion.clone(),
        worldPos: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        children: [],
        scale: 1,
        len: 0,
        bindDir: new THREE.Vector3(),
        framePos: new THREE.Vector3(),
        frameQuat: new THREE.Quaternion(),
      };

      let p = bone.parent;
      while (p && !p.isBone) p = p.parent;
      if (p) {
        node.parent = this.byName.get(norm(p.name));
      } else {
        p = bone.parent;
        if (p && p !== model) {
          const mat = new THREE.Matrix4().multiplyMatrices(invRoot, p.matrixWorld);
          mat.decompose(node.framePos, node.frameQuat, new THREE.Vector3());
        }
      }

      bone.getWorldScale(_s);
      node.scale = _s.x / rootS;

      this.byName.set(norm(bone.name), this.nodes.length);
      this.nodes.push(node);
    }

    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      if (n.parent >= 0) this.nodes[n.parent].children.push(i);
    }
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const c = n.children[0];
      if (c === undefined) continue;
      const child = this.nodes[c];
      n.len = child.localPos.length() * child.scale;
      n.bindDir.copy(child.localPos).normalize().applyQuaternion(n.bindQuat);
    }

    this.evalAll();

    // ground contact for the bind pose. The toe end is the best bone-based
    // estimate; Companion overrides this with the mesh bounds when it has them.
    const footIdx = this.find('lefttoeend', 'lefttoebase', 'leftfoot');
    this.groundY = footIdx >= 0 ? this.nodes[footIdx].worldPos.y - 0.001 : 0;
    this.hipsIdx = this.find('hips');
    this.hipsRestY = this.hipsIdx >= 0 ? this.nodes[this.hipsIdx].worldPos.y : 0;

    this.ready = true;
  }

  // Rig units, model-local space. Called once the real mesh bounds are known.
  setGroundY(y) {
    this.groundY = y;
  }

  find(...names) {
    for (const n of names) {
      const i = this.byName.get(norm(n));
      if (i !== undefined) return i;
    }
    return -1;
  }

  _eval(i) {
    const n = this.nodes[i];
    const pq = n.parent >= 0 ? this.nodes[n.parent].worldQuat : n.frameQuat;
    const pp = n.parent >= 0 ? this.nodes[n.parent].worldPos : n.framePos;
    n.worldQuat.copy(pq).multiply(n.quat);
    n.worldPos.copy(n.localPos).multiplyScalar(n.scale).applyQuaternion(pq).add(pp);
  }

  evalAll() { for (let i = 0; i < this.nodes.length; i++) this._eval(i); }

  evalSubtree(i) {
    this._eval(i);
    for (const c of this.nodes[i].children) this.evalSubtree(c);
  }

  reset() {
    for (const n of this.nodes) {
      n.quat.copy(n.bindQuat);
      n.localPos.copy(n.bindPos);
    }
  }

  restore() {
    for (const n of this.nodes) n.quat.copy(n.bindQuat);
  }

  // Hips translation, in rig units.
  setHipsOffset(x, y, z) {
    const n = this.nodes[this.hipsIdx];
    _v.set(x, y, z).applyQuaternion(_q.copy(n.frameQuat).invert()).divideScalar(n.scale);
    n.localPos.copy(n.bindPos).add(_v);
  }

  // Extra rotation applied in rig space (x = pitch, y = yaw, z = roll).
  rotateRig(i, x, y, z) {
    if (i < 0) return;
    const n = this.nodes[i];
    const pq = n.parent >= 0 ? this.nodes[n.parent].worldQuat : n.frameQuat;
    _e.set(x, y, z, 'XYZ');
    _q.setFromEuler(_e);
    _q2.copy(pq).invert().multiply(_q).multiply(pq);
    n.quat.copy(_q2).multiply(n.bindQuat);
  }

  // Point this bone's first child at `target` (rig space).
  aim(i, target) {
    if (i < 0) return;
    const n = this.nodes[i];
    if (n.children.length === 0) return;
    const pq = n.parent >= 0 ? this.nodes[n.parent].worldQuat : n.frameQuat;
    _v.copy(target).sub(n.worldPos);
    if (_v.lengthSq() < 1e-12) return;
    _v.normalize().applyQuaternion(_q.copy(pq).invert());
    _q2.setFromUnitVectors(n.bindDir, _v);
    n.quat.copy(_q2).multiply(n.bindQuat);
    n.worldQuat.copy(pq).multiply(n.quat);
  }

  // Analytic two-bone IK: upper -> lower -> effector.
  solve2Bone(upper, lower, target, poleDir) {
    if (upper < 0 || lower < 0) return null;
    const u = this.nodes[upper];
    const l = this.nodes[lower];
    const L1 = u.len, L2 = l.len;
    if (L1 <= 0 || L2 <= 0) return null;

    _v.copy(target).sub(u.worldPos);
    let d = _v.length();
    if (d < 1e-6) _v.set(0, -1, 0);
    _dir.copy(_v).normalize();

    const dmin = Math.abs(L1 - L2) + 1e-3;
    const dmax = L1 + L2 - 1e-3;
    d = Math.min(Math.max(d, dmin), dmax);

    _pole.copy(poleDir).addScaledVector(_dir, -poleDir.dot(_dir));
    if (_pole.lengthSq() < 1e-8) {
      _pole.set(0, 0, 1).addScaledVector(_dir, -_dir.z);
      if (_pole.lengthSq() < 1e-8) _pole.set(0, 1, 0).addScaledVector(_dir, -_dir.y);
    }
    _pole.normalize();

    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));

    _knee.copy(u.worldPos).addScaledVector(_dir, a).addScaledVector(_pole, h);
    _foot.copy(u.worldPos).addScaledVector(_dir, d);

    this.aim(upper, _knee);
    this._eval(lower);
    this.aim(lower, _foot);
    this._eval(lower);
    for (const c of this.nodes[lower].children) this.evalSubtree(c);

    return _foot;
  }

  writeBack() {
    for (const n of this.nodes) {
      n.bone.quaternion.copy(n.quat);
      if (n.localPos.distanceToSquared(n.bindPos) > 1e-12) {
        n.bone.position.copy(n.localPos);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Procedural locomotion: idle / walk / run / jump / fall / land / crouch.
// ---------------------------------------------------------------------------

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class Locomotion {
  constructor(rig, { metersPerUnit = 1 } = {}) {
    this.rig = rig;
    this.mpp = metersPerUnit;        // meters per rig unit
    this.phase = 0;
    this.time = 0;
    this.runBlend = 0;
    this.landTimer = 0;
    this.crouchBlend = 0;
    this.airBlend = 0;
    this.speedSm = 0;
    this.vySm = 0;
    this.groundY = rig.groundY;
    this.hipsRestY = rig.hipsRestY;

    this.i = {
      hips: rig.find('hips'),
      spine: rig.find('spine'),
      spine1: rig.find('spine1'),
      spine2: rig.find('spine2'),
      neck: rig.find('neck'),
      head: rig.find('head'),

      lShoulder: rig.find('leftshoulder'),
      lArm: rig.find('leftarm'),
      lForeArm: rig.find('leftforearm'),
      lHand: rig.find('lefthand'),
      rShoulder: rig.find('rightshoulder'),
      rArm: rig.find('rightarm'),
      rForeArm: rig.find('rightforearm'),
      rHand: rig.find('righthand'),

      lUpLeg: rig.find('leftupleg'),
      lLeg: rig.find('leftleg'),
      lFoot: rig.find('leftfoot'),
      lToe: rig.find('lefttoebase'),
      rUpLeg: rig.find('rightupleg'),
      rLeg: rig.find('rightleg'),
      rFoot: rig.find('rightfoot'),
      rToe: rig.find('righttoebase'),
    };
  }

  // meters -> rig units
  M(meters) { return meters / this.mpp; }

  update(dt, p) {
    const rig = this.rig;
    const I = this.i;
    if (!rig.ready) return;
    dt = Math.min(dt, 1 / 20);
    this.time += dt;

    const speed = p.speed;
    this.speedSm = lerp(this.speedSm, speed, 1 - Math.exp(-12 * dt));
    this.vySm = lerp(this.vySm, p.vy, 1 - Math.exp(-14 * dt));

    const runTarget = smoothstep(3.2, 6.4, this.speedSm);
    this.runBlend = lerp(this.runBlend, runTarget, 1 - Math.exp(-8 * dt));

    const crouchTarget = p.crouch ? 1 : 0;
    this.crouchBlend = lerp(this.crouchBlend, crouchTarget, 1 - Math.exp(-10 * dt));

    const airTarget = p.grounded ? 0 : 1;
    this.airBlend = lerp(this.airBlend, airTarget, 1 - Math.exp(-14 * dt));

    if (p.grounded && p.justLanded) this.landTimer = clamp(Math.abs(p.impact) / 9, 0.18, 0.5);
    this.landTimer = Math.max(0, this.landTimer - dt);

    // gait phase: one full cycle per stride pair
    const strideLen = lerp(1.35, 2.35, this.runBlend);
    const cadence = this.speedSm / strideLen;
    this.phase += cadence * Math.PI * 2 * dt;
    if (this.phase > Math.PI * 2) this.phase -= Math.PI * 2;

    const g = this.groundY;
    const M = (m) => this.M(m);

    const idle = 1 - smoothstep(0.05, 1.1, this.speedSm);
    const amp = smoothstep(0.1, 2.2, this.speedSm);       // stride engagement
    const bounce = Math.sin(this.phase * 2);

    rig.reset();
    rig.evalAll();

    // ---- hips ------------------------------------------------------------
    const bobAmp = lerp(0.022, 0.075, this.runBlend) * amp;
    const landDip = this.landTimer > 0
      ? Math.sin((1 - this.landTimer / 0.5) * Math.PI) * lerp(0.06, 0.2, this.runBlend)
      : 0;

    let hipsY = this.hipsRestY
      - M(0.012) * amp
      - M(bobAmp) * (0.5 - 0.5 * Math.cos(this.phase * 2)) * 1.0
      - M(landDip)
      - M(0.42) * this.crouchBlend
      + M(0.03) * Math.sin(this.time * 1.6) * idle
      + Math.sin(this.time * 0.42 * Math.PI * 2) * M(0.004) * idle;  // breathing lift

    const hipsX = M(0.028) * Math.sin(this.phase) * amp;
    const hipsZ = M(0.01) * Math.cos(this.phase) * amp;

    rig.setHipsOffset(hipsX, hipsY - this.hipsRestY, hipsZ);
    rig.rotateRig(I.hips,
      M(0.05) * amp,                        // slight forward tilt
      0.16 * Math.sin(this.phase) * amp,    // pelvis yaw
      -0.05 * Math.sin(this.phase) * amp    // pelvis roll
    );
    rig.evalSubtree(I.hips);

    // ---- spine -----------------------------------------------------------
    const lean = M(0.06) * amp + M(0.22) * this.runBlend + M(0.3) * this.crouchBlend;
    const breathe = Math.sin(this.time * 0.42 * Math.PI * 2) * M(0.008) * idle;
    rig.rotateRig(I.spine, lean * 0.35 + breathe, 0, 0.02 * Math.sin(this.phase) * amp);
    rig.evalSubtree(I.spine);
    rig.rotateRig(I.spine1, lean * 0.4 + breathe * 1.2, 0, 0.015 * Math.sin(this.phase) * amp);
    rig.evalSubtree(I.spine1);
    rig.rotateRig(I.spine2,
      lean * 0.25 + breathe * 0.8,
      -0.2 * Math.sin(this.phase) * amp,    // counter-rotate shoulders
      -0.03 * Math.sin(this.phase) * amp
    );
    rig.evalSubtree(I.spine2);

    // ---- head ------------------------------------------------------------
    rig.rotateRig(I.neck, -lean * 0.5 + M(0.01) * Math.sin(this.time * 2.1), 0.03 * Math.sin(this.time * 0.9) * idle, 0);
    rig.evalSubtree(I.neck);
    rig.rotateRig(I.head, -lean * 0.45, 0, 0);
    rig.evalSubtree(I.head);

    // ---- legs ------------------------------------------------------------
    const stride = M(lerp(0.42, 0.72, this.runBlend)) * amp;
    const lift = M(lerp(0.12, 0.26, this.runBlend));
    const stance = lerp(0.62, 0.42, this.runBlend);  // fraction of cycle on ground
    const hipWidth = M(0.1);
    const tuck = M(0.34) * clamp((this.airBlend - 0.05) * 1.15, 0, 1) * (1 - clamp(-this.vySm / 8, 0, 1));

    for (const side of [-1, 1]) {
      const up = side < 0 ? I.lUpLeg : I.rUpLeg;
      const low = side < 0 ? I.lLeg : I.rLeg;
      const ft = side < 0 ? I.lFoot : I.rFoot;

      const ph = (this.phase + (side < 0 ? 0 : Math.PI)) % (Math.PI * 2);
      const cyc = ph / (Math.PI * 2);            // 0..1
      const inStance = cyc < stance;

      let fz, fy, fx;
      if (this.airBlend > 0.01) {
        // airborne: tuck up, splay slightly
        const hang = clamp(-this.vySm / 9, 0, 1);
        fz = M(side < 0 ? 0.04 : 0.1) * (1 - hang) + stride * 0.35 * Math.sin(this.phase + (side < 0 ? 0 : Math.PI));
        fy = g + tuck * (1 - hang * 0.7) + hang * M(0.02);
        fx = side * hipWidth;
      } else if (inStance) {
        const t = cyc / stance;                  // 0..1 across stance
        fz = stride * (1 - 2 * t);
        fy = g;
        fx = side * hipWidth;
      } else {
        const t = (cyc - stance) / (1 - stance);
        const s = clamp(t, 0, 1);
        fz = stride * (-1 + 2 * s);
        fy = g + Math.sin(Math.PI * s) * lift;
        fx = side * hipWidth * 0.92;
      }

      // crouch: wider, further under
      if (this.crouchBlend > 0.001) {
        fx = lerp(fx, side * hipWidth * 1.35, this.crouchBlend);
        fz = lerp(fz, M(0.04) * (side < 0 ? -1 : 1), this.crouchBlend);
        fy = lerp(fy, g, this.crouchBlend);
      }

      _v.set(fx, fy, fz);
      _pole.set(side * M(0.22), fy + M(0.2), M(0.55 + 0.6 * this.runBlend));

      rig.solve2Bone(up, low, _v, _pole);

      // foot orientation: flat on ground, toe-off in swing, level in air
      const footBone = rig.nodes[ft];
      if (footBone) {
        const pitch = this.airBlend * M(0.1);
        _foot.copy(footBone.worldPos);
        _foot.z += M(0.16);
        _foot.y -= pitch;
        if (!inStance && this.airBlend < 0.2) _foot.y -= M(0.06) * Math.sin(Math.PI * clamp((cyc - stance) / (1 - stance), 0, 1));
        rig.aim(ft, _foot);
        rig.evalSubtree(ft);
      }
    }

    // ---- arms ------------------------------------------------------------
    const swing = M(lerp(0.1, 0.34, this.runBlend)) * amp;
    const armOut = M(lerp(0.1, 0.05, this.runBlend));

    for (const side of [-1, 1]) {
      const shoulder = side < 0 ? I.lShoulder : I.rShoulder;
      const up = side < 0 ? I.lArm : I.rArm;
      const low = side < 0 ? I.lForeArm : I.rForeArm;
      if (up < 0 || low < 0) continue;

      rig.rotateRig(shoulder, M(0.02), 0, side * M(0.03));
      rig.evalSubtree(shoulder);

      const shoulderNode = rig.nodes[up];
      const reach = (shoulderNode.len + rig.nodes[low].len) * 0.9;

      const ph = this.phase + (side < 0 ? Math.PI : 0);
      const swingFwd = Math.sin(ph) * swing;
      const idleSway = Math.sin(this.time * 1.5 + side) * M(0.012) * idle;

      // in the air the arms come up and out
      const airUp = M(0.55) * this.airBlend;
      const airOut = M(0.28) * this.airBlend;

      _v.copy(shoulderNode.worldPos);
      _v.x += side * (armOut + airOut);
      _v.y -= reach * (0.78 - 0.35 * this.airBlend) - airUp * 0.35;
      _v.z += swingFwd + idleSway - M(0.04) * this.runBlend;

      // crouch: hands forward for balance
      _v.z += M(0.16) * this.crouchBlend;
      _v.y += M(0.1) * this.crouchBlend;

      _dir.set(side * M(0.35), 0, M(0.9));
      rig.solve2Bone(up, low, _v, _dir);
    }

    rig.writeBack();
    this.state = this._stateName(p);
  }

  _stateName(p) {
    if (!p.grounded) return this.vySm > 0.4 ? 'jump' : 'fall';
    if (p.crouch) return this.speedSm > 0.3 ? 'crouch-walk' : 'crouch';
    if (this.speedSm < 0.12) return 'idle';
    if (this.speedSm < 3.2) return 'walk';
    return 'run';
  }
}
