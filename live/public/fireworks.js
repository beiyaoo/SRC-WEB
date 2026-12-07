 
export class WinnerFireworks {
  constructor(now = () => Date.now()) { this.now = now; this.canvas = null; }

  show({ key, color, endsAt }) {
    if (this.canvas && this.key === key && this.endsAt === endsAt) return;
    if (!Number.isFinite(endsAt) || endsAt <= this.now()) { this.stop(); return; }
    this.stop(); this.key = key; this.endsAt = endsAt; this.color = color;
    this.finishing = false;
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'winnerFireworks'; this.canvas.className = 'winner-fireworks';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.dataset.endsAt = String(endsAt); this.canvas.dataset.color = color;
    document.body.append(this.canvas); this.ctx = this.canvas.getContext('2d');
    if (!this.ctx) { this.stop(); return; }
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.rockets = []; this.sparks = [];
    this.resize = () => {
      this.width = innerWidth; this.height = innerHeight;
      const scale = Math.min(devicePixelRatio || 1, 2);
      this.canvas.width = Math.round(this.width * scale); this.canvas.height = Math.round(this.height * scale);
      this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
      this.rockets = []; this.sparks = [];
    };
    this.resize(); window.addEventListener('resize', this.resize);
    this.lastFrame = performance.now(); this.nextLaunch = this.lastFrame;
    this.frame = timestamp => {
      if (!this.canvas) return;
      const remaining = this.endsAt - this.now();
      if (remaining <= 0) this.finish();
      const dt = Math.min((timestamp - this.lastFrame) / 1000, .04); this.lastFrame = timestamp;
      if (!this.finishing && timestamp >= this.nextLaunch && !document.hidden) {
        const pairs = this.reducedMotion || remaining < 3000 ? 1 : 2;
        for (let i = 0; i < pairs; i++) { this.launch(false); this.launch(true); }
        const slowdown = 1 + Math.max(0, 1 - remaining / 6000) * 2;
        this.nextLaunch = timestamp + (this.reducedMotion ? 1600 : 460 + Math.random() * 200) * slowdown;
      }
      this.canvas.style.opacity = String(1 - Math.min(1, Math.max(0, -remaining / 4000)) ** 2);
      this.draw(dt);
      if (this.finishing && (remaining <= -4000 || (!this.rockets.length && !this.sparks.length))) { this.stop(); return; }
      this.animation = requestAnimationFrame(this.frame);
    };
    this.animation = requestAnimationFrame(this.frame);
    this.timeout = setTimeout(() => this.finish(), Math.max(1, endsAt - this.now()));
  }

  finish() {
    if (!this.canvas || this.finishing) return;
    this.finishing = true;
    this.canvas.dataset.phase = 'finishing';
    clearTimeout(this.timeout);
    // Also clean up when a background tab suspends animation frames.
    this.timeout = setTimeout(() => this.stop(), Math.max(1, this.endsAt + 4000 - this.now()));
  }

  launch(right) {
    const x = this.width * (right ? .97 : .03), y = this.height * (.88 + Math.random() * .12);
    const targetX = this.width * (right ? .42 + Math.random() * .25 : .33 + Math.random() * .25);
    const targetY = this.height * (.16 + Math.random() * .4), flight = .75 + Math.random() * .45;
    this.rockets.push({ x, y, vx: (targetX - x) / flight, vy: (targetY - y - 90 * flight * flight) / flight, age: 0, flight, inward: right ? -1 : 1 });
  }

  burst(rocket) {
    const count = this.reducedMotion ? 28 : this.width < 700 ? 80 : 135;
    for (let i = 0; i < count; i++) {
      const angle = Math.PI * 2 * i / count + Math.random() * .12;
      const speed = Math.min(this.width * .3, 240) * (.35 + Math.random() * .75);
      this.sparks.push({ x: rocket.x, y: rocket.y, vx: Math.cos(angle) * speed + rocket.inward * 28, vy: Math.sin(angle) * speed, life: 1.3 + Math.random() * .9, age: 0, size: 1.6 + Math.random() * 1.8 });
    }
    const limit = this.width < 700 ? 1100 : 1900;
    if (this.sparks.length > limit) this.sparks.splice(0, this.sparks.length - limit);
  }

  draw(dt) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.save(); ctx.strokeStyle = this.color; ctx.fillStyle = this.color; ctx.shadowColor = this.color; ctx.shadowBlur = 6;
    for (const rocket of this.rockets) {
      rocket.age += dt; rocket.vy += 180 * dt; rocket.x += rocket.vx * dt; rocket.y += rocket.vy * dt;
      ctx.globalAlpha = .95; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.moveTo(rocket.x, rocket.y); ctx.lineTo(rocket.x - rocket.vx * .06, rocket.y - rocket.vy * .06); ctx.stroke();
      if (rocket.age >= rocket.flight) this.burst(rocket);
    }
    this.rockets = this.rockets.filter(r => r.age < r.flight);
    ctx.shadowBlur = 0;
    for (const spark of this.sparks) {
      spark.age += dt; spark.vx *= Math.exp(-dt * .6); spark.vy += 42 * dt;
      spark.x += spark.vx * dt; spark.y += spark.vy * dt;
      ctx.globalAlpha = Math.max(0, 1 - spark.age / spark.life) * (this.reducedMotion ? .5 : 1);
      ctx.lineWidth = spark.size * .6;
      ctx.beginPath(); ctx.moveTo(spark.x, spark.y); ctx.lineTo(spark.x - spark.vx * .035, spark.y - spark.vy * .035); ctx.stroke();
      ctx.fillRect(spark.x, spark.y, spark.size, spark.size);
    }
    this.sparks = this.sparks.filter(s => s.age < s.life); ctx.restore();
  }

  stop() {
    cancelAnimationFrame(this.animation); clearTimeout(this.timeout);
    if (this.resize) window.removeEventListener('resize', this.resize);
    this.canvas?.remove(); this.canvas = null; this.rockets = []; this.sparks = [];
  }
}
