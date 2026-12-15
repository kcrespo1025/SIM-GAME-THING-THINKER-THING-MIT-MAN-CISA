// Companion: follows the player and drives a CharacterAvatar.
import * as THREE from 'three';

const GRAVITY = 22;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Companion {
  constructor(scene, world, avatar) {
    this.world = world;
    this.avatar = avatar;

    this.root = new THREE.Group();
    scene.add(this.root);
    if (avatar) this.root.add(avatar.root);

    this.pos = new THREE.Vector3(-1.8, world.terrainHeightAt(-1.8, -1.6), -1.6);
    this.vel = new THREE.Vector3();
    this.vy = 0;
    this.grounded = true;
    this.facing = Math.PI;
    this.speed = 0;
    this.state = 'idle';
    this._heading = Math.PI;
    this._jumpCooldown = 0;
    this._speedSm = 0;
    this.boneCount = avatar ? avatar.boneCount : 0;

    this.root.position.copy(this.pos);
  }

  setAvatar(avatar) {
    if (this.avatar && this.avatar.root.parent === this.root) {
      this.root.remove(this.avatar.root);
    }
    this.avatar = avatar;
    if (avatar) {
      avatar.root.position.set(0, 0, 0);
      avatar.root.rotation.set(0, 0, 0);
      this.root.add(avatar.root);
      this.boneCount = avatar.boneCount;
    }
  }

  dispose() {
    this.root.parent?.remove(this.root);
  }

  update(dt, player) {
    const steps = Math.max(1, Math.ceil(dt * 60));
    const stepDt = dt / steps;
    for (let i = 0; i < steps; i++) this._updateStep(stepDt, player);
  }

  _updateStep(dt, player) {
    // ---- follow logic ---------------------------------------------------
    let diff = player.facing - this._heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this._heading += diff * Math.min(1, 2.2 * dt);

    const hx = Math.sin(this._heading), hz = Math.cos(this._heading);
    const target = new THREE.Vector3(
      player.pos.x - hx * 1.9 + hz * 0.75,
      0,
      player.pos.z - hz * 1.9 - hx * 0.75
    );

    const toTarget = new THREE.Vector3(target.x - this.pos.x, 0, target.z - this.pos.z);
    const dist = toTarget.length();
    const stop = 0.55;

    let wantSpeed = 0;
    if (dist > stop) {
      wantSpeed = clamp((dist - stop) * 2.6, 0, 8.6);
      if (wantSpeed < 1.1) wantSpeed = Math.min(1.1, dist * 1.6);
    }

    const dirX = dist > 1e-4 ? toTarget.x / dist : 0;
    const dirZ = dist > 1e-4 ? toTarget.z / dist : 0;
    const rate = Math.min(1, (this.grounded ? 14 : 5) * dt);
    this.vel.x += (dirX * wantSpeed - this.vel.x) * rate;
    this.vel.z += (dirZ * wantSpeed - this.vel.z) * rate;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.speed = Math.hypot(this.vel.x, this.vel.z);

    // face movement; idle → face player
    if (this.speed > 0.35) {
      const want = Math.atan2(this.vel.x, this.vel.z);
      let d = want - this.facing;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.facing += d * Math.min(1, 12 * dt);
    } else {
      const want = Math.atan2(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
      let d = want - this.facing;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.facing += d * Math.min(1, 5 * dt);
    }

    // ---- vertical -------------------------------------------------------
    const ground = this.world.terrainHeightAt(this.pos.x, this.pos.z);
    this._jumpCooldown = Math.max(0, this._jumpCooldown - dt);
    if (this.grounded && !player.grounded && player.vel.y > 3 && dist < 4.5 && this._jumpCooldown === 0) {
      this.vy = 5.2; this.grounded = false; this._jumpCooldown = 0.9;
    }

    if (this.grounded) {
      const drop = this.pos.y - ground;
      if (drop > 0.5) { this.grounded = false; this.vy = 0; }
      else this.pos.y += (ground - this.pos.y) * Math.min(1, 16 * dt);
    } else {
      this.vy -= GRAVITY * dt;
      this.pos.y += this.vy * dt;
      if (this.pos.y <= ground) { this.pos.y = ground; this.vy = 0; this.grounded = true; }
    }

    if (dist > 16) {
      this.pos.set(player.pos.x - hx * 2, player.pos.y, player.pos.z - hz * 2);
      this.vel.set(0, 0, 0);
    }

    this.root.position.copy(this.pos);
    this.root.rotation.y = this.facing;

    if (this.avatar) {
      this.avatar.update(dt, {
        speed: this.speed,
        grounded: this.grounded,
        vy: this.vy,
        crouch: 0,
      });
    }

    this.state = !this.grounded
      ? (this.vy > 0 ? 'jump' : 'fall')
      : this.speed < 0.15 ? 'idle' : this.speed < 4.4 ? 'walk' : 'run';
  }
}
