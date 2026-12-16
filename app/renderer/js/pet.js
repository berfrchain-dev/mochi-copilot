// Jimo's body on a small canvas: the coat and the drawing come from the original
// `web/js/render.js` (MIT), with poses chosen by mood instead of by a room.
const TAU = Math.PI * 2;
export const COAT = {
  stops: [[0, "#9945FF"], [0.5, "#5A8FE0"], [1, "#14F195"]],
  line: "#0d0a1a", ear: "#c9ffe9", earBack: "#4f9fd6", earFront: "#22e0a0", eye: "#0b0714",
  blush: "220,31,255", mouth: "#2a0f4a",
};
function ellipse(ctx, x, y, rx, ry, fill, stroke, width = 2) {
  ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, TAU);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
}
function shadeOf(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => Math.round(v * (1 - amount)));
  return `rgb(${c.join(",")})`;
}

// mood -> pose and face
const POSES = {
  calm: { pose: "sit" }, happy: { pose: "stand", wag: 9 }, excited: { pose: "jump" },
  hungry: { pose: "call" }, thirsty: { pose: "sniff" }, sleepy: { pose: "lie" }, bored: { pose: "paw" },
  hurt: { pose: "sit", bad: 1 }, asleep: { pose: "lie", asleep: true }, call: { pose: "jump", alert: 1 },
};
// A mood's gesture (pawing when bored, sniffing when thirsty, calling when hungry, jumping when
// excited) is done in short bouts, never in a loop: 2 to 4 s of it, then a rest of 25 to 70 s in
// the mood's quiet pose. A living thing fidgets now and then; it does not repeat itself.
const GESTURES = new Set(["paw", "sniff", "call", "jump"]);
const REST = { excited: POSES.happy, hungry: { pose: "sit" }, thirsty: { pose: "sit" }, bored: { pose: "sit" } };

