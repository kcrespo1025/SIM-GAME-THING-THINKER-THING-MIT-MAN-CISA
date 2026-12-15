// Keyboard + mouse + touch input.
// Desktop: click canvas to lock pointer, then WASD + mouse look.
// Mobile:  left-half drag = virtual joystick, right-half drag = look.

export class Input {
  constructor(canvas) {
    this.canvas   = canvas;
    this.keys     = new Set();
    this.look     = { dx: 0, dy: 0 };
    this.wheel    = 0;
    this.locked   = false;
    this._onPress = [];          // codes pressed this frame

    // touch state
    this._touches   = new Map(); // id -> { startX, startY, x, y, side }
    this._touchAxis = { x: 0, z: 0 };
    this._joyOrigin = null;      // { x, y } centre of joystick ring
    this._joyTouchId = null;

    // ---- keyboard --------------------------------------------------------
    addEventListener('keydown', (e) => {
      if (!this.keys.has(e.code)) this._onPress.push(e.code);
      this.keys.add(e.code);
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
    });
    addEventListener('keyup',  (e) => this.keys.delete(e.code));
    addEventListener('blur',   ()  => this.keys.clear());

    // ---- mouse -----------------------------------------------------------
    // Click the canvas (not the pause UI) to request pointer lock.
    canvas.addEventListener('click', () => {
      this.requestLock();
    });
    // Escape or clicking outside automatically releases — handled by the browser

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });

    // Accumulate raw mouse deltas (only when locked or dragging as fallback)
    let _dragging = false;
    canvas.addEventListener('mousedown', (e) => { if (e.button === 0) _dragging = true; });
    addEventListener('mouseup', () => { _dragging = false; });

    addEventListener('mousemove', (e) => {
      if (!this.locked && !_dragging) return;
      this.look.dx += e.movementX || 0;
      this.look.dy += e.movementY || 0;
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    // ---- touch -----------------------------------------------------------
    canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        const side = t.clientX < window.innerWidth * 0.5 ? 'move' : 'look';
        this._touches.set(t.identifier, {
          startX: t.clientX, startY: t.clientY,
          x: t.clientX,      y: t.clientY, side,
        });
        if (side === 'move' && this._joyTouchId === null) {
          this._joyTouchId = t.identifier;
          this._spawnJoystick(t.clientX, t.clientY);
        }
      }
      this._updateTouchAxis();
    }, { passive: false });

    canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        const rec = this._touches.get(t.identifier);
        if (!rec) continue;
        const dx = t.clientX - rec.x;
        const dy = t.clientY - rec.y;
        rec.x = t.clientX;
        rec.y = t.clientY;
        if (rec.side === 'look') {
          this.look.dx += dx;
          this.look.dy += dy;
        }
      }
      this._updateTouchAxis();
    }, { passive: false });

    canvas.addEventListener('touchend', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        this._releaseTouch(t.identifier);
      }
      this._updateTouchAxis();
    }, { passive: false });

    canvas.addEventListener('touchcancel', (e) => {
      for (const t of e.changedTouches) this._releaseTouch(t.identifier);
      this._updateTouchAxis();
    }, { passive: false });
  }

  _releaseTouch(id) {
    const rec = this._touches.get(id);
    this._touches.delete(id);
    if (!rec || rec.side !== 'move' || id !== this._joyTouchId) return;

    const next = [...this._touches.entries()].find(([, touch]) => touch.side === 'move');
    this._removeJoystick();
    if (next) {
      this._joyTouchId = next[0];
      this._spawnJoystick(next[1].startX, next[1].startY);
    }
  }

  // ---- virtual joystick ------------------------------------------------
  _spawnJoystick(cx, cy) {
    if (this._joyEl) return;
    this._joyOrigin = { x: cx, y: cy };
    const ring = document.createElement('div');
    ring.id = '_vjoy_ring';
    Object.assign(ring.style, {
      position:     'fixed',
      left:         (cx - 60) + 'px',
      top:          (cy - 60) + 'px',
      width:        '120px',
      height:       '120px',
      borderRadius: '50%',
      border:       '2px solid rgba(86,224,200,0.45)',
      background:   'rgba(86,224,200,0.07)',
      pointerEvents:'none',
      zIndex:       '55',
    });
    const dot = document.createElement('div');
    dot.id = '_vjoy_dot';
    Object.assign(dot.style, {
      position:     'absolute',
      left:         '44px',
      top:          '44px',
      width:        '32px',
      height:       '32px',
      borderRadius: '50%',
      background:   'rgba(86,224,200,0.6)',
      pointerEvents:'none',
    });
    ring.appendChild(dot);
    document.body.appendChild(ring);
    this._joyEl  = ring;
    this._joyDot = dot;
  }

  _removeJoystick() {
    this._joyEl?.remove();
    this._joyEl     = null;
    this._joyDot    = null;
    this._joyOrigin = null;
    this._joyTouchId = null;
    this._touchAxis.x = 0;
    this._touchAxis.z = 0;
  }

  _updateTouchAxis() {
    let ax = 0, az = 0;
    for (const [id, rec] of this._touches) {
      if (rec.side !== 'move' || id !== this._joyTouchId) continue;
      const origin = this._joyOrigin ?? { x: rec.startX, y: rec.startY };
      const dx = rec.x - origin.x;
      const dy = rec.y - origin.y;
      const len = Math.hypot(dx, dy);
      const maxR = 50;
      const frac = Math.min(1, len / maxR);
      ax = (len > 1 ? dx / len : 0) * frac;
      az = -(len > 1 ? dy / len : 0) * frac; // screen-down = move backward

      if (this._joyDot) {
        const clampedR = Math.min(len, maxR);
        const nx = len > 1 ? dx / len : 0;
        const ny = len > 1 ? dy / len : 0;
        this._joyDot.style.left = (44 + nx * clampedR) + 'px';
        this._joyDot.style.top  = (44 + ny * clampedR) + 'px';
      }
    }
    this._touchAxis.x = ax;
    this._touchAxis.z = az;
  }

  // ---- public API -------------------------------------------------------
  down(code)    { return this.keys.has(code); }
  pressed(code) { return this._onPress.includes(code); }

  requestLock() {
    if (this.locked) return;
    if (!this.canvas.requestPointerLock) return;
    if (document.pointerLockElement === this.canvas) return;
    try {
      const result = this.canvas.requestPointerLock();
      // Modern browsers return a Promise; swallow the common
      // "exited lock too recently" rejection so it doesn't surface as an error.
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    } catch (_) {
      // Ignore synchronous pointer-lock failures.
    }
  }

  clear() {
    this.keys.clear();
    this.look.dx = 0;
    this.look.dy = 0;
    this.wheel = 0;
    this._onPress.length = 0;
    this._touches.clear();
    this._touchAxis.x = 0;
    this._touchAxis.z = 0;
    this._removeJoystick();
  }

  axis() {
    const kx = (this.down('KeyD') || this.down('ArrowRight') ? 1 : 0)
             - (this.down('KeyA') || this.down('ArrowLeft')  ? 1 : 0);
    const kz = (this.down('KeyW') || this.down('ArrowUp')    ? 1 : 0)
             - (this.down('KeyS') || this.down('ArrowDown')  ? 1 : 0);
    return {
      x: kx !== 0 ? kx : this._touchAxis.x,
      z: kz !== 0 ? kz : this._touchAxis.z,
    };
  }

  endFrame() {
    this.look.dx      = 0;
    this.look.dy      = 0;
    this.wheel        = 0;
    this._onPress.length = 0;
  }
}
