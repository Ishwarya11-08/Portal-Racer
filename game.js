/**
 * Portal Racer — Modular HTML5 Canvas Single-Screen Racing Arena
 * Architecture:
 *   1. CONFIG        — Arena dimensions, physics constants, palette
 *   2. InputHandler  — Keyboard state & action callbacks
 *   3. LevelManager  — Arena layouts, walls, portals, boost pads, checkpoints
 *   4. PhysicsEngine — Car kinematics, wall collisions, portal warps, lap logic
 *   5. Renderer      — HiDPI responsive canvas rendering & particle effects
 *   6. Game          — Main loop, state machine, HUD synchronization
 */

(() => {
  'use strict';

  /* =========================================================================
   * 1. CONFIG
   * ========================================================================= */
  const CONFIG = {
    ARENA_WIDTH: 1200,
    ARENA_HEIGHT: 720,
    WALL_THICKNESS: 24,
    CAR: {
      RADIUS: 16,
      WIDTH: 34,
      HEIGHT: 20,
      ACCEL: 680,
      REVERSE_ACCEL: 380,
      MAX_SPEED: 480,
      MAX_REVERSE: 200,
      TURN_SPEED: 3.3,
      FRICTION: 0.985,
      DRIFT_FRICTION: 0.965,
      LATERAL_GRIP: 0.14,
      DRIFT_GRIP: 0.045,
      BOUNCE: 0.35
    },
    PORTAL_COOLDOWN: 0.55,
    BOOST_IMPULSE: 260,
    BOOST_COOLDOWN: 0.45
  };

  /* =========================================================================
   * 2. INPUT HANDLER
   * ========================================================================= */
  class InputHandler {
    constructor(onAction) {
      this.keys = new Set();
      this.onAction = onAction;
      this._initialized = false;
      this._handleKeyDown = this._handleKeyDown.bind(this);
      this._handleKeyUp = this._handleKeyUp.bind(this);
      this._handleBlur = () => this.keys.clear();
    }

    init() {
      if (this._initialized) return;
      this._initialized = true;
      window.addEventListener('keydown', this._handleKeyDown);
      window.addEventListener('keyup', this._handleKeyUp);
      window.addEventListener('blur', this._handleBlur);
    }

    destroy() {
      if (!this._initialized) return;
      this._initialized = false;
      window.removeEventListener('keydown', this._handleKeyDown);
      window.removeEventListener('keyup', this._handleKeyUp);
      window.removeEventListener('blur', this._handleBlur);
    }

    clear() {
      this.keys.clear();
    }

    _handleKeyDown(e) {
      const code = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
        e.preventDefault();
      }

      if (!e.repeat) {
        if (code === 'KeyR') this.onAction('restart');
        if (code === 'KeyP' || code === 'Escape') this.onAction('pause');
        if (code === 'KeyM') this.onAction('mute');
        if (code === 'Enter') this.onAction('confirm');
      }

      this.keys.add(code);
    }

    _handleKeyUp(e) {
      this.keys.delete(e.code);
    }

    getControls() {
      return {
        accelerate: this.keys.has('KeyW') || this.keys.has('ArrowUp'),
        reverse: this.keys.has('KeyS') || this.keys.has('ArrowDown'),
        left: this.keys.has('KeyA') || this.keys.has('ArrowLeft'),
        right: this.keys.has('KeyD') || this.keys.has('ArrowRight'),
        drift: this.keys.has('Space')
      };
    }
  }

  /* =========================================================================
   * 2B. SOUND & MUSIC MANAGER (Web Audio API)
   * ========================================================================= */
  class SoundManager {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.engineOsc = null;
      this.engineGain = null;
      this.brakeOsc = null;
      this.brakeGain = null;
      this.muted = false;
      this.volume = 0.6;
      this.musicTimer = null;
      this.musicStep = 0;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : this.volume;
        this.masterGain.connect(this.ctx.destination);
        this._initContinuousChannels();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
    }

    _initContinuousChannels() {
      // Engine hum oscillator
      this.engineOsc = this.ctx.createOscillator();
      this.engineGain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 380;

      this.engineOsc.type = 'sawtooth';
      this.engineOsc.frequency.value = 65;
      this.engineGain.gain.value = 0;

      this.engineOsc.connect(filter);
      filter.connect(this.engineGain);
      this.engineGain.connect(this.masterGain);
      this.engineOsc.start();

      // Braking / tire drift whine
      this.brakeOsc = this.ctx.createOscillator();
      this.brakeGain = this.ctx.createGain();
      this.brakeOsc.type = 'triangle';
      this.brakeOsc.frequency.value = 420;
      this.brakeGain.gain.value = 0;
      this.brakeOsc.connect(this.brakeGain);
      this.brakeGain.connect(this.masterGain);
      this.brakeOsc.start();
    }

    setVolume(val) {
      this.volume = Math.max(0, Math.min(1, val));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
      }
    }

    toggleMute() {
      this.muted = !this.muted;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
      }
      return this.muted;
    }

    updateVehicleAudio(car, active) {
      if (!this.ctx || !this.engineGain || !this.brakeGain) return;
      const now = this.ctx.currentTime;
      if (!active || this.muted) {
        this.engineGain.gain.setTargetAtTime(0, now, 0.06);
        this.brakeGain.gain.setTargetAtTime(0, now, 0.06);
        return;
      }

      const speedRatio = Math.min(1, car.speed / CONFIG.CAR.MAX_SPEED);
      const targetFreq = 62 + speedRatio * 135 + (car.accelerating ? 20 : 0);
      const targetGain = car.accelerating ? 0.08 + speedRatio * 0.07 : 0.025 + speedRatio * 0.03;

      this.engineOsc.frequency.setTargetAtTime(targetFreq, now, 0.05);
      this.engineGain.gain.setTargetAtTime(targetGain, now, 0.06);

      const brakingActive = (car.braking || car.drifting) && car.speed > 75;
      this.brakeOsc.frequency.setTargetAtTime(340 + speedRatio * 220, now, 0.05);
      this.brakeGain.gain.setTargetAtTime(brakingActive ? 0.035 : 0, now, 0.05);
    }

    startMusic() {
      if (this.musicTimer) return;
      const bassNotes = [55, 55, 65.41, 73.42, 55, 55, 82.41, 73.42];
      const leadNotes = [220, 261.63, 329.63, 293.66, 220, 329.63, 392.0, 329.63];

      this.musicTimer = setInterval(() => {
        if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
        const step = this.musicStep % 8;
        this._playNote(bassNotes[step], 'sawtooth', 0.14, 0.055, 320);
        if (this.musicStep % 2 === 0) {
          this._playNote(leadNotes[step], 'triangle', 0.12, 0.035, 900);
        }
        this.musicStep += 1;
      }, 220);
    }

    stopMusic() {
      if (this.musicTimer) {
        clearInterval(this.musicTimer);
        this.musicTimer = null;
      }
    }

    _playNote(freq, type, duration, gainVal, filterFreq = 1200) {
      if (!this.ctx || !this.masterGain || this.muted) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(filterFreq, now);

      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + duration);
    }

    playPortal() {
      if (!this.ctx || !this.masterGain || this.muted) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.exponentialRampToValueAtTime(980, now + 0.22);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.25);
      this._playNote(660, 'triangle', 0.18, 0.08, 2200);
    }

    playCollision(kind = 'wall') {
      if (!this.ctx || !this.masterGain || this.muted) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = kind === 'hazard' ? 'sawtooth' : 'square';
      osc.frequency.setValueAtTime(kind === 'hazard' ? 210 : 120, now);
      osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
      gain.gain.setValueAtTime(kind === 'hazard' ? 0.16 : 0.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.18);
    }

    playCheckpoint() {
      this._playNote(523.25, 'triangle', 0.1, 0.09, 2000);
      setTimeout(() => this._playNote(659.25, 'triangle', 0.14, 0.09, 2200), 65);
    }

    playBoost() {
      this._playNote(440, 'sawtooth', 0.14, 0.07, 1800);
    }

    playWin() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, idx) => {
        setTimeout(() => this._playNote(n, 'triangle', 0.22, 0.11, 2400), idx * 95);
      });
    }

    playFail() {
      const notes = [330, 261.63, 196];
      notes.forEach((n, idx) => {
        setTimeout(() => this._playNote(n, 'sawtooth', 0.2, 0.1, 900), idx * 110);
      });
    }
  }

  /* =========================================================================
   * 3. LEVEL MANAGER
   * ========================================================================= */
  class LevelManager {
    constructor() {
      this.levels = this._buildLevels();
      this._linkPortals();
      this.currentIndex = 0;
    }

    _linkPortals() {
      for (const lvl of this.levels) {
        const byId = new Map(lvl.portals.map((p) => [p.id, p]));
        for (const p of lvl.portals) {
          p.target = byId.get(p.targetId) || null;
        }
      }
    }

    _buildLevels() {
      const W = CONFIG.ARENA_WIDTH;
      const H = CONFIG.ARENA_HEIGHT;
      const T = CONFIG.WALL_THICKNESS;

      const outerWalls = [
        { x: 0, y: 0, w: W, h: T },
        { x: 0, y: H - T, w: W, h: T },
        { x: 0, y: 0, w: T, h: H },
        { x: W - T, y: 0, w: T, h: H }
      ];

      return [
        {
          name: 'Neon Circuit',
          laps: 2,
          parTime: 32,
          timeLimit: 60,
          maxDamage: 8,
          tutorialHint: 'USE WASD / ARROWS TO DRIVE  •  ENTER SAFE (WIDE) OR RISK (SHORTCUT) PORTAL',
          spawn: { x: 240, y: 585, angle: 0 },
          walls: [
            ...outerWalls,
            { x: 220, y: 200, w: 760, h: 320 },
            // Narrow chicane obstacle guarding the Risky Shortcut
            { x: 760, y: 520, w: 28, h: 96 }
          ],
          portals: [
            // Safe Route: wide, predictable outer-corner warp
            { id: 'S1', x: 1090, y: 585, radius: 28, targetId: 'S2', color: '#38bdf8', label: 'SAFE', hint: 'WIDE • STEADY', exitAngle: Math.PI },
            { id: 'S2', x: 1090, y: 120, radius: 28, targetId: 'S1', color: '#fb923c', label: 'SAFE', exitAngle: Math.PI },
            // Risky Shortcut: shorter distance through narrow chicane, advances past corner checkpoints
            { id: 'R1', x: 855, y: 635, radius: 25, targetId: 'R2', color: '#f43f5e', label: 'RISK', hint: 'SHORTCUT • TIGHT', advanceCheckpointTo: 2, exitAngle: Math.PI },
            { id: 'R2', x: 660, y: 112, radius: 25, targetId: 'R1', color: '#e879f9', label: 'RISK', exitAngle: 0 }
          ],
          boostPads: [
            { x: 560, y: 85, w: 90, h: 40, angle: Math.PI }
          ],
          checkpoints: [
            { x: 960, y: 520, w: 20, h: 176 },
            { x: 1000, y: 24, w: 20, h: 176 },
            { x: 560, y: 24, w: 20, h: 176 },
            { x: 24, y: 350, w: 196, h: 20 }
          ],
          aiSpawn: { x: 240, y: 635, angle: 0 },
          aiWaypoints: [
            { x: 640, y: 610 },
            { x: 1090, y: 585 },
            { x: 1090, y: 120 },
            { x: 600, y: 105 },
            { x: 115, y: 115 },
            { x: 115, y: 585 }
          ],
          finishLine: { x: 340, y: 520, w: 18, h: 176 }
        },
        {
          name: 'Twin-Gate Gauntlet',
          laps: 2,
          parTime: 38,
          timeLimit: 75,
          maxDamage: 6,
          spawn: { x: 180, y: 600, angle: 0 },
          walls: [
            ...outerWalls,
            { x: 210, y: 180, w: 300, h: 360 },
            { x: 690, y: 180, w: 300, h: 360 },
            { x: 510, y: 330, w: 180, h: 60 }
          ],
          portals: [
            { id: 'B1', x: 600, y: 600, radius: 26, targetId: 'B2', color: '#22d3ee', label: 'RISK', hint: 'MID-CUT • TIMED', advanceCheckpointTo: 1, exitAngle: 0 },
            { id: 'B2', x: 600, y: 110, radius: 26, targetId: 'B1', color: '#e879f9', label: 'RISK', exitAngle: 0 },
            { id: 'C1', x: 1090, y: 360, radius: 26, targetId: 'C2', color: '#facc15', label: 'SAFE', hint: 'OUTER • CLEAR', advanceCheckpointTo: 3, exitAngle: Math.PI / 2 },
            { id: 'C2', x: 115, y: 110, radius: 26, targetId: 'C1', color: '#a78bfa', label: 'SAFE', exitAngle: Math.PI / 2 }
          ],
          boostPads: [
            { x: 330, y: 605, w: 80, h: 36, angle: 0 },
            { x: 800, y: 82, w: 80, h: 36, angle: Math.PI }
          ],
          checkpoints: [
            { x: 480, y: 540, w: 20, h: 156 },
            { x: 750, y: 24, w: 20, h: 156 },
            { x: 990, y: 460, w: 186, h: 20 },
            { x: 24, y: 340, w: 186, h: 20 }
          ],
          hazards: [
            // Rotating energy barrier near the RISK exit (B2)
            { type: 'spinner', x: 600, y: 100, length: 92, thickness: 10, speed: 1.75, phase: 0 },
            // Moving laser gate guarding the RISK entrance (B1) approach
            { type: 'patrol', x1: 545, y1: 560, x2: 545, y2: 655, w: 12, h: 48, speed: 2.0, phase: 0.2 },
            // Moving laser gate patrolling the left corridor
            { type: 'patrol', x1: 60, y1: 230, x2: 170, y2: 230, w: 56, h: 12, speed: 1.9, phase: 0.5 },
            // Periodically activated obstacle zone on the bottom straight
            { type: 'pulse', x: 400, y: 560, w: 64, h: 110, period: 3.6, activeDuration: 1.35, phase: 0 }
          ],
          aiSpawn: { x: 180, y: 645, angle: 0 },
          aiWaypoints: [
            { x: 600, y: 620 },
            { x: 1090, y: 600 },
            { x: 1090, y: 360 },
            { x: 115, y: 110 },
            { x: 115, y: 590 }
          ],
          finishLine: { x: 280, y: 540, w: 18, h: 156 }
        },
        {
          name: 'Hyper-Loop Arena',
          laps: 3,
          parTime: 54,
          timeLimit: 100,
          maxDamage: 6,
          spawn: { x: 210, y: 605, angle: 0 },
          walls: [
            ...outerWalls,
            { x: 180, y: 170, w: 220, h: 200 },
            { x: 180, y: 440, w: 220, h: 100 },
            { x: 520, y: 170, w: 160, h: 370 },
            { x: 800, y: 170, w: 220, h: 160 },
            { x: 800, y: 400, w: 220, h: 140 }
          ],
          portals: [
            { id: 'D1', x: 1095, y: 605, radius: 26, targetId: 'D2', color: '#34d399', label: 'SAFE', hint: 'OUTER LOOP', exitAngle: Math.PI },
            { id: 'D2', x: 460, y: 95, radius: 26, targetId: 'D1', color: '#f472b6', label: 'SAFE', exitAngle: Math.PI },
            { id: 'E1', x: 740, y: 605, radius: 26, targetId: 'E2', color: '#38bdf8', label: 'RISK', hint: 'SLALOM CUT', advanceCheckpointTo: 2, exitAngle: Math.PI / 2 },
            { id: 'E2', x: 105, y: 95, radius: 26, targetId: 'E1', color: '#fb923c', label: 'RISK', exitAngle: Math.PI / 2 }
          ],
          boostPads: [
            { x: 430, y: 608, w: 80, h: 34, angle: 0 },
            { x: 850, y: 78, w: 80, h: 34, angle: Math.PI },
            { x: 82, y: 340, w: 34, h: 80, angle: Math.PI / 2 }
          ],
          checkpoints: [
            { x: 680, y: 540, w: 20, h: 156 },
            { x: 960, y: 24, w: 20, h: 146 },
            { x: 400, y: 24, w: 20, h: 146 },
            { x: 24, y: 260, w: 156, h: 20 },
            { x: 24, y: 480, w: 156, h: 20 }
          ],
          hazards: [
            // Dual counter-rotating energy barriers
            { type: 'spinner', x: 460, y: 280, length: 96, thickness: 10, speed: 2.2, phase: 0 },
            { type: 'spinner', x: 740, y: 360, length: 96, thickness: 10, speed: -2.2, phase: 1.2 },
            // Moving laser gates
            { type: 'patrol', x1: 580, y1: 60, x2: 580, y2: 140, w: 14, h: 54, speed: 2.3, phase: 0 },
            { type: 'patrol', x1: 1050, y1: 250, x2: 1140, y2: 250, w: 54, h: 12, speed: 2.1, phase: 1.0 },
            // Periodic energy zones
            { type: 'pulse', x: 520, y: 575, w: 72, h: 95, period: 3.2, activeDuration: 1.3, phase: 0.4 },
            { type: 'pulse', x: 220, y: 60, w: 80, h: 80, period: 3.2, activeDuration: 1.3, phase: 2.0 }
          ],
          aiSpawn: { x: 210, y: 645, angle: 0 },
          aiWaypoints: [
            { x: 700, y: 615 },
            { x: 1095, y: 605 },
            { x: 460, y: 95 },
            { x: 105, y: 95 },
            { x: 105, y: 605 }
          ],
          finishLine: { x: 300, y: 540, w: 18, h: 156 }
        }
      ];
    }

    getCurrentLevel() {
      return this.levels[this.currentIndex];
    }

    hasNextLevel() {
      return this.currentIndex < this.levels.length - 1;
    }

    nextLevel() {
      if (this.hasNextLevel()) {
        this.currentIndex += 1;
        return true;
      }
      return false;
    }

    resetToFirst() {
      this.currentIndex = 0;
    }
  }

  /* =========================================================================
   * 4. PHYSICS ENGINE
   * ========================================================================= */
  class PhysicsEngine {
    constructor(sound = null) {
      this.sound = sound;
      this.car = this._createCarState({ x: 0, y: 0, angle: 0 });
      this.particles = [];
      this.toasts = [];
    }

    _createCarState(spawn) {
      return {
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        angle: spawn.angle,
        speed: 0,
        drifting: false,
        accelerating: false,
        braking: false,
        steerInput: 0,
        portalCooldown: 0,
        boostCooldown: 0,
        hazardCooldown: 0,
        wallPenaltyCooldown: 0,
        skipCooldown: 0,
        hazardFlash: 0,
        teleportAnim: 0,
        teleportColor: '#38bdf8'
      };
    }

    resetCar(spawn) {
      this.car = this._createCarState(spawn);
      this.particles = [];
      this.toasts = [];
    }

    update(dt, controls, level, raceState, timeSec = 0) {
      this.stepCarKinematics(this.car, dt, controls, level, 1, raceState);

      // Triggers
      this._checkBoostPads(this.car, level.boostPads);
      this._checkHazards(this.car, level.hazards, timeSec, raceState);
      this._checkPortals(this.car, level.portals, raceState);
      this._checkCheckpointsAndFinish(this.car, level, raceState);

      // Update particles (swap-pop) & floating route toasts
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
        if (p.life <= 0) {
          this.particles[i] = this.particles[this.particles.length - 1];
          this.particles.pop();
        }
      }
      for (let i = this.toasts.length - 1; i >= 0; i--) {
        const t = this.toasts[i];
        t.y -= 26 * dt;
        t.life -= dt;
        if (t.life <= 0) {
          this.toasts[i] = this.toasts[this.toasts.length - 1];
          this.toasts.pop();
        }
      }
    }

    stepCarKinematics(car, dt, controls, level, maxSpeedScale = 1, raceState = null) {
      const C = CONFIG.CAR;

      if (car.portalCooldown > 0) car.portalCooldown = Math.max(0, car.portalCooldown - dt);
      if (car.boostCooldown > 0) car.boostCooldown = Math.max(0, car.boostCooldown - dt);
      if (car.hazardCooldown > 0) car.hazardCooldown = Math.max(0, car.hazardCooldown - dt);
      if (car.wallPenaltyCooldown > 0) car.wallPenaltyCooldown = Math.max(0, car.wallPenaltyCooldown - dt);
      if (car.skipCooldown > 0) car.skipCooldown = Math.max(0, car.skipCooldown - dt);
      if (car.hazardFlash > 0) car.hazardFlash = Math.max(0, car.hazardFlash - dt);
      if (car.teleportAnim > 0) car.teleportAnim = Math.max(0, car.teleportAnim - dt);

      car.drifting = Boolean(controls.drift);
      car.accelerating = Boolean(controls.accelerate);
      car.braking = Boolean(controls.reverse);
      car.steerInput = (controls.right ? 1 : 0) - (controls.left ? 1 : 0);

      // Forward & reverse thrust
      const cos = Math.cos(car.angle);
      const sin = Math.sin(car.angle);

      if (controls.accelerate) {
        car.vx += cos * C.ACCEL * dt;
        car.vy += sin * C.ACCEL * dt;
      } else if (controls.reverse) {
        car.vx -= cos * C.REVERSE_ACCEL * dt;
        car.vy -= sin * C.REVERSE_ACCEL * dt;
      }

      // Steering scaled by current speed
      const speed = Math.hypot(car.vx, car.vy);
      const forwardDot = car.vx * cos + car.vy * sin;
      const steerFactor = Math.min(1, speed / 90);
      const steerDir = forwardDot >= -10 ? 1 : -1;

      if (controls.left) {
        car.angle -= C.TURN_SPEED * steerFactor * steerDir * dt;
      }
      if (controls.right) {
        car.angle += C.TURN_SPEED * steerFactor * steerDir * dt;
      }

      // Lateral grip (separates forward velocity from sideways slip)
      const nx = Math.cos(car.angle);
      const ny = Math.sin(car.angle);
      const rx = -ny;
      const ry = nx;

      const forwardVel = car.vx * nx + car.vy * ny;
      const lateralVel = car.vx * rx + car.vy * ry;
      const grip = car.drifting ? C.DRIFT_GRIP : C.LATERAL_GRIP;
      const dampedLateral = lateralVel * (1 - grip);

      car.vx = nx * forwardVel + rx * dampedLateral;
      car.vy = ny * forwardVel + ry * dampedLateral;

      // Friction & speed cap
      const friction = car.drifting ? C.DRIFT_FRICTION : C.FRICTION;
      car.vx *= Math.pow(friction, dt * 60);
      car.vy *= Math.pow(friction, dt * 60);

      const newSpeed = Math.hypot(car.vx, car.vy);
      const maxSpd =
        (controls.reverse && forwardDot < 0 ? C.MAX_REVERSE : C.MAX_SPEED) * maxSpeedScale;
      if (newSpeed > maxSpd) {
        const scale = maxSpd / newSpeed;
        car.vx *= scale;
        car.vy *= scale;
      }

      car.speed = Math.hypot(car.vx, car.vy);

      // Sub-stepped collision-aware integration to prevent wall tunneling
      const subSteps = 2;
      const subDt = dt / subSteps;
      for (let s = 0; s < subSteps; s++) {
        car.x += car.vx * subDt;
        car.y += car.vy * subDt;
        this._resolveWallCollisions(car, level.walls, raceState);
        this._clampToArena(car);
      }

      // Exhaust / drift particles from dual rear thrusters
      if (controls.accelerate && Math.random() < 0.75) {
        const sideOffset = (Math.random() < 0.5 ? -1 : 1) * 5;
        this._spawnParticle(
          car.x - nx * 19 + rx * sideOffset,
          car.y - ny * 19 + ry * sideOffset,
          -nx * (55 + Math.random() * 35) + (Math.random() - 0.5) * 24,
          -ny * (55 + Math.random() * 35) + (Math.random() - 0.5) * 24,
          car.isAI ? '#fb923c' : car.drifting ? '#fb923c' : '#38bdf8',
          0.38
        );
      }
    }

    _resolveWallCollisions(car, walls, raceState = null) {
      const r = CONFIG.CAR.RADIUS;
      for (const wall of walls) {
        const closestX = Math.max(wall.x, Math.min(car.x, wall.x + wall.w));
        const closestY = Math.max(wall.y, Math.min(car.y, wall.y + wall.h));
        const dx = car.x - closestX;
        const dy = car.y - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq < r * r) {
          const dist = Math.sqrt(distSq) || 0.001;
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = r - dist;

          // Push car out of wall
          car.x += nx * overlap;
          car.y += ny * overlap;

          // Reflect velocity along normal
          const dot = car.vx * nx + car.vy * ny;
          if (dot < 0) {
            if (raceState && dot < -90 && car.wallPenaltyCooldown <= 0) {
              raceState.score = Math.max(0, raceState.score - 25);
              raceState.wallHits = (raceState.wallHits || 0) + 1;
              car.wallPenaltyCooldown = 0.6;
              if (this.sound) this.sound.playCollision('wall');
              for (let i = 0; i < 8; i++) {
                this._spawnParticle(
                  closestX,
                  closestY,
                  (Math.random() - 0.5) * 140,
                  (Math.random() - 0.5) * 140,
                  '#bae6fd',
                  0.3
                );
              }
            }
            car.vx -= (1 + CONFIG.CAR.BOUNCE) * dot * nx;
            car.vy -= (1 + CONFIG.CAR.BOUNCE) * dot * ny;
          }
        }
      }
    }

    _clampToArena(car) {
      const margin = CONFIG.WALL_THICKNESS + CONFIG.CAR.RADIUS;
      const maxX = CONFIG.ARENA_WIDTH - margin;
      const maxY = CONFIG.ARENA_HEIGHT - margin;

      if (car.x < margin) {
        car.x = margin;
        if (car.vx < 0) car.vx *= -CONFIG.CAR.BOUNCE;
      } else if (car.x > maxX) {
        car.x = maxX;
        if (car.vx > 0) car.vx *= -CONFIG.CAR.BOUNCE;
      }

      if (car.y < margin) {
        car.y = margin;
        if (car.vy < 0) car.vy *= -CONFIG.CAR.BOUNCE;
      } else if (car.y > maxY) {
        car.y = maxY;
        if (car.vy > 0) car.vy *= -CONFIG.CAR.BOUNCE;
      }
    }

    _checkBoostPads(car, boostPads) {
      if (!boostPads || car.boostCooldown > 0) return;
      for (const pad of boostPads) {
        if (
          car.x >= pad.x &&
          car.x <= pad.x + pad.w &&
          car.y >= pad.y &&
          car.y <= pad.y + pad.h
        ) {
          car.vx += Math.cos(pad.angle) * CONFIG.BOOST_IMPULSE;
          car.vy += Math.sin(pad.angle) * CONFIG.BOOST_IMPULSE;
          car.boostCooldown = CONFIG.BOOST_COOLDOWN;
          if (!car.isAI && this.sound) this.sound.playBoost();
          for (let i = 0; i < 10; i++) {
            this._spawnParticle(
              car.x,
              car.y,
              (Math.random() - 0.5) * 160,
              (Math.random() - 0.5) * 160,
              '#34d399',
              0.45
            );
          }
          break;
        }
      }
    }

    _checkHazards(car, hazards, timeSec, raceState) {
      if (!hazards || car.hazardCooldown > 0) return;

      const r = CONFIG.CAR.RADIUS;
      for (const h of hazards) {
        let hit = false;
        let centerX = car.x;
        let centerY = car.y;

        if (h.type === 'spinner') {
          const angle = timeSec * h.speed + (h.phase || 0);
          const halfLen = h.length / 2;
          const dx = Math.cos(angle) * halfLen;
          const dy = Math.sin(angle) * halfLen;
          const dist = this._pointToSegmentDist(car.x, car.y, h.x - dx, h.y - dy, h.x + dx, h.y + dy);
          if (dist <= r + h.thickness / 2) {
            hit = true;
            centerX = h.x;
            centerY = h.y;
          }
        } else if (h.type === 'patrol') {
          const t = 0.5 + 0.5 * Math.sin(timeSec * h.speed + (h.phase || 0));
          const rx = h.x1 + (h.x2 - h.x1) * t - h.w / 2;
          const ry = h.y1 + (h.y2 - h.y1) * t - h.h / 2;
          if (this._circleIntersectsRect(car.x, car.y, r, { x: rx, y: ry, w: h.w, h: h.h })) {
            hit = true;
            centerX = rx + h.w / 2;
            centerY = ry + h.h / 2;
          }
        } else if (h.type === 'pulse') {
          const cycle = (timeSec + (h.phase || 0)) % h.period;
          const isActive = cycle >= h.period - h.activeDuration;
          if (isActive && this._circleIntersectsRect(car.x, car.y, r, h)) {
            hit = true;
            centerX = h.x + h.w / 2;
            centerY = h.y + h.h / 2;
          }
        }

        if (hit) {
          // Fair penalty: slow vehicle, gentle knockback, brief cooldown, +1.5s & score deduction
          car.vx *= 0.35;
          car.vy *= 0.35;
          const awayAngle = Math.atan2(car.y - centerY, car.x - centerX);
          car.vx += Math.cos(awayAngle) * 140;
          car.vy += Math.sin(awayAngle) * 140;
          car.hazardCooldown = 0.85;
          car.hazardFlash = 0.45;

          if (raceState) {
            raceState.hazardHits = (raceState.hazardHits || 0) + 1;
            raceState.elapsed += 1.5;
            raceState.score = Math.max(0, raceState.score - 150);
            if (this.sound) this.sound.playCollision('hazard');
          }

          for (let i = 0; i < 14; i++) {
            const a = (Math.PI * 2 * i) / 14;
            this._spawnParticle(
              car.x,
              car.y,
              Math.cos(a) * 160,
              Math.sin(a) * 160,
              '#f43f5e',
              0.42
            );
          }
          break;
        }
      }
    }

    _pointToSegmentDist(px, py, x1, y1, x2, y2) {
      const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
      if (l2 === 0) return Math.hypot(px - x1, py - y1);
      let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
    }

    resolveVehicleCollision(carA, carB, walls) {
      if (!carA || !carB) return;
      const minDist = CONFIG.CAR.RADIUS * 2;
      const dx = carB.x - carA.x;
      const dy = carB.y - carA.y;
      const distSq = dx * dx + dy * dy;

      if (distSq >= minDist * minDist) return;

      const dist = Math.sqrt(distSq) || 0.001;
      const nx = dx / dist;
      const ny = dy / dist;
      const overlap = (minDist - dist) * 0.5;

      // Separate both vehicles symmetrically to prevent sprite overlap
      carA.x -= nx * overlap;
      carA.y -= ny * overlap;
      carB.x += nx * overlap;
      carB.y += ny * overlap;

      // Exchange gentle elastic impulse along collision normal
      const rvx = carB.vx - carA.vx;
      const rvy = carB.vy - carA.vy;
      const velAlongNormal = rvx * nx + rvy * ny;
      if (velAlongNormal < 0) {
        const restitution = 0.45;
        const impulse = (-(1 + restitution) * velAlongNormal) * 0.5;
        carA.vx -= impulse * nx;
        carA.vy -= impulse * ny;
        carB.vx += impulse * nx;
        carB.vy += impulse * ny;
      }

      // Re-clamp against walls so separation never pushes a car into a wall
      this._resolveWallCollisions(carA, walls);
      this._clampToArena(carA);
      this._resolveWallCollisions(carB, walls);
      this._clampToArena(carB);
    }

    _checkPortals(car, portals, raceState) {
      if (car.portalCooldown > 0) return;

      const halfW = CONFIG.CAR.WIDTH / 2;
      const halfH = CONFIG.CAR.HEIGHT / 2;
      const cos = Math.cos(-car.angle);
      const sin = Math.sin(-car.angle);

      for (const portal of portals) {
        // Transform portal center into car's rotated sprite space
        const dx = portal.x - car.x;
        const dy = portal.y - car.y;
        const localX = dx * cos - dy * sin;
        const localY = dx * sin + dy * cos;

        const closestX = Math.max(-halfW, Math.min(localX, halfW));
        const closestY = Math.max(-halfH, Math.min(localY, halfH));
        const distSq = (localX - closestX) ** 2 + (localY - closestY) ** 2;

        // Require the car sprite to enter the inner portal opening
        const entranceRadius = portal.radius * 0.55;
        if (distSq <= entranceRadius * entranceRadius) {
          const target = portal.target || portals.find((p) => p.id === portal.targetId);
          if (!target) return;

          // Entrance activation burst
          for (let i = 0; i < 12; i++) {
            const a = (Math.PI * 2 * i) / 12;
            this._spawnParticle(
              portal.x,
              portal.y,
              Math.cos(a) * 140,
              Math.sin(a) * 140,
              portal.color,
              0.35
            );
          }

          car.x = target.x;
          car.y = target.y;
          car.portalCooldown = CONFIG.PORTAL_COOLDOWN;
          car.teleportAnim = 0.25;
          car.teleportColor = target.color;

          // Align heading and velocity along exit corridor to prevent wall trapping
          if (typeof portal.exitAngle === 'number') {
            const spd = Math.hypot(car.vx, car.vy);
            car.angle = portal.exitAngle;
            car.vx = Math.cos(portal.exitAngle) * spd;
            car.vy = Math.sin(portal.exitAngle) * spd;
          }

          if (
            typeof portal.advanceCheckpointTo === 'number' &&
            raceState &&
            raceState.nextCheckpoint < portal.advanceCheckpointTo
          ) {
            const bypassed = portal.advanceCheckpointTo - raceState.nextCheckpoint;
            raceState.score += bypassed * 150;
            raceState.nextCheckpoint = portal.advanceCheckpointTo;
          }

          if (raceState) {
            if (portal.label) {
              raceState.routesTaken.push(portal.label);
            }
            const portalBonus = portal.label === 'RISK' ? 350 : portal.label === 'SAFE' ? 200 : 150;
            raceState.score += portalBonus;
            if (this.sound) this.sound.playPortal();
            const label = portal.label === 'RISK' ? `RISK SHORTCUT +${portalBonus}` : portal.label === 'SAFE' ? `SAFE ROUTE +${portalBonus}` : `PORTAL WARP +${portalBonus}`;
            this._spawnToast(target.x, target.y - 36, label, target.color);
          }

          // Exit activation burst
          for (let i = 0; i < 18; i++) {
            const a = (Math.PI * 2 * i) / 18;
            this._spawnParticle(
              target.x,
              target.y,
              Math.cos(a) * 180,
              Math.sin(a) * 180,
              target.color,
              0.5
            );
          }
          break;
        }
      }
    }

    _checkCheckpointsAndFinish(car, level, raceState) {
      const nextIdx = raceState.nextCheckpoint;
      if (nextIdx < level.checkpoints.length) {
        const cp = level.checkpoints[nextIdx];
        if (this._circleIntersectsRect(car.x, car.y, CONFIG.CAR.RADIUS, cp)) {
          raceState.nextCheckpoint += 1;
          raceState.score += 150;
          if (this.sound) this.sound.playCheckpoint();
          this._spawnToast(car.x, car.y - 28, 'CHECKPOINT +150', '#34d399');
          return;
        }

        // Penalize crossing a future checkpoint out of order (missed earlier checkpoint)
        if (car.skipCooldown <= 0) {
          for (let i = nextIdx + 1; i < level.checkpoints.length; i++) {
            if (this._circleIntersectsRect(car.x, car.y, CONFIG.CAR.RADIUS, level.checkpoints[i])) {
              raceState.score = Math.max(0, raceState.score - 40);
              raceState.missedCheckpoints = (raceState.missedCheckpoints || 0) + 1;
              car.skipCooldown = 1.2;
              break;
            }
          }
        }
        return;
      }

      // All checkpoints cleared for this lap -> check finish line
      if (this._circleIntersectsRect(car.x, car.y, CONFIG.CAR.RADIUS, level.finishLine)) {
        raceState.score += 300;
        if (raceState.lap < level.laps) {
          raceState.lap += 1;
          raceState.nextCheckpoint = 0;
        } else {
          raceState.completed = true;
        }
      }
    }

    _circleIntersectsRect(cx, cy, r, rect) {
      const closestX = Math.max(rect.x, Math.min(cx, rect.x + rect.w));
      const closestY = Math.max(rect.y, Math.min(cy, rect.y + rect.h));
      const dx = cx - closestX;
      const dy = cy - closestY;
      return dx * dx + dy * dy <= r * r;
    }

    _spawnParticle(x, y, vx, vy, color, life) {
      if (this.particles.length >= 140) return;
      this.particles.push({ x, y, vx, vy, color, life, maxLife: life });
    }

    _spawnToast(x, y, text, color) {
      this.toasts.push({ x, y, text, color, life: 1.05, maxLife: 1.05 });
    }
  }

  /* =========================================================================
   * 4B. AI OPPONENT CONTROLLER
   * ========================================================================= */
  class AIController {
    constructor() {
      this.enabled = false;
      this.waypointIndex = 0;
      this.car = null;
    }

    reset(spawn) {
      this.waypointIndex = 0;
      this.car = {
        x: spawn.x,
        y: spawn.y,
        vx: 0,
        vy: 0,
        angle: spawn.angle,
        speed: 0,
        drifting: false,
        accelerating: false,
        braking: false,
        steerInput: 0,
        portalCooldown: 0,
        boostCooldown: 0,
        hazardCooldown: 0,
        wallPenaltyCooldown: 0,
        skipCooldown: 0,
        hazardFlash: 0,
        teleportAnim: 0,
        teleportColor: '#fb923c',
        isAI: true
      };
    }

    update(dt, level, physics, timeSec) {
      if (!this.enabled || !this.car || !level.aiWaypoints || !level.aiWaypoints.length) return;

      const waypoints = level.aiWaypoints;
      const target = waypoints[this.waypointIndex];
      const dist = Math.hypot(target.x - this.car.x, target.y - this.car.y);

      if (dist < 42) {
        this.waypointIndex = (this.waypointIndex + 1) % waypoints.length;
      }

      const nextTarget = waypoints[this.waypointIndex];
      const desiredAngle = Math.atan2(nextTarget.y - this.car.y, nextTarget.x - this.car.x);
      let angleDiff = Math.atan2(Math.sin(desiredAngle - this.car.angle), Math.cos(desiredAngle - this.car.angle));

      // Obstacle & active hazard feeler avoidance
      const feelerDist = 42;
      const leftBlocked = this._isPointBlocked(
        this.car.x + Math.cos(this.car.angle - 0.45) * feelerDist,
        this.car.y + Math.sin(this.car.angle - 0.45) * feelerDist,
        level
      );
      const rightBlocked = this._isPointBlocked(
        this.car.x + Math.cos(this.car.angle + 0.45) * feelerDist,
        this.car.y + Math.sin(this.car.angle + 0.45) * feelerDist,
        level
      );

      if (leftBlocked && !rightBlocked) angleDiff += 0.55;
      else if (rightBlocked && !leftBlocked) angleDiff -= 0.55;

      // Speed variation so the AI provides fair, dynamic racing pressure
      const paceScale = (0.78 + 0.14 * Math.sin(timeSec * 1.1)) * (Math.abs(angleDiff) > 0.75 ? 0.78 : 1);

      const controls = {
        accelerate: true,
        reverse: false,
        left: angleDiff < -0.08,
        right: angleDiff > 0.08,
        drift: Math.abs(angleDiff) > 1.15
      };

      const prevCooldown = this.car.portalCooldown;
      physics.stepCarKinematics(this.car, dt, controls, level, paceScale);
      physics._checkBoostPads(this.car, level.boostPads);
      physics._checkHazards(this.car, level.hazards, timeSec, null);
      physics._checkPortals(this.car, level.portals, null);

      // Snap waypoint to post-portal destination if AI just warped
      if (prevCooldown === 0 && this.car.portalCooldown > 0) {
        let bestIdx = this.waypointIndex;
        let bestDist = Infinity;
        waypoints.forEach((wp, idx) => {
          const d = Math.hypot(wp.x - this.car.x, wp.y - this.car.y);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
        });
        this.waypointIndex = (bestIdx + 1) % waypoints.length;
      }
    }

    _isPointBlocked(px, py, level) {
      const margin = CONFIG.WALL_THICKNESS + 10;
      if (
        px < margin ||
        px > CONFIG.ARENA_WIDTH - margin ||
        py < margin ||
        py > CONFIG.ARENA_HEIGHT - margin
      ) {
        return true;
      }
      for (const w of level.walls) {
        if (px >= w.x - 10 && px <= w.x + w.w + 10 && py >= w.y - 10 && py <= w.y + w.h + 10) {
          return true;
        }
      }
      return false;
    }
  }

  /* =========================================================================
   * 5. RENDERER
   * ========================================================================= */
  class Renderer {
    constructor(canvas, wrapper) {
      this.canvas = canvas;
      this.wrapper = wrapper;
      this.ctx = canvas.getContext('2d');
      this.scale = 1;
      this.bgCache = this._buildBgCache();
      this.resize = this.resize.bind(this);
    }

    _buildBgCache() {
      const W = CONFIG.ARENA_WIDTH;
      const H = CONFIG.ARENA_HEIGHT;
      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      const octx = off.getContext('2d');

      const bgGrad = octx.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, W * 0.75);
      bgGrad.addColorStop(0, '#0b1428');
      bgGrad.addColorStop(1, '#04070f');
      octx.fillStyle = bgGrad;
      octx.fillRect(0, 0, W, H);

      octx.strokeStyle = 'rgba(56, 189, 248, 0.055)';
      octx.lineWidth = 1;
      const step = 40;
      octx.beginPath();
      for (let x = 0; x <= W; x += step) {
        octx.moveTo(x, 0);
        octx.lineTo(x, H);
      }
      for (let y = 0; y <= H; y += step) {
        octx.moveTo(0, y);
        octx.lineTo(W, y);
      }
      octx.stroke();
      return off;
    }

    init() {
      this.resize();
      window.addEventListener('resize', this.resize);
    }

    destroy() {
      window.removeEventListener('resize', this.resize);
    }

    resize() {
      const rect = this.wrapper.getBoundingClientRect();
      const targetRatio = CONFIG.ARENA_WIDTH / CONFIG.ARENA_HEIGHT;
      let displayW = rect.width;
      let displayH = displayW / targetRatio;

      if (displayH > rect.height) {
        displayH = rect.height;
        displayW = displayH * targetRatio;
      }

      const dpr = window.devicePixelRatio || 1;
      this.canvas.style.width = `${Math.floor(displayW)}px`;
      this.canvas.style.height = `${Math.floor(displayH)}px`;
      this.canvas.width = Math.floor(CONFIG.ARENA_WIDTH * dpr);
      this.canvas.height = Math.floor(CONFIG.ARENA_HEIGHT * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    render(level, physics, raceState, timeSec, aiController = null, hazardTime = timeSec) {
      const ctx = this.ctx;
      const W = CONFIG.ARENA_WIDTH;
      const H = CONFIG.ARENA_HEIGHT;

      // Blit pre-rendered sci-fi background & cyber-grid
      ctx.drawImage(this.bgCache, 0, 0);

      // Subtle animated horizon scanline
      const scanY = (timeSec * 45) % H;
      const scanGrad = ctx.createLinearGradient(0, scanY - 18, 0, scanY + 18);
      scanGrad.addColorStop(0, 'transparent');
      scanGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.04)');
      scanGrad.addColorStop(1, 'transparent');
      ctx.fillStyle = scanGrad;
      ctx.fillRect(0, scanY - 18, W, 36);

      this._drawRacingLanes(ctx, W, H, timeSec);
      this._drawStartGrid(ctx, level.spawn, timeSec);
      this._drawFinishLine(ctx, level.finishLine, timeSec);
      this._drawCheckpoints(ctx, level.checkpoints, raceState.nextCheckpoint, timeSec);
      this._drawBoostPads(ctx, level.boostPads, timeSec);
      this._drawHazards(ctx, level.hazards, hazardTime);
      this._drawPortals(ctx, level.portals, timeSec);
      this._drawWalls(ctx, level.walls, timeSec);
      this._drawDecorations(ctx, W, H, timeSec);
      this._drawParticles(ctx, physics.particles);
      if (aiController && aiController.enabled && aiController.car) {
        this._drawCar(ctx, aiController.car, true);
      }
      this._drawCar(ctx, physics.car, false);
      this._drawToasts(ctx, physics.toasts);

      if (level.tutorialHint) {
        let text = level.tutorialHint;
        if (raceState.nextCheckpoint === 0) {
          text = 'STEP 1 (STEERING): Use WASD / Arrows to drive through the green checkpoint';
        } else if (raceState.nextCheckpoint === 1) {
          text = 'STEP 2 (ROUTE SELECTION): Enter SAFE (wide) or RISK (shortcut) portal';
        } else if (raceState.nextCheckpoint < level.checkpoints.length) {
          text = 'STEP 3 (CHECKPOINTS): Clear the remaining green checkpoints in order';
        } else {
          text = 'FINAL OBJECTIVE: Finish Line active — cross FINISH to complete the lap!';
        }

        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        ctx.lineWidth = 1;
        ctx.font = '700 11px "Segoe UI", sans-serif';
        const w = ctx.measureText(text).width + 24;
        ctx.beginPath();
        ctx.roundRect(W / 2 - w / 2, H - 56, w, 24, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, W / 2, H - 44);
        ctx.restore();
      }
    }

    _drawRacingLanes(ctx, W, H, timeSec) {
      const T = CONFIG.WALL_THICKNESS;
      const pad = T + 70;
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
      ctx.lineWidth = 2;
      ctx.setLineDash([22, 18]);
      ctx.lineDashOffset = -timeSec * 48;
      ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);

      // Inner lane guide
      const innerPad = T + 115;
      ctx.strokeStyle = 'rgba(251, 146, 60, 0.12)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([12, 24]);
      ctx.lineDashOffset = timeSec * 36;
      ctx.strokeRect(innerPad, innerPad, W - innerPad * 2, H - innerPad * 2);
      ctx.restore();
    }

    _drawStartGrid(ctx, spawn, timeSec) {
      const pulse = 0.65 + 0.35 * Math.sin(timeSec * 4);
      ctx.save();
      ctx.translate(spawn.x, spawn.y);
      ctx.rotate(spawn.angle);

      // Starting grid box
      ctx.strokeStyle = `rgba(56, 189, 248, ${0.45 + pulse * 0.35})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(-28, -22, 56, 44);

      // Grid corner brackets
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(24, -22, 4, 10);
      ctx.fillRect(24, 12, 4, 10);

      ctx.fillStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.font = '700 10px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('START', 0, -28);
      ctx.restore();
    }

    _drawWalls(ctx, walls, timeSec) {
      const glow = 0.55 + 0.2 * Math.sin(timeSec * 3);
      ctx.save();
      for (const wall of walls) {
        ctx.fillStyle = '#0b1222';
        ctx.fillRect(wall.x, wall.y, wall.w, wall.h);

        // Fast dual-stroke neon boundary glow (avoids expensive per-wall shadowBlur)
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.lineWidth = 5;
        ctx.strokeRect(wall.x + 1, wall.y + 1, wall.w - 2, wall.h - 2);

        ctx.strokeStyle = `rgba(56, 189, 248, ${glow})`;
        ctx.lineWidth = 1.8;
        ctx.strokeRect(wall.x + 1, wall.y + 1, wall.w - 2, wall.h - 2);
      }
      ctx.restore();
    }

    _drawDecorations(ctx, W, H, timeSec) {
      const T = CONFIG.WALL_THICKNESS;
      const corners = [
        { x: T + 14, y: T + 14 },
        { x: W - T - 14, y: T + 14 },
        { x: T + 14, y: H - T - 14 },
        { x: W - T - 14, y: H - T - 14 }
      ];
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 5);

      for (const c of corners) {
        ctx.save();
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = `rgba(251, 146, 60, ${0.4 + pulse * 0.6})`;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    _drawFinishLine(ctx, line, timeSec) {
      const size = 12;
      const cols = Math.max(1, Math.ceil(line.w / size));
      const rows = Math.max(1, Math.ceil(line.h / size));
      ctx.save();

      // Finish zone outer glow
      ctx.shadowColor = '#f8fafc';
      ctx.shadowBlur = 12;
      ctx.strokeStyle = `rgba(248, 250, 252, ${0.5 + 0.3 * Math.sin(timeSec * 5)})`;
      ctx.lineWidth = 2;
      ctx.strokeRect(line.x - 2, line.y - 2, line.w + 4, line.h + 4);

      ctx.beginPath();
      ctx.rect(line.x, line.y, line.w, line.h);
      ctx.clip();

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#f8fafc' : '#0f172a';
          ctx.fillRect(line.x + c * size, line.y + r * size, size, size);
        }
      }
      ctx.restore();

      ctx.save();
      ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
      ctx.font = '700 10px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('FINISH', line.x + line.w / 2, line.y - 8);
      ctx.restore();
    }

    _drawCheckpoints(ctx, checkpoints, nextIdx) {
      checkpoints.forEach((cp, idx) => {
        const isNext = idx === nextIdx;
        const isPassed = idx < nextIdx;
        ctx.save();
        ctx.fillStyle = isNext
          ? 'rgba(52, 211, 153, 0.28)'
          : isPassed
          ? 'rgba(148, 163, 184, 0.1)'
          : 'rgba(56, 189, 248, 0.08)';
        ctx.strokeStyle = isNext
          ? '#34d399'
          : isPassed
          ? 'rgba(148, 163, 184, 0.25)'
          : 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = isNext ? 2.5 : 1;
        ctx.fillRect(cp.x, cp.y, cp.w, cp.h);
        ctx.strokeRect(cp.x, cp.y, cp.w, cp.h);
        ctx.restore();
      });
    }

    _drawBoostPads(ctx, boostPads, timeSec) {
      if (!boostPads) return;
      for (const pad of boostPads) {
        const pulse = 0.6 + 0.4 * Math.sin(timeSec * 6);
        ctx.save();
        ctx.fillStyle = `rgba(52, 211, 153, ${0.18 + pulse * 0.15})`;
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 2;
        ctx.fillRect(pad.x, pad.y, pad.w, pad.h);
        ctx.strokeRect(pad.x, pad.y, pad.w, pad.h);

        // Direction chevron
        const cx = pad.x + pad.w / 2;
        const cy = pad.y + pad.h / 2;
        ctx.translate(cx, cy);
        ctx.rotate(pad.angle);
        ctx.strokeStyle = '#ecfdf5';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(-8, -8);
        ctx.lineTo(6, 0);
        ctx.lineTo(-8, 8);
        ctx.stroke();
        ctx.restore();
      }
    }

    _drawHazards(ctx, hazards, timeSec) {
      if (!hazards) return;
      for (const h of hazards) {
        ctx.save();
        if (h.type === 'spinner') {
          const angle = timeSec * h.speed + (h.phase || 0);
          ctx.translate(h.x, h.y);
          ctx.rotate(angle);

          ctx.shadowColor = '#f43f5e';
          ctx.shadowBlur = 12;
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = h.thickness;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-h.length / 2, 0);
          ctx.lineTo(h.length / 2, 0);
          ctx.stroke();

          ctx.strokeStyle = '#fff1f2';
          ctx.lineWidth = 3;
          ctx.stroke();

          // Center emitter hub
          ctx.fillStyle = '#0f172a';
          ctx.strokeStyle = '#f43f5e';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(0, 0, 8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else if (h.type === 'patrol') {
          const t = 0.5 + 0.5 * Math.sin(timeSec * h.speed + (h.phase || 0));
          const cx = h.x1 + (h.x2 - h.x1) * t;
          const cy = h.y1 + (h.y2 - h.y1) * t;

          // Track guide rail
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.25)';
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 6]);
          ctx.beginPath();
          ctx.moveTo(h.x1, h.y1);
          ctx.lineTo(h.x2, h.y2);
          ctx.stroke();
          ctx.setLineDash([]);

          // Laser gate
          ctx.shadowColor = '#f43f5e';
          ctx.shadowBlur = 12;
          ctx.fillStyle = '#f43f5e';
          ctx.fillRect(cx - h.w / 2, cy - h.h / 2, h.w, h.h);
          ctx.fillStyle = '#ffe4e6';
          ctx.fillRect(cx - h.w / 2 + 2, cy - h.h / 2 + 2, h.w - 4, h.h - 4);
        } else if (h.type === 'pulse') {
          const cycle = (timeSec + (h.phase || 0)) % h.period;
          const activeStart = h.period - h.activeDuration;
          const warnStart = activeStart - 0.9;
          const isActive = cycle >= activeStart;
          const isWarning = !isActive && cycle >= warnStart;

          if (isActive) {
            ctx.shadowColor = '#f43f5e';
            ctx.shadowBlur = 14;
            ctx.fillStyle = 'rgba(244, 63, 94, 0.42)';
            ctx.strokeStyle = '#fb7185';
          } else if (isWarning) {
            const blink = 0.4 + 0.5 * Math.abs(Math.sin(timeSec * 16));
            ctx.fillStyle = `rgba(251, 146, 60, ${0.15 + blink * 0.2})`;
            ctx.strokeStyle = '#fb923c';
          } else {
            ctx.fillStyle = 'rgba(148, 163, 184, 0.06)';
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
          }

          ctx.lineWidth = isActive || isWarning ? 2 : 1;
          ctx.fillRect(h.x, h.y, h.w, h.h);
          ctx.strokeRect(h.x, h.y, h.w, h.h);

          if (isActive || isWarning) {
            ctx.fillStyle = isActive ? '#ffe4e6' : '#fed7aa';
            ctx.font = '700 9px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(isActive ? 'HAZARD' : 'CHARGE', h.x + h.w / 2, h.y + h.h / 2);
          }
        }
        ctx.restore();
      }
    }

    _drawPortals(ctx, portals, timeSec) {
      for (const portal of portals) {
        const target = portals.find((p) => p.id === portal.targetId);
        const dirAngle = target
          ? Math.atan2(target.y - portal.y, target.x - portal.x)
          : 0;

        ctx.save();
        ctx.translate(portal.x, portal.y);

        // Outer glow
        const grad = ctx.createRadialGradient(0, 0, 4, 0, 0, portal.radius * 1.45);
        grad.addColorStop(0, portal.color);
        grad.addColorStop(0.5, `${portal.color}55`);
        grad.addColorStop(1, 'transparent');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, portal.radius * 1.45, 0, Math.PI * 2);
        ctx.fill();

        // Outer rotating ring
        ctx.save();
        ctx.rotate(timeSec * 3.5);
        ctx.strokeStyle = portal.color;
        ctx.lineWidth = 3;
        ctx.setLineDash([12, 8]);
        ctx.beginPath();
        ctx.arc(0, 0, portal.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Inner counter-rotating energy ring
        ctx.save();
        ctx.rotate(-timeSec * 5);
        ctx.strokeStyle = '#f8fafc';
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([6, 10]);
        ctx.beginPath();
        ctx.arc(0, 0, portal.radius * 0.62, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Orbiting energy particles
        for (let i = 0; i < 3; i++) {
          const a = timeSec * 4 + (i * Math.PI * 2) / 3;
          const px = Math.cos(a) * (portal.radius + 5);
          const py = Math.sin(a) * (portal.radius + 5);
          ctx.fillStyle = portal.color;
          ctx.beginPath();
          ctx.arc(px, py, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Directional indicator pointing toward linked destination
        if (target) {
          ctx.save();
          ctx.rotate(dirAngle);
          ctx.fillStyle = '#f8fafc';
          ctx.beginPath();
          ctx.moveTo(portal.radius + 11, 0);
          ctx.lineTo(portal.radius + 4, -5);
          ctx.lineTo(portal.radius + 4, 5);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }

        // Portal ID badge
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 10px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(portal.id, 0, 0);

        if (portal.label) {
          ctx.fillStyle = portal.color;
          ctx.font = '800 9px "Segoe UI", sans-serif';
          ctx.fillText(portal.label, 0, portal.radius + 14);
        }

        if (portal.hint) {
          const text = `${portal.label}: ${portal.hint}`;
          ctx.font = '700 9px "Segoe UI", sans-serif';
          const padX = 7;
          const boxW = ctx.measureText(text).width + padX * 2;
          const boxH = 16;
          const boxY = -portal.radius - 26;

          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.strokeStyle = portal.color;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(-boxW / 2, boxY, boxW, boxH, 4);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = '#f8fafc';
          ctx.fillText(text, 0, boxY + boxH / 2 + 0.5);
        }

        ctx.restore();
      }
    }

    _drawParticles(ctx, particles) {
      for (const p of particles) {
        const alpha = Math.max(0, p.life / p.maxLife);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    _drawToasts(ctx, toasts) {
      if (!toasts || !toasts.length) return;
      ctx.save();
      ctx.font = '800 12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const t of toasts) {
        ctx.globalAlpha = Math.max(0, t.life / t.maxLife);
        ctx.fillStyle = t.color || '#38bdf8';
        ctx.shadowColor = t.color || '#38bdf8';
        ctx.shadowBlur = 8;
        ctx.fillText(t.text, t.x, t.y);
      }
      ctx.restore();
    }

    _drawCar(ctx, car, isAI = false) {
      const { WIDTH, HEIGHT } = CONFIG.CAR;
      const halfW = WIDTH / 2;
      const halfH = HEIGHT / 2;
      const wheelAngle = (car.steerInput || 0) * 0.35;
      const bodyColor = isAI ? '#f97316' : '#0ea5e9';
      const trimColor = isAI ? '#fed7aa' : '#bae6fd';
      const glowColor = isAI ? '#fb923c' : car.drifting ? '#fb923c' : '#38bdf8';

      ctx.save();
      ctx.translate(car.x, car.y);
      if (isAI) {
        ctx.save();
        ctx.fillStyle = '#fed7aa';
        ctx.font = '800 9px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('AI', 0, -halfH - 10);
        ctx.restore();
      }
      ctx.rotate(car.angle);

      // Brief teleportation transition animation
      if (car.teleportAnim > 0) {
        const t = car.teleportAnim / 0.25;
        const scale = 1 + 0.32 * t;
        ctx.scale(scale, scale);
        ctx.save();
        ctx.strokeStyle = car.teleportColor || '#38bdf8';
        ctx.globalAlpha = t;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, 24 * (1.2 - t * 0.3), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Hazard hit flash
      if (car.hazardFlash > 0) {
        ctx.save();
        ctx.strokeStyle = '#f43f5e';
        ctx.globalAlpha = car.hazardFlash / 0.45;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 22, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Subtle underglow
      ctx.save();
      ctx.shadowColor = glowColor;
      ctx.shadowBlur = 14;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.fillRect(-halfW + 2, -halfH + 3, WIDTH - 2, HEIGHT - 6);
      ctx.restore();

      // Headlight beams (clear forward-facing indicator)
      const beamGrad = ctx.createLinearGradient(halfW, 0, halfW + 52, 0);
      beamGrad.addColorStop(0, 'rgba(254, 240, 138, 0.28)');
      beamGrad.addColorStop(1, 'rgba(254, 240, 138, 0)');
      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(halfW - 2, -halfH + 3);
      ctx.lineTo(halfW + 52, -halfH - 8);
      ctx.lineTo(halfW + 52, halfH + 8);
      ctx.lineTo(halfW - 2, halfH - 3);
      ctx.closePath();
      ctx.fill();

      // Rear wheels
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 1;
      ctx.fillRect(-halfW + 3, -halfH - 3, 9, 4);
      ctx.strokeRect(-halfW + 3, -halfH - 3, 9, 4);
      ctx.fillRect(-halfW + 3, halfH - 1, 9, 4);
      ctx.strokeRect(-halfW + 3, halfH - 1, 9, 4);

      // Front pivoting wheels
      for (const wy of [-halfH - 1, halfH + 1]) {
        ctx.save();
        ctx.translate(halfW - 8, wy);
        ctx.rotate(wheelAngle);
        ctx.fillStyle = '#0f172a';
        ctx.strokeStyle = '#64748b';
        ctx.fillRect(-4.5, -2, 9, 4);
        ctx.strokeRect(-4.5, -2, 9, 4);
        ctx.restore();
      }

      // Main futuristic tapered chassis
      ctx.fillStyle = bodyColor;
      ctx.beginPath();
      ctx.moveTo(halfW + 2, 0); // Sharp nosecone
      ctx.lineTo(halfW - 6, -halfH + 1);
      ctx.lineTo(-halfW + 2, -halfH);
      ctx.lineTo(-halfW, -halfH + 4);
      ctx.lineTo(-halfW, halfH - 4);
      ctx.lineTo(-halfW + 2, halfH);
      ctx.lineTo(halfW - 6, halfH - 1);
      ctx.closePath();
      ctx.fill();

      // Aero trim stripe
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Cockpit canopy
      ctx.fillStyle = '#09111e';
      ctx.beginPath();
      ctx.moveTo(halfW - 7, 0);
      ctx.lineTo(2, -halfH + 4);
      ctx.lineTo(-8, -halfH + 4);
      ctx.lineTo(-8, halfH - 4);
      ctx.lineTo(2, halfH - 4);
      ctx.closePath();
      ctx.fill();

      // Headlights
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(halfW - 4, -halfH + 3, 4, 3);
      ctx.fillRect(halfW - 4, halfH - 6, 4, 3);

      // Engine thruster glow & brake lights
      if (car.accelerating) {
        ctx.shadowColor = '#38bdf8';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#7dd3fc';
        ctx.fillRect(-halfW - 3, -5, 4, 3);
        ctx.fillRect(-halfW - 3, 2, 4, 3);
      }

      ctx.shadowBlur = car.braking ? 10 : 0;
      ctx.shadowColor = '#fb7185';
      ctx.fillStyle = car.braking ? '#ff2a55' : '#be123c';
      ctx.fillRect(-halfW, -halfH + 3, 2.5, 4);
      ctx.fillRect(-halfW, halfH - 7, 2.5, 4);

      ctx.restore();
    }
  }

  /* =========================================================================
   * 6. GAME ENGINE
   * ========================================================================= */
  class Game {
    constructor() {
      this.canvas = document.getElementById('game-canvas');
      this.wrapper = document.getElementById('arena-wrapper');
      this.overlay = document.getElementById('overlay');
      this.overlayKicker = document.getElementById('overlay-kicker');
      this.overlayTitle = document.getElementById('overlay-title');
      this.overlayDesc = document.getElementById('overlay-desc');
      this.overlayBtn = document.getElementById('overlay-action');

      this.hudLevel = document.getElementById('hud-level');
      this.hudLap = document.getElementById('hud-lap');
      this.hudCheckpoint = document.getElementById('hud-checkpoint');
      this.hudTime = document.getElementById('hud-time');
      this.hudSpeed = document.getElementById('hud-speed');
      this.hudScore = document.getElementById('hud-score');
      this.hudRoute = document.getElementById('hud-route');
      this.hudShield = document.getElementById('hud-shield');
      this.statusStats = document.getElementById('status-stats');

      this.sound = new SoundManager();
      this.levelManager = new LevelManager();
      this.physics = new PhysicsEngine(this.sound);
      this.ai = new AIController();
      this.renderer = new Renderer(this.canvas, this.wrapper);
      this.input = new InputHandler((action) => this._handleAction(action));
      this.btnAI = document.getElementById('btn-ai');
      this.btnMute = document.getElementById('btn-mute');
      this.volumeSlider = document.getElementById('volume-slider');
      this.menuMuteBtn = document.getElementById('btn-menu-mute');
      this.menuVolumeSlider = document.getElementById('menu-volume-slider');

      this.menuViews = {
        main: document.getElementById('menu-main'),
        instructions: document.getElementById('menu-instructions'),
        sound: document.getElementById('menu-sound'),
        status: document.getElementById('menu-status')
      };
      this.levelCards = Array.from(document.querySelectorAll('.level-card'));
      this.soundReturnView = 'main';

      this.state = 'MENU'; // MENU | PLAYING | PAUSED | FAILED | GAME_OVER | LEVEL_COMPLETE | VICTORY
      this.attemptsLeft = 3;
      this.raceState = {
        lap: 1,
        nextCheckpoint: 0,
        elapsed: 0,
        completed: false,
        routesTaken: [],
        hazardHits: 0,
        wallHits: 0,
        missedCheckpoints: 0,
        score: 500
      };
      this.lastTimestamp = 0;
      this.animTime = 0;
      this.hazardTime = 0;
      this.activeMenuView = 'main';
      this._initialized = false;

      this._loop = this._loop.bind(this);
    }

    init() {
      if (this._initialized) return;
      this._initialized = true;
      this.renderer.init();
      this.input.init();
      this._loadCurrentLevel();

      this.overlayBtn.addEventListener('click', () => this._handleOverlayAction());
      this.btnAI.addEventListener('click', () => this._toggleAI());
      this.btnMute.addEventListener('click', () => this._toggleMute());
      this.menuMuteBtn.addEventListener('click', () => this._toggleMute());

      const onVolumeChange = (val) => {
        this.sound.unlock();
        this.sound.setVolume(val);
        this.volumeSlider.value = val;
        this.menuVolumeSlider.value = val;
      };
      this.volumeSlider.addEventListener('input', (e) => onVolumeChange(parseFloat(e.target.value)));
      this.menuVolumeSlider.addEventListener('input', (e) => onVolumeChange(parseFloat(e.target.value)));

      // Main menu & level selection controls
      document.getElementById('btn-play').addEventListener('click', () => this._handleOverlayAction());
      document.getElementById('btn-instructions').addEventListener('click', () => this._showMenuView('instructions'));
      document.getElementById('btn-inst-back').addEventListener('click', () => this._showMenuView('main'));
      document.getElementById('btn-sound').addEventListener('click', () => {
        this.soundReturnView = 'main';
        this._showMenuView('sound');
      });
      document.getElementById('btn-sound-back').addEventListener('click', () => this._showMenuView(this.soundReturnView));
      document.getElementById('btn-menu-restart').addEventListener('click', () => {
        this._selectLevel(0);
        this._restartLevel();
      });

      this.levelCards.forEach((card) => {
        card.addEventListener('click', () => {
          const idx = parseInt(card.dataset.level, 10);
          this._selectLevel(idx);
        });
      });

      // Status / Pause menu controls
      document.getElementById('btn-status-sound').addEventListener('click', () => {
        this.soundReturnView = 'status';
        this._showMenuView('sound');
      });
      document.getElementById('btn-status-restart').addEventListener('click', () => this._restartLevel());
      document.getElementById('btn-status-exit').addEventListener('click', () => this._exitToMainMenu());

      document.getElementById('btn-restart').addEventListener('click', () => this._restartLevel());
      document.getElementById('btn-pause').addEventListener('click', () => this._togglePause());

      this._showMenuView('main');

      requestAnimationFrame(this._loop);
    }

    _selectLevel(idx) {
      if (idx < 0 || idx >= this.levelManager.levels.length) return;
      this.levelManager.currentIndex = idx;
      this.attemptsLeft = 3;
      this.levelCards.forEach((c, i) => c.classList.toggle('selected', i === idx));
      this._loadCurrentLevel();
    }

    _showMenuView(viewName) {
      this.activeMenuView = viewName;
      Object.entries(this.menuViews).forEach(([key, el]) => {
        el.classList.toggle('hidden', key !== viewName);
      });
      this.overlay.classList.add('visible');
    }

    _exitToMainMenu() {
      this.state = 'MENU';
      this.attemptsLeft = 3;
      this._loadCurrentLevel();
      this._showMenuView('main');
    }

    _loadCurrentLevel() {
      const level = this.levelManager.getCurrentLevel();
      this.input.clear();
      this.physics.resetCar(level.spawn);
      this.ai.reset(level.aiSpawn || level.spawn);
      this.hazardTime = 0;
      this.raceState = {
        lap: 1,
        nextCheckpoint: 0,
        elapsed: 0,
        completed: false,
        routesTaken: [],
        hazardHits: 0,
        wallHits: 0,
        missedCheckpoints: 0,
        score: 500
      };
      this._updateHUD();
    }

    _toggleAI() {
      this.ai.enabled = !this.ai.enabled;
      this.btnAI.textContent = this.ai.enabled ? 'AI Rival: ON' : 'AI Rival: OFF';
      this.btnAI.classList.toggle('active', this.ai.enabled);
      if (this.ai.enabled) {
        const level = this.levelManager.getCurrentLevel();
        this.ai.reset(level.aiSpawn || level.spawn);
      }
    }

    _toggleMute() {
      this.sound.unlock();
      const muted = this.sound.toggleMute();
      this.btnMute.textContent = muted ? '🔇' : '🔊';
      this.menuMuteBtn.textContent = muted ? 'Muted 🔇' : 'Unmuted 🔊';
    }

    _handleAction(action) {
      if (action === 'mute') {
        this._toggleMute();
      } else if (
        action === 'restart' &&
        ['PLAYING', 'PAUSED', 'FAILED', 'GAME_OVER'].includes(this.state)
      ) {
        this._restartLevel();
      } else if (action === 'pause' && (this.state === 'PLAYING' || this.state === 'PAUSED')) {
        this._togglePause();
      } else if (
        action === 'confirm' &&
        this.state !== 'PLAYING' &&
        (this.activeMenuView === 'main' || this.activeMenuView === 'status')
      ) {
        this._handleOverlayAction();
      }
    }

    _handleOverlayAction() {
      this.sound.unlock();
      this.sound.startMusic();
      if (this.state === 'MENU' || this.state === 'PAUSED') {
        this.state = 'PLAYING';
        this._hideOverlay();
      } else if (this.state === 'FAILED') {
        this._loadCurrentLevel();
        this.state = 'PLAYING';
        this._hideOverlay();
      } else if (this.state === 'GAME_OVER') {
        this._selectLevel(0);
        this.state = 'PLAYING';
        this._hideOverlay();
      } else if (this.state === 'LEVEL_COMPLETE') {
        this.levelManager.nextLevel();
        this._selectLevel(this.levelManager.currentIndex);
        this.state = 'PLAYING';
        this._hideOverlay();
      } else if (this.state === 'VICTORY') {
        this._selectLevel(0);
        this.state = 'PLAYING';
        this._hideOverlay();
      }
    }

    _restartLevel() {
      if (this.state === 'GAME_OVER' || this.attemptsLeft <= 0) {
        this.attemptsLeft = 3;
      }
      this._loadCurrentLevel();
      this.state = 'PLAYING';
      this._hideOverlay();
    }

    _togglePause() {
      if (this.state === 'PLAYING') {
        this.state = 'PAUSED';
        this._showOverlay('RACE PAUSED', 'TAKE A BREATHER', 'Press P, Escape, or Resume to continue.', 'Resume');
      } else if (this.state === 'PAUSED') {
        this.state = 'PLAYING';
        this._hideOverlay();
      }
    }

    _showOverlay(kicker, title, desc, btnText, stats = null) {
      this.overlayKicker.textContent = kicker;
      this.overlayTitle.textContent = title;
      this.overlayDesc.textContent = desc;
      this.overlayBtn.textContent = btnText;

      if (stats && stats.length) {
        this.statusStats.innerHTML = stats
          .map((s) => `<div class="status-stat"><span>${s.label}</span><strong>${s.value}</strong></div>`)
          .join('');
        this.statusStats.classList.remove('hidden');
      } else {
        this.statusStats.innerHTML = '';
        this.statusStats.classList.add('hidden');
      }

      this._showMenuView('status');
    }

    _hideOverlay() {
      this.overlay.classList.remove('visible');
    }

    _updateHUD() {
      const level = this.levelManager.getCurrentLevel();
      const timeLimit = level.timeLimit || 60;
      const remaining = Math.max(0, timeLimit - this.raceState.elapsed);
      const selectedRoute = this.raceState.routesTaken.length
        ? this.raceState.routesTaken[this.raceState.routesTaken.length - 1]
        : 'NONE';

      if (!level._pairsText) {
        const pairs = [];
        for (let i = 0; i < level.portals.length; i += 2) {
          const p = level.portals[i];
          if (p) pairs.push(`${p.id}→${p.targetId}`);
        }
        level._pairsText = pairs.join(', ');
      }

      const maxDamage = level.maxDamage || 8;
      const damage = (this.raceState.hazardHits || 0) * 2 + (this.raceState.wallHits || 0);
      const shieldPct = Math.max(0, Math.round(((maxDamage - damage) / maxDamage) * 100));

      const nextHud = {
        level: `${this.levelManager.currentIndex + 1} / ${this.levelManager.levels.length} (${level.name})`,
        lap: `${this.raceState.lap} / ${level.laps}`,
        cp: `${this.raceState.nextCheckpoint} / ${level.checkpoints.length}`,
        time: `${remaining.toFixed(2)}s`,
        timeWarn: remaining <= 10,
        speed: `${Math.round(this.physics.car.speed)}`,
        score: `${Math.max(0, Math.round(this.raceState.score))}`,
        route: `${selectedRoute} | ${level._pairsText}`,
        shield: `${shieldPct}% • ${this.attemptsLeft} TRY`,
        shieldWarn: shieldPct <= 35
      };

      const prev = this._lastHud || {};
      if (prev.level !== nextHud.level) this.hudLevel.textContent = nextHud.level;
      if (prev.lap !== nextHud.lap) this.hudLap.textContent = nextHud.lap;
      if (prev.cp !== nextHud.cp) this.hudCheckpoint.textContent = nextHud.cp;
      if (prev.time !== nextHud.time) this.hudTime.textContent = nextHud.time;
      if (prev.timeWarn !== nextHud.timeWarn) this.hudTime.classList.toggle('warning', nextHud.timeWarn);
      if (prev.speed !== nextHud.speed) this.hudSpeed.textContent = nextHud.speed;
      if (prev.score !== nextHud.score) this.hudScore.textContent = nextHud.score;
      if (prev.route !== nextHud.route) this.hudRoute.textContent = nextHud.route;
      if (prev.shield !== nextHud.shield) this.hudShield.textContent = nextHud.shield;
      if (prev.shieldWarn !== nextHud.shieldWarn) this.hudShield.classList.toggle('warning', nextHud.shieldWarn);
      this._lastHud = nextHud;
    }

    _loop(timestamp) {
      if (!this.lastTimestamp) this.lastTimestamp = timestamp;
      const dt = Math.min(0.05, (timestamp - this.lastTimestamp) / 1000);
      this.lastTimestamp = timestamp;
      this.animTime += dt;

      const level = this.levelManager.getCurrentLevel();

      if (this.state === 'PLAYING') {
        this.raceState.elapsed += dt;
        this.hazardTime += dt;
        const controls = this.input.getControls();
        this.physics.update(dt, controls, level, this.raceState, this.hazardTime);
        this.ai.update(dt, level, this.physics, this.hazardTime);
        if (this.ai.enabled && this.ai.car) {
          this.physics.resolveVehicleCollision(this.physics.car, this.ai.car, level.walls);
        }
        this.sound.updateVehicleAudio(this.physics.car, true);
        this._updateHUD();

        const remaining = (level.timeLimit || 60) - this.raceState.elapsed;
        const maxDamage = level.maxDamage || 8;
        const damage = (this.raceState.hazardHits || 0) * 2 + (this.raceState.wallHits || 0);

        if ((remaining <= 0 || damage >= maxDamage) && !this.raceState.completed) {
          this.sound.updateVehicleAudio(this.physics.car, false);
          this.sound.playFail();
          this.attemptsLeft = Math.max(0, this.attemptsLeft - 1);

          const reason = remaining <= 0 ? 'TIME EXPIRED' : 'EXCESSIVE COLLISIONS';
          const score = Math.max(0, Math.round(this.raceState.score));
          const stats = [
            { label: 'SCORE', value: `${score}` },
            { label: 'TIME', value: `${this.raceState.elapsed.toFixed(2)}s` },
            { label: 'CHECKPOINTS', value: `${this.raceState.nextCheckpoint}/${level.checkpoints.length}` },
            { label: 'HAZARD HITS', value: `${this.raceState.hazardHits}` },
            { label: 'WALL HITS', value: `${this.raceState.wallHits}` },
            { label: 'ATTEMPTS LEFT', value: `${this.attemptsLeft}` }
          ];

          if (this.attemptsLeft > 0) {
            this.state = 'FAILED';
            this._showOverlay(
              `${level.name.toUpperCase()} — ${reason}`,
              'ATTEMPT FAILED',
              `You have ${this.attemptsLeft} racing attempt${this.attemptsLeft === 1 ? '' : 's'} remaining.`,
              `Retry Attempt (${this.attemptsLeft} Left)`,
              stats
            );
          } else {
            this.state = 'GAME_OVER';
            this._showOverlay(
              `${reason} — NO ATTEMPTS LEFT`,
              'GAME OVER',
              'All 3 racing attempts were exhausted. Restart the challenge from Level 1!',
              'Restart Challenge',
              stats
            );
          }
        } else if (this.raceState.completed) {
          this.sound.updateVehicleAudio(this.physics.car, false);
          this.sound.playWin();
          const riskCount = this.raceState.routesTaken.filter((r) => r === 'RISK').length;
          const hazardHits = this.raceState.hazardHits || 0;
          const wallHits = this.raceState.wallHits || 0;
          const missed = this.raceState.missedCheckpoints || 0;
          const parTime = level.parTime || 35;
          const timeDelta = parTime - this.raceState.elapsed;
          const timeBonus = Math.round(timeDelta >= 0 ? timeDelta * 35 : timeDelta * 25);
          const cleanRiskBonus = riskCount > 0 && hazardHits === 0 ? 400 : 0;
          const score = Math.max(0, Math.round(this.raceState.score + timeBonus + cleanRiskBonus));

          const routesSummary = this.raceState.routesTaken.length
            ? this.raceState.routesTaken.join(' → ')
            : 'Direct';
          const stats = [
            { label: 'FINAL SCORE', value: `${score}` },
            { label: 'TIME', value: `${this.raceState.elapsed.toFixed(2)}s` },
            { label: 'ROUTES', value: routesSummary },
            { label: 'COLLISIONS', value: `${hazardHits + wallHits}` },
            { label: 'SKIPPED CP', value: `${missed}` },
            { label: 'CLEAN RISK', value: cleanRiskBonus > 0 ? `+${cleanRiskBonus}` : '0' }
          ];

          if (this.levelManager.hasNextLevel()) {
            this.state = 'LEVEL_COMPLETE';
            this._showOverlay(
              `${level.name.toUpperCase()} CLEARED`,
              `SCORE: ${score}`,
              'All checkpoints & finish line objectives completed!',
              `Continue to Level ${this.levelManager.currentIndex + 2}`,
              stats
            );
          } else {
            this.state = 'VICTORY';
            this._showOverlay(
              'CHAMPIONSHIP COMPLETE',
              `FINAL SCORE: ${score}`,
              'You conquered every Portal Racer arena!',
              'Play Again',
              stats
            );
          }
        }
      } else {
        this.sound.updateVehicleAudio(this.physics.car, false);
      }

      this.renderer.render(level, this.physics, this.raceState, this.animTime, this.ai, this.hazardTime);
      requestAnimationFrame(this._loop);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    const game = new Game();
    game.init();
  });
})();
