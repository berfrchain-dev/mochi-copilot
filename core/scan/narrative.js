// A very fast read of the narrative: name, ticker and description, in well under a millisecond.
// No model, no network. Lexicons for the metas that move Solana memecoins, red flags for the
// launch factories, and a memory of recent names to catch the copycat wave.

const META_LEXICON = {
  ai: ["ai", "agent", "gpt", "llm", "neural", "bot", "claude", "grok", "openai", "deepseek", "singularity", "agi", "robot"],
  animal: ["dog", "doge", "shiba", "inu", "cat", "kitty", "frog", "pepe", "pepo", "monkey", "ape", "bear", "bull", "duck", "penguin", "pengu", "hippo", "capybara", "goat", "owl", "fox", "wolf", "rat", "hamster", "moo", "cow", "pig", "bird", "squirrel", "raccoon", "seal", "otter", "pup", "puppy", "kitten", "bunny", "rabbit"],
  political: ["trump", "maga", "biden", "kamala", "elon", "musk", "doge", "vance", "milei", "putin", "xi", "bolsonaro", "lula", "president", "election", "white house", "america", "usa", "tariff", "fed", "powell", "rfk", "obama", "bernie"],
  celeb: ["kanye", "ye", "drake", "taylor", "swift", "kardashian", "mrbeast", "logan", "paul", "andrew tate", "tate", "ronaldo", "messi", "neymar", "rihanna", "snoop", "jake", "khaby", "kim", "cardi", "lebron", "tyson", "mcgregor", "conor", "speed", "ishowspeed", "kai cenat"],
  culture: ["meme", "wojak", "chad", "gigachad", "sigma", "rizz", "skibidi", "ohio", "gyatt", "brainrot", "npc", "based", "wagmi", "gm", "vibe", "chill guy", "tralalero", "tung tung", "ballerina", "italian", "labubu", "clanker", "67", "six seven", "aura", "goon", "cooked", "lock in", "mewing", "looksmax", "slop", "brat", "dubai chocolate"],
  fintech: ["bitcoin", "btc", "eth", "sol", "solana", "pump", "moon", "rocket", "100x", "1000x", "gem", "alpha", "degen", "chain", "swap", "dex", "defi", "yield", "stake", "bank", "stock", "etf", "nasdaq", "tesla", "nvidia", "apple", "microstrategy", "saylor", "strategy", "treasury", "stablecoin", "rwa", "tokenized"],
  food: ["coffee", "pizza", "burger", "taco", "sushi", "cheese", "banana", "potato", "apple", "cake", "chocolate", "matcha", "tea", "beer", "wine", "cookie"],
};

const RED_FLAGS = [
  /\b(2\.0|3\.0|v2|v3|2024|2025|2026)\b/i,
  /\b(baby|mini|wrapped|real|official|og|classic|original|inu)\b/i,
  /\b(elon|musk)\b.*\b(dog|cat|pet)\b/i,
  /\b(cto|ctofy|takeover)\b/i,
  /\b(presale|airdrop|giveaway|free)\b/i,
];
const SPAM = /(.)\1{3,}|[\u{1F300}-\u{1FAFF}]{3,}|\d{4,}|[!$]{2,}|\bpump\b/iu;
const THESIS_WORDS = /\b(because|why|first|only|built|community|mission|utility|roadmap|launch|team|dev|burn|lock|fair|based on|inspired|story|tribute|lore|movement)\b/i;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const TOP_NAMES = ["bonk", "wif", "dogwifhat", "popcat", "pnut", "goat", "fartcoin", "pengu", "moodeng", "trump", "melania", "ai16z", "griffain", "zerebro", "act", "chillguy", "pepe", "doge", "shib", "floki", "brett", "mog", "spx", "giga", "michi", "retardio", "ponke", "myro", "slerf", "bome", "mew", "wen", "jup", "pyth", "ray", "jto", "w", "tnsr", "cloud", "io", "moo", "sigma", "gme", "roaring", "kitty", "ansem", "pump", "useless", "house", "titcoin", "aura", "labubu", "tralalero", "ballerina", "cappuccina", "lion", "troll", "mask", "alchemist", "hosico", "bagwork", "snai", "kled", "alon", "gork", "dark", "mother", "valentine", "pwease", "ikun", "lauch"];

