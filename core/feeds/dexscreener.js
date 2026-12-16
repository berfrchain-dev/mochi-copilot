// DexScreener's latest token profiles and boosts: launches whose team paid for a profile
// (description, links). Slower than the chain but it carries the socials ready-made.
import { dexscreener } from "../scan/market.js";

export class DexScreenerFeed {
  constructor({ onToken, log = console.log, every = 12000 }) {
    this.onToken = onToken; this.log = log; this.every = every;
    this.timer = null; this.seen = new Set(); this.count = 0;
  }
  start() { this.stop(); this.tick(); this.timer = setInterval(() => this.tick(), this.every); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async tick() {
    for (const path of ["/token-profiles/latest/v1", "/token-boosts/latest/v1"]) {
      const list = await dexscreener.getJson(dexscreener.DEX + path, 4000);
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        if (p.chainId !== "solana" || !p.tokenAddress || this.seen.has(p.tokenAddress)) continue;
        this.seen.add(p.tokenAddress);
        if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-2500));
        this.count++;
        const socials = {};
        for (const l of p.links || []) {
          if (l.type === "twitter" || /(x|twitter)\.com/.test(l.url || "")) socials.twitter = l.url;
          else if (l.type === "telegram" || /t\.me/.test(l.url || "")) socials.telegram = l.url;
          else if (/github\.com/.test(l.url || "")) socials.github = l.url;
          else if (l.label === "Website" || l.type === "website" || !socials.website) socials.website = l.url;
        }
        this.onToken({ mint: p.tokenAddress, description: p.description || "", image: p.icon || null, socials, feed: "direct", source: "dexscreener" });
      }
    }
  }
}
