// Retarget Mixamo-style clips authored on one skeleton (Soldier.glb: Z-up, cm,
// rotated/scaled root node) onto another with the same bone names but a
// different rest pose and unit system (character.glb: Y-up, metres).
//
// Why this is needed: both rigs use identical bone names, but
//   * rest rotations differ per bone (hips, legs, shoulders...), and
//   * position tracks are in the source's units/space (hips z ≈ 100).
// Applying the raw clips flings the skeleton ~170 units away from its mesh.
//
// Method (rotation tracks):  q_t = C · (q_s · R_s⁻¹) · C⁻¹ · R_t
//   R_s / R_t : source / target local rest rotation of the bone
//   C = P_t⁻¹ · G · P_s : maps the source parent frame into the target parent
//   frame (P = parent's world rest rotation, G = source→target model-space
//   rotation derived from each rig's rest-pose up / lateral axes).
// At the rest pose this returns exactly R_t, so a bind pose stays a bind pose.
//
// Position tracks are dropped, except the hips: only its *vertical* motion
// (bob) is kept, scaled by leg-length ratio. Horizontal travel is discarded so
// clips play in place and the companion's own movement drives locomotion.
import * as THREE from 'three';

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const ROLL_NEUTRAL_BONES = new Set([
  'mixamorigHips',
  'mixamorigSpine',
  'mixamorigSpine1',
  'mixamorigSpine2',
  'mixamorigNeck',
  'mixamorigHead',
]);

function removeTwist(q, axis) {
  const projection = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  const twist = new THREE.Quaternion(
    axis.x * projection,
    axis.y * projection,
    axis.z * projection,
    q.w
  );
  if (twist.lengthSq() > 1e-10) q.multiply(twist.normalize().invert());
  return q;
}

function boneMap(root) {
  const m = {};
  root.traverse((o) => { if (o.isBone || o.type === 'Bone') m[o.name] = o; });
  return m;
}

function worldQuat(o) {
  return o.getWorldQuaternion(new THREE.Quaternion());
}

function worldPos(o) {
  return o.getWorldPosition(new THREE.Vector3());
}

// Orthonormal basis (lateral = character's left, up, forward) from rest pose.
function restBasis(bones) {
  const hips  = worldPos(bones.mixamorigHips);
  const head  = worldPos(bones.mixamorigHead);
  const lLeg  = worldPos(bones.mixamorigLeftUpLeg);
  const rLeg  = worldPos(bones.mixamorigRightUpLeg);
  const up    = head.clone().sub(hips).normalize();
  let lat     = lLeg.clone().sub(rLeg);
  lat.addScaledVector(up, -lat.dot(up)).normalize();   // make ⟂ up
  const fwd   = new THREE.Vector3().crossVectors(lat, up).normalize();
  const m     = new THREE.Matrix4().makeBasis(lat, up, fwd);
  return {
    quat: new THREE.Quaternion().setFromRotationMatrix(m),
    hipsY: hips.y,
    up,
    forward: fwd,
  };
}