const recent = []; // [{name, symbol, at}] of launches seen in the last hour: the copycat radar
const RECENT_WINDOW = 60 * 60 * 1000;

export function rememberLaunch(token) {
  const now = Date.now();
  if (recent.some(r => r.mint === token.mint)) return;
  recent.push({ mint: token.mint, name: norm(token.name), symbol: norm(token.symbol), at: now });
  while (recent.length && recent[0].at < now - RECENT_WINDOW) recent.shift();
}

function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim(); }
function tokens(s) { return norm(s).split(" ").filter(Boolean); }

export function scoreNarrative(token) {
  const name = String(token.name || ""), symbol = String(token.symbol || ""), desc = String(token.description || "");
  const text = `${name} ${symbol} ${desc}`.toLowerCase();
  const words = new Set(tokens(text));
  const n = norm(name), s = norm(symbol);

  // meta: the lexicon with the most hits
  let meta = "none", best = 0;
  for (const [kind, lex] of Object.entries(META_LEXICON)) {
    let hits = 0;
    for (const w of lex) { if (w.includes(" ") ? text.includes(w) : words.has(w)) hits++; }
    if (hits > best) { best = hits; meta = kind; }
  }

  const flags = {
    // the same name or ticker launched by another mint in the last hour: a launch farm, or a wave
    copycat: recent.some(r => r.mint !== token.mint && ((r.name && n.length > 2 && r.name === n) || (r.symbol && s.length > 2 && r.symbol === s)))
      || TOP_NAMES.some(t => n === t || s === t || (t.length >= 4 && n.includes(t) && n.length <= t.length + 4 && n !== t)),
    derivative: RED_FLAGS.some(re => re.test(name) || re.test(symbol)),
    spammy: SPAM.test(name) || SPAM.test(symbol) || name.length > 28 || symbol.length > 10 || BASE58.test(name),
    lowEffort: desc.trim().length < 20 || /^(.)\1*$/.test(desc.trim()) || desc.trim() === name.trim(),
    thesis: desc.length >= 60 && THESIS_WORDS.test(desc),
    mismatch: s.length > 1 && n.length > 1 && !n.replace(/ /g, "").includes(s.replace(/ /g, "")) && !s.split("").every(ch => n.includes(ch)),
  };

  // one number between 0 and 1: what a fast human eye would say before any chain data
  let score = 0.45;
  if (meta !== "none") score += 0.12;
  if (meta === "culture" || meta === "animal") score += 0.05;
  if (flags.thesis) score += 0.15;
  if (name.length >= 3 && name.length <= 14 && /^[a-z0-9 ]+$/i.test(name)) score += 0.05;
  if (flags.copycat) score -= 0.25;
  if (flags.derivative) score -= 0.18;
  if (flags.spammy) score -= 0.2;
  if (flags.lowEffort) score -= 0.08;
  if (flags.mismatch) score -= 0.05;
  if (token.socials?.twitter) score += 0.06;
  if (token.socials?.website) score += 0.04;
  if (token.socials?.github) score += 0.05;
  score = Math.min(1, Math.max(0, score));

  const reasons = [];
  if (meta !== "none") reasons.push(`meta: ${meta}`);
  if (flags.thesis) reasons.push("has a thesis");
  if (flags.copycat) reasons.push("copycat of a known name");
  if (flags.derivative) reasons.push("derivative name (2.0/baby/inu...)");
  if (flags.spammy) reasons.push("spammy name/ticker");
  if (flags.lowEffort) reasons.push("no description");
  if (flags.mismatch) reasons.push("ticker does not match name");
  return { score, meta, flags, reasons };
}
