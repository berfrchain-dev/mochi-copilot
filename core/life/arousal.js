// Arousal, ported from Jimo: when the calm routine gives way to exploring and learning.
// Calm: the brain answers from routine and learns nothing. Aroused: it samples, learns from
// outcomes and writes memory. What arouses a trading Jimo: an outcome that stands out (a big
// win or a rug), pain, your company, something new (a meta it has not seen) or a need left unmet.
export const AROUSAL = { decay: 0.9, threshold: 0.2, floor: 0.15, gain: 1.0, social: 0.5, novelty: 0.15, need: 0.95 };

export class Arousal {
  constructor(saved) { this.level = 0; this.surprise = 0; if (saved) this.level = saved.level ?? 0; }
  update(outcome, novelty, needs) {
    const g = AROUSAL;
    this.surprise = Math.max(0, Math.abs(outcome.reward || 0) - g.floor);
    this.level = g.decay * this.level + g.gain * this.surprise + (outcome.pain || 0) + g.social * (outcome.social || 0) + g.novelty * (novelty || 0);
    if (Object.values(needs).some(v => v > g.need)) this.level = Math.max(this.level, 1);
    this.level = Math.min(this.level, 3);
    return this.level >= g.threshold;
  }
  snapshot() { return { level: this.level }; }
}
