// Player: capsule collider + stylised proxy mesh (you control this).
import * as THREE from 'three';

const GRAVITY     = 22;
const WALK_SPEED  = 4.4;
const RUN_SPEED   = 8.2;
const CROUCH_SPEED= 2.1;
const ACCEL       = 36;        // higher = snappier ground acceleration
const AIR_ACCEL   = 7;
const JUMP_VEL    = 7.0;
const STEP_HEIGHT = 0.42;
const STAND_HEIGHT= 1.78;
const CROUCH_HEIGHT= 1.16;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Player {
  constructor(scene, world) {
    this.world      = world;
    this.pos        = new THREE.Vector3(0, world.groundHeightAt(0, 0), 0);
    this.vel        = new THREE.Vector3();
    this.radius     = 0.32;
    this.height     = STAND_HEIGHT;
    this.crouch     = false;
    this.fly        = false;
    this.grounded   = true;
    this.justLanded = false;
    this.impact     = 0;
    this.facing     = Math.PI;
    this.state      = 'idle';
    this.stepHeight = STEP_HEIGHT;
    this.speed      = 0;
    this._legPhase  = 0;
    this._wasGrounded = true;
    this.avatar     = null;

    this.root = new THREE.Group();
    scene.add(this.root);
    this._buildMesh();
    this.root.position.copy(this.pos);
    this.mesh.rotation.y = this.facing;
  }

  _buildMesh() {
    this.mesh = new THREE.Group();
    const g = new THREE.Group();
    this.proxy = g;

    const skin   = new THREE.MeshStandardMaterial({ color: 0xd9e6e9, roughness: 0.55, metalness: 0.08 });
    const suit   = new THREE.MeshStandardMaterial({ color: 0x223038, roughness: 0.72, metalness: 0.12 });
    const accent = new THREE.MeshStandardMaterial({
      color: 0x56e0c8, roughness: 0.35, metalness: 0.25,
      emissive: 0x1d6f64, emissiveIntensity: 0.6,
    });

    this.torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 0.52, 6, 14), suit);
    this.torso.position.y = 1.06;
    this.torso.castShadow = true;
    g.add(this.torso);

    this.chest = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.16), accent);
    this.chest.position.set(0, 1.18, 0.2);
    g.add(this.chest);

    this.head  = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 16), skin);
    this.head.position.y = 1.54;
    this.head.castShadow = true;
    g.add(this.head);

    this.visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.09, 0.06), accent);
    this.visor.position.set(0, 1.55, 0.17);
    g.add(this.visor);

    this.pack   = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.3, 0.14), suit);
    this.pack.position.set(0, 1.1, -0.22);
    this.pack.castShadow = true;
    g.add(this.pack);

    const legGeo = new THREE.CapsuleGeometry(0.095, 0.42, 4, 10);
    this.legL = new THREE.Mesh(legGeo, suit);
    this.legR = new THREE.Mesh(legGeo, suit);
    this.legL.position.set(-0.13, 0.34, 0);
    this.legR.position.set( 0.13, 0.34, 0);
    this.legL.castShadow = this.legR.castShadow = true;
    g.add(this.legL, this.legR);

    // arm stubs so the player reads better
    const armGeo = new THREE.CapsuleGeometry(0.075, 0.32, 4, 8);
    this.armL = new THREE.Mesh(armGeo, suit);
    this.armR = new THREE.Mesh(armGeo, suit);
    this.armL.position.set(-0.34, 1.0, 0);
    this.armR.position.set( 0.34, 1.0, 0);
    this.armL.castShadow = this.armR.castShadow = true;
    g.add(this.armL, this.armR);

    this.mesh.add(g);
    this.root.add(this.mesh);

    this._shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.34, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.22, depthWrite: false })
    );
    this._shadow.rotation.x = -Math.PI / 2;
    this.root.add(this._shadow);
  }

  setAvatar(avatar) {
    if (this.avatar && this.avatar.root.parent === this.mesh) {
      this.mesh.remove(this.avatar.root);
    }
    this.avatar = avatar;
    if (avatar) {
      avatar.root.position.set(0, 0, 0);
      avatar.root.rotation.set(0, 0, 0);
      this.mesh.add(avatar.root);
      avatar.visible = true;
      this.proxy.visible = false;
    } else {
      this.proxy.visible = true;
    }
    this.mesh.rotation.y = this.facing;
  }

  _overlap(pos = this.pos, height = this.height) {
    const r    = this.radius;
    const minX = pos.x - r,   maxX = pos.x + r;
    const minZ = pos.z - r,   maxZ = pos.z + r;
    const minY = pos.y + 0.02, maxY = pos.y + height;
    for (const c of this.world.colliders) {
      if (maxX <= c.min.x || minX >= c.max.x) continue;
      if (maxZ <= c.min.z || minZ >= c.max.z) continue;
      if (maxY <= c.min.y || minY >= c.max.y) continue;
      return c;
    }
    return null;
  }

  _moveAxis(axis, delta) {
    if (Math.abs(delta) < 1e-7) return;
    const before = this.pos[axis];
    this.pos[axis] += delta;
    const hit = this._overlap();
    if (!hit) return;

    // attempt step-up
    const step = hit.max.y - this.pos.y;
    if (step > 0.001 && step <= this.stepHeight) {
      const savedY = this.pos.y;
      this.pos.y = hit.max.y + 0.001;
      if (!this._overlap()) {
        this.grounded = true;
        return;
      }
      this.pos.y = savedY;
    }
    this.pos[axis] = before;
    this.vel[axis] = 0;
  }

  update(dt, input, camYaw) {
    this.justLanded = false;
    const jumpPressed = input.pressed('Space');
    const steps = Math.max(1, Math.ceil(dt * 60));
    const stepDt = dt / steps;
    for (let i = 0; i < steps; i++) {
      this._updateStep(stepDt, input, camYaw, i === 0 && jumpPressed);
    }
  }

  _updateStep(dt, input, camYaw, jumpPressed) {
    this._wasGrounded = this.grounded;

    // Fly mode (developer): free movement, no gravity/collision.
    if (this.fly) {
      this.crouch = false;
      this.height = STAND_HEIGHT;
      const ax = input.axis();
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
      let dx = fx * ax.z - fz * ax.x;
      let dz = fz * ax.z + fx * ax.x;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4) { dx /= len; dz /= len; }
      const sprint = input.down('ShiftLeft') || input.down('ShiftRight');
      const maxSpeed = sprint ? 22 : 10;
      const up = (input.down('Space') ? 1 : 0) - ((input.down('KeyC') || input.down('ControlLeft')) ? 1 : 0);
      const rate = Math.min(1, 10 * dt);
      this.vel.x += (dx * maxSpeed - this.vel.x) * rate;
      this.vel.z += (dz * maxSpeed - this.vel.z) * rate;
      this.vel.y += (up * maxSpeed - this.vel.y) * rate;
      if (len < 1e-4 && up === 0) {
        const damp = Math.max(0, 1 - 8 * dt);
        this.vel.multiplyScalar(damp);
      }
      this.pos.addScaledVector(this.vel, dt);
      const minY = this.world.terrainHeightAt(this.pos.x, this.pos.z) - 2;
      if (this.pos.y < minY) this.pos.y = minY;
      this.grounded = false;
      this.speed = Math.hypot(this.vel.x, this.vel.z, this.vel.y);
      if (Math.hypot(this.vel.x, this.vel.z) > 0.35) {
        const want = Math.atan2(this.vel.x, this.vel.z);
        let diff = want - this.facing;
        while (diff >  Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.facing += diff * Math.min(1, 16 * dt);
      }
      this.state = this.speed > 0.2 ? 'fly' : 'fly-idle';
      this._animate(dt);
      return;
    }

    // crouch
    this.crouch = input.down('KeyC') || input.down('ControlLeft');
    const targetH = this.crouch ? CROUCH_HEIGHT : STAND_HEIGHT;
    const nextHeight = this.height + (targetH - this.height) * Math.min(1, 14 * dt);
    if (nextHeight <= this.height || !this._overlap(this.pos, nextHeight)) {
      this.height = nextHeight;
    }

    // camera-relative movement direction
    // forward = (sin(yaw), 0, cos(yaw)), right = cross(up, forward) = (cos(yaw), 0, -sin(yaw))
    // but at yaw=I? that makes right point -X (left), so we negate the strafe term
    const ax = input.axis();
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
    let dx = fx * ax.z - fz * ax.x;
    let dz = fz * ax.z + fx * ax.x;
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) { dx /= len; dz /= len; }

    const sprint   = input.down('ShiftLeft') || input.down('ShiftRight');
    let maxSpeed   = this.crouch ? CROUCH_SPEED : sprint ? RUN_SPEED : WALK_SPEED;
    if (this.avatar?.name === 'jeremiah') {
      const riverDistance = this.world.riverDistanceAt(this.pos.x, this.pos.z);
      const waterSurface = this.world.riverSurfaceHeightAt(this.pos.x, this.pos.z);
      const chestY = this.pos.y + Math.min(this.height * 0.55, 1.0);
      if (riverDistance <= 7.25 + this.radius && chestY < waterSurface) maxSpeed *= 0.48;
    }
    if (len < 1e-4) maxSpeed = 0;

    const accel    = this.grounded ? ACCEL : AIR_ACCEL;
    const desiredX = dx * maxSpeed;
    const desiredZ = dz * maxSpeed;
    // rate: approach desired velocity with time constant ~1/accel sec
    const rate     = Math.min(1, accel * dt);

    if (len > 1e-4) {
      this.vel.x += (desiredX - this.vel.x) * rate;
      this.vel.z += (desiredZ - this.vel.z) * rate;
    } else if (this.grounded) {
      // quick stop - damp faster than the approach
      const stopRate = Math.min(1, 28 * dt);
      this.vel.x *= (1 - stopRate);
      this.vel.z *= (1 - stopRate);
    }

    // jump - only on the pressed frame, not while held
    if (this.grounded && jumpPressed) {
      this.vel.y    = JUMP_VEL * (this.crouch ? 0.72 : 1);
      this.grounded = false;
    }

    // horizontal movement (with step-up)
    this._moveAxis('x', this.vel.x * dt);
    this._moveAxis('z', this.vel.z * dt);

    // vertical
    const prevY      = this.pos.y;
    const wasGrounded= this.grounded;
    this.vel.y       = Math.max(-45, this.vel.y - GRAVITY * dt);
    this.pos.y      += this.vel.y * dt;

    let landed = false;
    if (this.vel.y <= 0) {
      const gy = this.world.surfaceAt(this.pos.x, this.pos.z, prevY + this.stepHeight, this.radius * 0.8);
      if (this.pos.y <= gy) {
        if (!wasGrounded && this.vel.y < -3) {
          this.justLanded = true;
          this.impact     = this.vel.y;
        }
        this.pos.y = gy;
        this.vel.y = 0;
        landed     = true;
      }
    } else {
      const head = this._overlap(this.pos, this.height);
      if (head) { this.pos.y = head.min.y - this.height - 0.001; this.vel.y = 0; }
    }
    this.grounded = landed;

    // facing + speed
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.35) {
      const want = Math.atan2(this.vel.x, this.vel.z);
      let diff = want - this.facing;
      while (diff >  Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.facing += diff * Math.min(1, 16 * dt);
    }

    this.state = !this.grounded
      ? (this.vel.y > 0.5 ? 'jump' : 'fall')
      : this.crouch
        ? 'crouch'
        : this.speed < 0.15 ? 'idle'
        : this.speed < 5.2  ? 'walk' : 'run';

    this._animate(dt);
  }

  _animate(dt) {
    // crouch squash amount
    const crouchAmt = (STAND_HEIGHT - this.height) / (STAND_HEIGHT - CROUCH_HEIGHT);

    if (this.avatar) {
      this.avatar.setCrouch(crouchAmt);
      this.avatar.update(dt, {
        speed: this.speed,
        grounded: this.grounded,
        vy: this.vel.y,
        crouch: crouchAmt,
      });
      this.mesh.position.y = 0;
      this.mesh.scale.set(1, 1, 1);
    } else {
      const moveAmt  = clamp(this.speed / 3, 0, 1);
      const runBlend = clamp((this.speed - 4.4) / 3.8, 0, 1);
      this._legPhase += dt * (this.speed * 1.9) * (this.grounded ? 1 : 0.25);

      const swing = Math.sin(this._legPhase) * 0.55 * moveAmt;
      this.legL.rotation.x  =  swing;
      this.legR.rotation.x  = -swing;

      // arms swing opposite to legs
      this.armL.rotation.x = -swing * 0.7;
      this.armR.rotation.x  =  swing * 0.7;

      const bob = this.grounded ? Math.abs(Math.cos(this._legPhase)) * 0.035 * moveAmt : 0;
      this.mesh.position.y    = bob;
      this.torso.rotation.x   = 0.06 * moveAmt + 0.16 * runBlend;
      this.head.position.y    = 1.54 - bob * 0.4;

      this.mesh.scale.set(1 + 0.05 * crouchAmt, 1 - 0.28 * crouchAmt, 1 + 0.05 * crouchAmt);
    }

    this.root.position.copy(this.pos);
    this.mesh.rotation.y = this.facing;

    // blob shadow
    const gy = this.grounded
      ? this.pos.y
      : this.world.surfaceAt(this.pos.x, this.pos.z, this.pos.y, this.radius);
    this._shadow.position.set(0, gy - this.pos.y + 0.015, 0);
    const h = clamp((this.pos.y - gy) / 4, 0, 1);
    this._shadow.material.opacity = 0.22 * (1 - h * 0.75);
    this._shadow.scale.setScalar(1 - h * 0.35);
  }

  reset() {
    this.pos.set(0, this.world.groundHeightAt(0, 0), 0);
    this.vel.set(0, 0, 0);
    this.facing = Math.PI;
    this.height = STAND_HEIGHT;
    this.crouch = false;
    this.grounded = true;
    this.mesh.rotation.y = this.facing;
    this.root.position.copy(this.pos);
  }
}

export { STAND_HEIGHT, CROUCH_HEIGHT };