export function retargetClips(targetRoot, sourceRoot, clips) {
  targetRoot.updateMatrixWorld(true);
  sourceRoot.updateMatrixWorld(true);

  const tb = boneMap(targetRoot);
  const sb = boneMap(sourceRoot);

  for (const n of ['mixamorigHips', 'mixamorigHead', 'mixamorigLeftUpLeg', 'mixamorigRightUpLeg']) {
    if (!tb[n] || !sb[n]) {
      console.warn('[sim] retarget: missing bone', n, '- using clips unmodified');
      return clips;
    }
  }

  const bt = restBasis(tb);
  const bs = restBasis(sb);
  // G: source model space -> target model space
  const G = bt.quat.clone().multiply(bs.quat.clone().invert());

  // Per-bone rest data
  const rest = {};
  for (const name of Object.keys(tb)) {
    const s = sb[name];
    if (!s) continue;
    const t = tb[name];
    const Pt = t.parent ? worldQuat(t.parent) : new THREE.Quaternion();
    const Ps = s.parent ? worldQuat(s.parent) : new THREE.Quaternion();
    const C  = Pt.clone().invert().multiply(G).multiply(Ps);
    rest[name] = {
      Rs: s.quaternion.clone(),
      Rt: t.quaternion.clone(),
      C,
      Cinv: C.clone().invert(),
      Pt, Ps,
    };
  }

  // Hips vertical-bob mapping
  const hipsT = tb.mixamorigHips, hipsS = sb.mixamorigHips;
  const hipScale = bt.hipsY / Math.max(1e-6, bs.hipsY);        // unit + leg-length ratio
  const tgtParentScale = Math.max(1e-6, hipsT.parent
    ? hipsT.parent.getWorldScale(new THREE.Vector3()).x
    : 1);                                                       // FBX rigs often sit under a huge scale
  const srcParentScale = (hipsS.parent ? hipsS.parent.getWorldScale(new THREE.Vector3()).x : 1);
  const srcParentQuat  = rest.mixamorigHips.Ps;
  const srcRestModel   = _v.copy(hipsS.position).multiplyScalar(srcParentScale)
                           .applyQuaternion(srcParentQuat).clone();
  const upT = bt.up;                                           // target model-space up

  const out = [];
  for (const clip of clips) {
    const tracks = [];
    for (const tr of clip.tracks) {
      const dot = tr.name.lastIndexOf('.');
      const bone = tr.name.slice(0, dot);
      const prop = tr.name.slice(dot + 1);
      const r = rest[bone];
      if (!r) continue;                                        // bone not on target

      if (prop === 'quaternion') {
        const vals = new Float32Array(tr.values.length);
        const upInParent = bone === 'mixamorigHips'
          ? bt.up.clone().applyQuaternion(r.Pt.clone().invert()).normalize()
          : null;
        for (let i = 0; i < tr.values.length; i += 4) {
          _q.set(tr.values[i], tr.values[i + 1], tr.values[i + 2], tr.values[i + 3]);
          const qt = r.C.clone()
            .multiply(_q.multiply(r.Rs.clone().invert()))
            .multiply(r.Cinv)
            .multiply(r.Rt);
          if (upInParent) {
            const delta = qt.multiply(r.Rt.clone().invert());
            removeTwist(delta, upInParent);
            qt.copy(delta.multiply(r.Rt));
          }
          vals[i] = qt.x; vals[i + 1] = qt.y; vals[i + 2] = qt.z; vals[i + 3] = qt.w;
        }
        tracks.push(new THREE.QuaternionKeyframeTrack(tr.name, tr.times.slice(), vals));
      } else if (prop === 'position' && bone === 'mixamorigHips') {
        const vals = new Float32Array(tr.values.length);
        const PtInv = r.Pt.clone().invert();
        for (let i = 0; i < tr.values.length; i += 3) {
          // source hips offset in source model space (metres), minus its rest offset
          const d = new THREE.Vector3(tr.values[i], tr.values[i + 1], tr.values[i + 2])
            .multiplyScalar(srcParentScale).applyQuaternion(srcParentQuat).sub(srcRestModel);
          d.applyQuaternion(G).multiplyScalar(hipScale);
          // keep only vertical motion (in place)
          const h = d.dot(upT);
          const dt = upT.clone().multiplyScalar(h).applyQuaternion(PtInv).divideScalar(tgtParentScale);
          vals[i]     = hipsT.position.x + dt.x;
          vals[i + 1] = hipsT.position.y + dt.y;
          vals[i + 2] = hipsT.position.z + dt.z;
        }
        tracks.push(new THREE.VectorKeyframeTrack(tr.name, tr.times.slice(), vals));
      }
      // all other position / scale tracks are intentionally dropped
    }
    out.push(new THREE.AnimationClip(clip.name, clip.duration, tracks));
  }
  for (const clip of out) {
    for (const tr of clip.tracks) {
      const name = tr.name.slice(0, tr.name.lastIndexOf('.'));
      if (!ROLL_NEUTRAL_BONES.has(name) || !tr.name.endsWith('.quaternion')) continue;
      const r = rest[name];
      const forwardInParent = bt.forward.clone()
        .applyQuaternion(r.Pt.clone().invert())
        .normalize();
      for (let i = 0; i < tr.values.length; i += 4) {
        _q.set(tr.values[i], tr.values[i + 1], tr.values[i + 2], tr.values[i + 3]);
        const delta = _q.clone().multiply(r.Rt.clone().invert());
        removeTwist(delta, forwardInParent);
        const q = delta.multiply(r.Rt);
        tr.values[i] = q.x;
        tr.values[i + 1] = q.y;
        tr.values[i + 2] = q.z;
        tr.values[i + 3] = q.w;
      }
    }
  }

  return out;
}