export class Pet {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext("2d");
    this.mood = "calm"; this.needs = { hunger: 0, thirst: 0, fatigue: 0, boredom: 0 };
    this.stroke = 0; this.taste = { good: 0, bad: 0 }; this.alert = 0; this.blink = false; this.look = [0, 0];
    this.actionT = 0; this.heading = 0; this.callUntil = 0; this.powered = true; this.stage = "egg";
    this.t0 = performance.now();
    canvas.addEventListener("pointermove", e => { const r = canvas.getBoundingClientRect(); this.look = [((e.clientX - r.left) / r.width - 0.5) * 2, ((e.clientY - r.top) / r.height - 0.5) * 2]; });
    canvas.addEventListener("pointerleave", () => { this.look = [0, 0]; });
    setInterval(() => { this.blink = true; setTimeout(() => { this.blink = false; }, 120); }, 3200 + Math.random() * 2000);
    requestAnimationFrame(() => this.frame());
  }
  set(state) {
    if (!state) return;
    this.needs = state.needs || this.needs; this.powered = state.powered ?? this.powered;
    const mood = state.needs?.asleep ? "asleep" : (state.mood || "calm");
    if (mood !== this.mood) { this.mood = mood; this.actionT = 0; }
  }
  petted() { this.stroke = 1; this.taste.good = 1; }
  joy() { this.taste.good = 1; this.alert = 1; }
  // a backflip: one full turn backwards in the air, with sparks; the joy stays after
  // the panic: shaking, sweat flying, the face in pain; level 3 shakes harder and longer
  panic(level = 2) { this.panicUntil = performance.now() + (level >= 3 ? 12000 : 8000); this.panicLevel = level; this.taste.bad = 1; this.alert = 1; }
  backflip() { this.flipAt = performance.now(); this.taste.good = 1; this.alert = 1; this.sparks = Array.from({ length: 14 }, () => ({ a: Math.random() * Math.PI * 2, v: 40 + Math.random() * 60, s: 2 + Math.random() * 3, c: ["#14F195", "#ffd84a", "#c69bff", "#fff"][Math.floor(Math.random() * 4)] })); }
  pain() { this.taste.bad = 1; }
  // the mood's pose, its gesture played in bouts with long rests between them
  idleSpec() {
    const base = POSES[this.mood] || POSES.calm;
    if (!GESTURES.has(base.pose)) return base;
    const now = performance.now();
    if (!this.bout || this.bout.mood !== this.mood) this.bout = { mood: this.mood, until: 0, next: now + 4000 + Math.random() * 10000 };
    if (now >= this.bout.next) { this.bout.until = now + 2200 + Math.random() * 1800; this.bout.next = this.bout.until + 25000 + Math.random() * 45000; }
    return now < this.bout.until ? base : (REST[this.mood] || POSES.calm);
  }
  // a friend bought: Jimo grabs a microphone and shouts it (the words are drawn by the page, above him)
  shout(ms = 4000) { this.shoutAt = performance.now(); this.shoutUntil = this.shoutAt + ms; this.alert = 1; this.taste.good = 1; }
  call() { this.callUntil = performance.now() + 4000; this.alert = 1; }

  // 24 frames a second is plenty for a sprite; the display's 60-144 Hz was costing a quarter of
  // a CPU core in the GPU process all day. Hidden (window off screen): nothing is drawn at all.
  frame() {
    requestAnimationFrame(() => this.frame());
    const now = performance.now();
    if (document.hidden) { this.lastFrame = now; return; }
    // 24 fps while something happens (a call, a flip, a panic, a stroke, a walk), 12 when the
    // pet only breathes, 6 asleep: every frame is a full composite of a transparent window
    const lively = this.alert > 0.02 || this.stroke > 0.02 || this.taste.good > 0.02 || this.taste.bad > 0.02 || now < this.callUntil || (this.shoutUntil && now < this.shoutUntil) || (this.panicUntil && now < this.panicUntil) || (this.flipAt && now - this.flipAt < 1500) || !!this.sparks || !["calm", "asleep"].includes(this.mood);
    const fps = lively ? 24 : this.mood === "asleep" ? 3 : 12;
    if (now - (this.lastFrame || 0) < 1000 / fps) return;
    const dt = Math.min(0.1, (now - (this.lastFrame || now)) / 1000); this.lastFrame = now;
    const t = (now - this.t0) / 1000, k = dt * 60;   // the decays were tuned per 60 Hz frame
    this.actionT += dt;
    this.stroke *= 0.985 ** k; this.taste.good *= 0.985 ** k; this.taste.bad *= 0.985 ** k; this.alert *= 0.99 ** k;
    this.draw(t);
  }

  // what each stage wears: the egg's shell, a bandana, shades, a scope band, a crown, an aura
  drawStage(ctx, r, line) {
    const s = this.stage;
    if (s === "egg") {
      ctx.save(); ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 2.2;
      ctx.beginPath(); for (let i = 0; i <= 6; i++) { const x = -r * 0.9 + (i / 6) * r * 1.8, y = r * 0.35 + (i % 2 ? -7 : 7); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); } ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,0.55)"; ctx.beginPath(); ctx.moveTo(-r * 0.95, r * 0.4); for (let i = 0; i <= 6; i++) { const x = -r * 0.9 + (i / 6) * r * 1.8, y = r * 0.35 + (i % 2 ? -7 : 7); ctx.lineTo(x, y); } ctx.lineTo(r * 0.95, r * 0.4); ctx.quadraticCurveTo(0, r * 1.3, -r * 0.95, r * 0.4); ctx.fill();
      ctx.restore();
    } else if (s === "trencher") {
      ctx.fillStyle = "#e03a3a"; ctx.strokeStyle = line; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(-r * 0.95, -r * 0.55); ctx.quadraticCurveTo(0, -r * 0.85, r * 0.95, -r * 0.55); ctx.lineTo(r * 0.9, -r * 0.42); ctx.quadraticCurveTo(0, -r * 0.7, -r * 0.9, -r * 0.42); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-r * 0.92, -r * 0.5); ctx.lineTo(-r * 1.25, -r * 0.3); ctx.lineTo(-r * 1.05, -r * 0.6); ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (s === "degen") {
      ctx.fillStyle = "#0b0714"; ctx.strokeStyle = "#555"; ctx.lineWidth = 1.2;
      for (const cx of [-6, 12]) { ctx.beginPath(); ctx.roundRect(cx - 7, -9, 14, 9, 3); ctx.fill(); ctx.stroke(); }
      ctx.beginPath(); ctx.moveTo(1, -5); ctx.lineTo(5, -5); ctx.stroke();
    } else if (s === "sniper") {
      ctx.fillStyle = "#1f8f5f"; ctx.strokeStyle = line; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.roundRect(-r * 0.95, -r * 0.72, r * 1.9, 8, 3); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = "#ff5c7a"; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(12, -3, 6.5, 0, TAU); ctx.moveTo(4, -3); ctx.lineTo(20, -3); ctx.moveTo(12, -11); ctx.lineTo(12, 5); ctx.stroke();
    } else if (s === "whale" || s === "super") {
      ctx.fillStyle = s === "super" ? "#ffd84a" : "#c9d6ff"; ctx.strokeStyle = line; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(-14, -r * 0.62); ctx.lineTo(-14, -r * 0.98); ctx.lineTo(-7, -r * 0.8); ctx.lineTo(0, -r * 1.08); ctx.lineTo(7, -r * 0.8); ctx.lineTo(14, -r * 0.98); ctx.lineTo(14, -r * 0.62); ctx.closePath(); ctx.fill(); ctx.stroke();
      if (s === "super") { ctx.save(); ctx.globalAlpha = 0.35 + 0.15 * Math.sin(performance.now() / 300); ctx.strokeStyle = "#14F195"; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(0, 0, r * 1.25, r * 1.15, 0, 0, TAU); ctx.stroke(); ctx.restore(); }
    }
  }

  draw(t) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.clearRect(0, 0, W, H);
    const calling = performance.now() < this.callUntil;
    const shouting = this.shoutUntil && performance.now() < this.shoutUntil;
    const spec = shouting ? { pose: "stand", wag: 12, alert: 1 } : calling ? POSES.call : this.idleSpec();
    const pose = spec.pose, asleep = !!spec.asleep || !this.powered;
    const n = this.needs, r = 34, LOOK = 1;
    let lift = 0, squashX = 1, squashY = 1, rotation = 0, bob = 0, dip = 0;
    const breath = Math.sin(t * (asleep ? 1.4 : 2.6)) * 0.02;
    if (pose === "walk") bob = Math.sin(t * 13) * 2.2;
    if (pose === "sit") { squashY = 0.9; squashX = 1.04; }
    if (pose === "lie") { squashY = 0.62; squashX = 1.2; }
    if (pose === "sniff") dip = Math.abs(Math.sin(t * 9)) * 4;
    if (pose === "jump") { lift = 22 * Math.abs(Math.sin(t * 4)); squashY = 1.06; }
    if (pose === "pounce") { squashX = 1.12; squashY = 0.9; }
    if (shouting) { lift = 7 * Math.abs(Math.sin(t * 11)); squashY = 1.04 + Math.sin(t * 22) * 0.03; }
    // the flip: 0.9 s, a parabola up and one backwards turn; sparks fly out of the top of the arc
    const flipP = this.flipAt ? (performance.now() - this.flipAt) / 900 : 2;
    if (flipP <= 1) { lift = 46 * Math.sin(Math.PI * flipP); rotation = -2 * Math.PI * flipP; squashX = 1; squashY = 1; }
    else if (this.flipAt && flipP <= 1.25) { squashY = 0.86 + (flipP - 1) * 0.56; squashX = 1.1 - (flipP - 1) * 0.4; }
    squashY += breath; squashX -= breath * 0.6;
    const facing = 1;
    const x = W / 2, y = H * 0.62 - lift + bob;
    const line = COAT.line, ear = COAT.ear;
    const alert = Math.max(this.alert, spec.alert || 0);

    // a sun patch when powered, the dark when off
    if (!this.powered) { ctx.fillStyle = "rgba(0,0,0,0.25)"; ctx.fillRect(0, 0, W, H); }
    ellipse(ctx, x, H * 0.62 + r * 0.72, r * (0.95 - lift / 120), r * 0.3 * (1 - lift / 90), "rgba(0,0,0,0.25)");

    if (this.sparks && flipP <= 1.6) {
      const k = Math.min(1, flipP / 1.6);
      for (const sp of this.sparks) { ctx.save(); ctx.globalAlpha = 1 - k; ctx.fillStyle = sp.c; ctx.beginPath(); ctx.arc(x + Math.cos(sp.a) * sp.v * k, H * 0.62 - 46 + Math.sin(sp.a) * sp.v * k + 40 * k * k, sp.s, 0, TAU); ctx.fill(); ctx.restore(); }
    } else if (this.sparks && flipP > 1.6) this.sparks = null;
    ctx.save();
    const panicking = this.panicUntil && performance.now() < this.panicUntil;
    if (panicking) {
      const amp = this.panicLevel >= 3 ? 5 : 3;
      ctx.translate((Math.random() - 0.5) * amp * 2, (Math.random() - 0.5) * amp);
      // sweat drops flying off the head
      ctx.save(); ctx.fillStyle = "#8fd3ff"; for (let i = 0; i < 4; i++) { const ph = (t * 3 + i * 1.7) % 1; ctx.globalAlpha = 1 - ph; ctx.beginPath(); ctx.ellipse(x + (i % 2 ? 1 : -1) * (r * 0.9 + ph * 18), y - r * 0.6 - ph * 10 + ph * ph * 30, 3, 5, 0, 0, TAU); ctx.fill(); } ctx.restore();
    }
    ctx.translate(x, y);
    if (rotation) ctx.rotate(rotation * facing);
    ctx.scale(facing * squashX * LOOK, squashY * LOOK);
    const coat = (dark = 0) => {
      const g = ctx.createLinearGradient(-r * 1.2, r, r * 1.1, -r * 1.1);
      COAT.stops.forEach(([at, c]) => g.addColorStop(at, dark ? shadeOf(c, dark) : c));
      return g;
    };
    const fur = coat(), shade = coat(0.22);
    // tail
    const wag = Math.sin(t * (spec.wag || (n.boredom > 0.6 ? 9 : 3.2))) * (pose === "lie" ? 2 : 6);
    ctx.strokeStyle = line; ctx.lineWidth = 9; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(-r * 0.78, 6); ctx.quadraticCurveTo(-r * 1.25, 4 + wag, -r * 1.28, -10 + wag); ctx.stroke();
    ctx.strokeStyle = COAT.stops[0][1]; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(-r * 0.78, 6); ctx.quadraticCurveTo(-r * 1.25, 4 + wag, -r * 1.28, -10 + wag); ctx.stroke();
    // feet
    if (pose === "walk" || pose === "stand" || pose === "jump" || pose === "call") {
      const stride = pose === "walk" ? Math.sin(t * 13) * 5 : 0;
      for (const [fx, phase] of [[-12, 1], [12, -1]]) ellipse(ctx, fx + stride * phase, r * 0.78, 7, 5, shade, line, 1.5);
    }
    // ears
    const perk = pose === "sit" || alert > 0.4 ? -3 : (asleep ? 4 : 0);
    for (const side of [-1, 1]) {
      ctx.save(); ctx.translate(side * r * 0.52, -r * 0.74 + perk); ctx.rotate(side * (0.38 + (asleep ? 0.35 : 0)));
      ellipse(ctx, 0, 0, 8, 13, side < 0 ? COAT.earBack : COAT.earFront, line, 2); ellipse(ctx, 0, 2, 4, 8, ear);
      ctx.restore();
    }
    // body
    ellipse(ctx, 0, dip * 0.5, r, r * 0.92, fur, line, 2.2);
    ellipse(ctx, -4, r * 0.3 + dip * 0.5, r * 0.62, r * 0.42, "rgba(255,255,255,0.2)");
    ellipse(ctx, r * 0.18, -r * 0.42 + dip * 0.5, r * 0.5, r * 0.2, "rgba(255,255,255,0.16)");
    if (pose === "paw") { const wave = Math.sin(t * 16) * 5; ellipse(ctx, r * 0.7, -r * 0.12 + wave, 7, 6, fur, line, 1.8); }
    if (shouting) {
      // the handle from the paw up to the mouth, the grille at the mouth
      ctx.strokeStyle = line; ctx.lineWidth = 7; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(r * 0.78, r * 0.5); ctx.lineTo(r * 0.5, 8); ctx.stroke();
      ctx.strokeStyle = "#3a3550"; ctx.lineWidth = 4.5; ctx.beginPath(); ctx.moveTo(r * 0.78, r * 0.5); ctx.lineTo(r * 0.5, 8); ctx.stroke();
      ellipse(ctx, r * 0.44, 3, 7.5, 7.5, "#2b2840", line, 1.8);
      ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1;
      for (const d of [-3, 0, 3]) { ctx.beginPath(); ctx.moveTo(r * 0.44 - 5, 3 + d); ctx.lineTo(r * 0.44 + 5, 3 + d); ctx.stroke(); }
      ellipse(ctx, r * 0.42, 0, 2, 1.5, "rgba(255,255,255,.55)");
      ellipse(ctx, r * 0.8, r * 0.52, 7, 6, fur, line, 1.8);   // the paw holding it
    }
    this.drawStage(ctx, r, line);
    // face
    const fy = -3 + dip;
    const ex = this.look[0] * 2.4, ey = this.look[1] * 2;
    const closed = asleep || this.blink || (pose === "lie" && Math.sin(t * 0.9) > 0.2);
    ctx.fillStyle = COAT.eye; ctx.strokeStyle = COAT.eye; ctx.lineWidth = 2; ctx.lineCap = "round";
    for (const side of [-1, 1]) {
      const cx = side * 9 + 3;
      if (closed || this.stroke > 0.4) {
        ctx.beginPath(); ctx.arc(cx, fy, 4, 0.15 * Math.PI, 0.85 * Math.PI, this.stroke > 0.4 && !asleep); ctx.stroke();
      } else {
        const wide = 3.4 + alert * 1.6;
        ctx.beginPath(); ctx.ellipse(cx + ex, fy + ey, wide * 0.85, wide, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(cx + ex + 1, fy + ey - 1.2, 1.1, 0, TAU); ctx.fill(); ctx.fillStyle = COAT.eye;
      }
    }
    const blush = 0.3 + 0.5 * Math.min(1, this.stroke + this.taste.good);
    ellipse(ctx, -13, fy + 7, 5, 3.2, `rgba(${COAT.blush},${blush})`); ellipse(ctx, 19, fy + 7, 5, 3.2, `rgba(${COAT.blush},${blush})`);
    ctx.beginPath();
    if (shouting) { ctx.ellipse(3, fy + 10, 5 + Math.abs(Math.sin(t * 14)) * 1.5, 6.5, 0, 0, TAU); ctx.fillStyle = COAT.mouth; ctx.fill(); ctx.fillStyle = "#ff7aa8"; ctx.beginPath(); ctx.ellipse(3, fy + 13, 3, 2, 0, 0, TAU); ctx.fill(); }
    else if (pose === "call") { ctx.ellipse(3, fy + 9, 3.2, 4.2, 0, 0, TAU); ctx.fillStyle = COAT.mouth; ctx.fill(); }
    else if (this.taste.bad > 0.3 || spec.bad) { ctx.moveTo(-1, fy + 11); ctx.quadraticCurveTo(3, fy + 7, 7, fy + 11); ctx.stroke(); }
    else { ctx.moveTo(-1, fy + 8); ctx.quadraticCurveTo(1, fy + 11, 3, fy + 8); ctx.quadraticCurveTo(5, fy + 11, 7, fy + 8); ctx.stroke(); }
    ctx.restore();

    if (asleep) {
      ctx.fillStyle = "rgba(255,255,255,0.9)"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      for (let i = 0; i < 3; i++) {
        const phase = (t * 0.5 + i * 0.33) % 1;
        ctx.font = `${10 + phase * 9}px system-ui`; ctx.globalAlpha = 1 - phase;
        ctx.fillText("z", x + 30 + phase * 16, y - 30 - phase * 30);
      }
      ctx.globalAlpha = 1;
    }
    if (shouting) {
      const mx = x + r * 0.44 * squashX, my = y + 3 * squashY;
      for (let i = 0; i < 3; i++) {
        const ph = ((performance.now() - this.shoutAt) / 600 + i / 3) % 1;
        ctx.save(); ctx.globalAlpha = (1 - ph) * 0.9; ctx.strokeStyle = i % 2 ? "#14F195" : "#c69bff"; ctx.lineWidth = 3 - ph * 1.5; ctx.lineCap = "round";
        ctx.beginPath(); ctx.arc(mx, my, 10 + ph * 34, -0.9, 0.6); ctx.stroke(); ctx.restore();
      }
    }
    if (calling) {
      ctx.font = "bold 16px system-ui"; ctx.textAlign = "center"; ctx.fillStyle = "#14F195";
      ctx.fillText("!", x + 36 + Math.sin(t * 20) * 2, y - 40);
    }
    if (!this.powered) { ctx.font = "11px system-ui"; ctx.textAlign = "center"; ctx.fillStyle = "rgba(255,255,255,.6)"; ctx.fillText("off", x, H - 10); }
  }
}
