// The owner. Every Jimo is bound to one profile: an ed25519 key pair born with it. The public
// key, in base58, is the Jimo ID (it reads like a Solana address). An export is the whole life
// (profile, evolution, stats, the brain's own file) signed by that key, so another trader can
// verify it came from this Jimo before a battle. A backup export carries the secret too.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeText } from "../util/store.js";
import { CONFIG } from "../config.js";
// a profile born before the rename (Jimo was called Mochi) is the same profile
const OWNER_FORMATS = new Set(["jimo-owner/1", "mochi-owner/1"]);
import { b58encode } from "../scan/chain.js";

const FILE = path.join(CONFIG.dataDir, "owner.json");

function rawPublic(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return der.subarray(der.length - 32); // ed25519 SPKI: the key is the last 32 bytes
}

export class Owner {
  constructor() {
    Owner.guard();
    this.profile = this.load() || this.create();
  }
  // A profile file that exists but cannot be read is never replaced: a new keypair would change
  // the Jimo ID and break every export and duel. The owner restores it or moves it away.
  static guard() {
    if (!fs.existsSync(FILE)) return;
    try { const p = JSON.parse(fs.readFileSync(FILE, "utf8")); if (OWNER_FORMATS.has(p.format) && p.privateKey) return; } catch { /* unreadable */ }
    throw new Error(`owner.json exists but is unreadable (${FILE}): restore it from a backup, or move it away to start a new Jimo ID`);
  }
  load() {
    try { const p = JSON.parse(fs.readFileSync(FILE, "utf8")); if (OWNER_FORMATS.has(p.format) && p.privateKey) return p; } catch { /* none yet */ }
    return null;
  }
  create(name = "trencher") {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const publicPem = publicKey.export({ type: "spki", format: "pem" });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
    const profile = { format: "jimo-owner/1", id: b58encode(rawPublic(publicPem)), name, createdAt: Date.now(), publicKey: publicPem, privateKey: privatePem, wallets: [], imported: null };
    this.profile = profile; this.save();
    return profile;
  }
  // Your wallets: public addresses, watched read-only, bound to this Jimo until you remove them.
  get wallets() {
    if (!Array.isArray(this.profile.wallets)) this.profile.wallets = [];
    // a wallet from .env joins the list once
    if (CONFIG.wallet && !this.profile.wallets.some(w => w.address === CONFIG.wallet)) { this.profile.wallets.push({ address: CONFIG.wallet, label: ".env", addedAt: Date.now() }); this.save(); }
    return this.profile.wallets;
  }
  addWallet(address, label = "") {
    address = String(address || "").trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return { ok: false, error: "that does not look like a Solana address" };
    if (this.wallets.some(w => w.address === address)) return { ok: false, error: "already added" };
    this.profile.wallets.push({ address, label: String(label || "").slice(0, 24), addedAt: Date.now() });
    this.save();
    return { ok: true, wallets: this.profile.wallets };
  }
  removeWallet(address) {
    const before = this.wallets.length;
    this.profile.wallets = this.profile.wallets.filter(w => w.address !== address);
    this.save();
    return { ok: this.profile.wallets.length < before, wallets: this.profile.wallets };
  }
  save() { writeText(FILE, JSON.stringify(this.profile, null, 1)); }
  get id() { return this.profile.id; }
  get name() { return this.profile.name; }
  setName(name) { this.profile.name = String(name || "").slice(0, 24) || this.profile.name; this.save(); return this.profile.name; }
  // what others may see: no secret, and no wallets (they are yours to disclose)
  public() { const { privateKey, wallets, ...rest } = this.profile; return rest; }

  sign(payload) {
    const digest = crypto.createHash("sha256").update(JSON.stringify(payload)).digest();
    return crypto.sign(null, digest, crypto.createPrivateKey(this.profile.privateKey)).toString("base64");
  }
  static verify(data) {
    try {
      const { signature, ...payload } = data;
      if (!signature || !payload.owner?.publicKey) return false;
      const digest = crypto.createHash("sha256").update(JSON.stringify(payload)).digest();
      const ok = crypto.verify(null, digest, crypto.createPublicKey(payload.owner.publicKey), Buffer.from(signature, "base64"));
      const idMatches = b58encode(rawPublic(payload.owner.publicKey)) === payload.owner.id;
      return ok && idMatches;
    } catch { return false; }
  }

  // The whole Jimo as one signed document. `secret` adds the private key (a backup, not to share).
  async export({ brain, world, evolution, advisor, secret = false }) {
    const files = {};
    if (brain.kind === "engine" || brain.kind === "trader") { await brain.save(); files.brain = fs.readFileSync(brain.file).toString("base64"); }
    else { brain.save(); files.nativeBrain = fs.readFileSync(brain.file, "utf8"); }
    const payload = {
      format: "jimo-export/1", exportedAt: Date.now(), secret,
      owner: secret ? this.profile : this.public(),
      brain: { kind: brain.kind, report: brain.report() },
      evolution: evolution.snapshot(), stats: evolution.stats(), counters: world.counters, needs: world.needs.snapshot(),
      insights: advisor.insights(5).map(i => i.text),
      files,
    };
    return { ...payload, signature: this.sign(payload) };
  }
}
