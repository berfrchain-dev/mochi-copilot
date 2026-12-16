// A GitHub link behind a token: real work or a fork with a README. Public REST API, no key
// needed (60 requests an hour; GITHUB_TOKEN raises it).
import { CONFIG } from "../../config.js";

async function get(url, timeout = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  const headers = { accept: "application/vnd.github+json", "user-agent": "jimo-copilot/0.1" };
  if (CONFIG.githubToken) headers.authorization = `Bearer ${CONFIG.githubToken}`;
  try { const r = await fetch(url, { signal: ctrl.signal, headers }); return r.ok ? { json: await r.json(), link: r.headers.get("link") } : null; }
  catch { return null; } finally { clearTimeout(timer); }
}

export function parseGithub(url) {
  const m = String(url || "").match(/github\.com\/([A-Za-z0-9_.-]+)(?:\/([A-Za-z0-9_.-]+))?/i);
  return m ? { owner: m[1], repo: m[2] && !/^(orgs|sponsors|topics)$/i.test(m[2]) ? m[2].replace(/\.git$/, "") : null } : null;
}

export async function scanGithub(url, { budget = 4000 } = {}) {
  const started = Date.now();
  const p = parseGithub(url);
  if (!p) return { ok: false, has: !!url, ms: 0 };
  if (!p.repo) {
    const user = await get(`https://api.github.com/users/${p.owner}`, budget);
    const u = user?.json;
    if (!u) return { ok: false, has: true, owner: p.owner, ms: Date.now() - started };
    const ageDays = Math.floor((Date.now() - Date.parse(u.created_at)) / 86400000);
    return { ok: true, has: true, ms: Date.now() - started, owner: p.owner, repo: null, repos: u.public_repos, followers: u.followers, ageDays, active: u.public_repos > 0, starred: u.followers >= 50, notes: [`${u.public_repos} public repos`] };
  }
  const [repo, commits] = await Promise.all([
    get(`https://api.github.com/repos/${p.owner}/${p.repo}`, budget),
    get(`https://api.github.com/repos/${p.owner}/${p.repo}/commits?per_page=1`, budget),
  ]);
  const r = repo?.json;
  if (!r || r.message) return { ok: false, has: true, owner: p.owner, repo: p.repo, ms: Date.now() - started, notes: ["repo not found"] };
  let commitCount = null;
  const link = commits?.link;
  if (link) { const m = link.match(/page=(\d+)>; rel="last"/); if (m) commitCount = Number(m[1]); }
  else if (Array.isArray(commits?.json)) commitCount = commits.json.length;
  const pushedDays = r.pushed_at ? (Date.now() - Date.parse(r.pushed_at)) / 86400000 : null;
  const ageDays = r.created_at ? Math.floor((Date.now() - Date.parse(r.created_at)) / 86400000) : null;
  return {
    ok: true, has: true, ms: Date.now() - started, owner: p.owner, repo: p.repo,
    stars: r.stargazers_count, forks: r.forks_count, isFork: !!r.fork, language: r.language, ageDays, commitCount, pushedDays: pushedDays == null ? null : Math.floor(pushedDays),
    active: pushedDays != null && pushedDays <= 30 && (commitCount == null || commitCount >= 5),
    starred: (r.stargazers_count || 0) >= 10,
    notes: [r.fork ? "a fork" : null, commitCount != null && commitCount < 5 ? `${commitCount} commits` : null, (r.stargazers_count || 0) >= 100 ? `${r.stargazers_count} stars` : null].filter(Boolean),
  };
}
