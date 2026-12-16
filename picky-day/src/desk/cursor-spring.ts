// BlueCursorView.cursorFollowAnimation: .spring(response: 0.3, dampingFraction: 0.65, blendDuration: 0).
const omega = (2 * Math.PI) / 0.3;
const decay = 0.65 * omega;
const frequency = Math.sqrt(omega ** 2 - decay ** 2);
const sampleMs = 1000 / 60; // PickyCursorTrackingClock samples the target, not the animation, at 60 Hz.

export class CursorSpring {
  x: number;
  y: number;
  private targetX: number;
  private targetY: number;
  private vx = 0;
  private vy = 0;
  private lastFrame: number;
  private nextSample: number;

  constructor(x: number, y: number, now: number) {
    this.x = this.targetX = x;
    this.y = this.targetY = y;
    this.lastFrame = now;
    this.nextSample = now + sampleMs;
  }

  // Advance the previous target to this frame, then retarget without losing momentum.
  // The exact damped oscillator solution keeps the curve independent of the display refresh rate.
  step(x: number, y: number, now: number) {
    const dt = (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    const envelope = Math.exp(-decay * dt);
    const c = envelope * Math.cos(frequency * dt);
    const s = (envelope * Math.sin(frequency * dt)) / frequency;
    const dx = this.x - this.targetX;
    const dy = this.y - this.targetY;
    this.x = this.targetX + (c + decay * s) * dx + s * this.vx;
    this.y = this.targetY + (c + decay * s) * dy + s * this.vy;
    this.vx = (c - decay * s) * this.vx - omega ** 2 * s * dx;
    this.vy = (c - decay * s) * this.vy - omega ** 2 * s * dy;

    // Allow for rounded frame timestamps and skip missed samples after a pause.
    if (now + 0.5 >= this.nextSample) {
      this.targetX = x;
      this.targetY = y;
      this.nextSample += (1 + Math.floor((now + 0.5 - this.nextSample) / sampleMs)) * sampleMs;
    }
    if (Math.hypot(this.x - this.targetX, this.y - this.targetY, this.vx / omega, this.vy / omega) > 0.01)
      return true;

    this.x = this.targetX;
    this.y = this.targetY;
    this.vx = this.vy = 0;
    return this.targetX !== x || this.targetY !== y;
  }
}
