// Admin CLI, run inside the container: docker compose exec server node src/admin.js <command>
//
//   users                                   every user, plan, status and use this month
//   add <label> [--plan beta] [--wallet X]  a user and their first key (printed once)
//   key <userId>                            a new key for a user (printed once)
//   revoke <keyPrefix>                      revoke a key (takes effect within 60 s)
//   plan <userId> <plan>                    change the plan
//   suspend <userId> | activate <userId>    stop or restore every key of the user
import { PLANS } from "./config.js";
import { newKey } from "./auth.js";
import { createPool, migrate } from "./db.js";

const [cmd, ...rest] = process.argv.slice(2);
const flags = {}; const args = [];
for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[++i]; else args.push(rest[i]); }

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(1); }
const pool = createPool(url);
await migrate(pool);

const userId = s => { if (!/^\d+$/.test(s || "")) throw new Error("a numeric userId is required"); return s; };
const planName = s => { if (!PLANS[s]) throw new Error(`unknown plan "${s}" (plans: ${Object.keys(PLANS).join(", ")})`); return s; };
const issue = async id => {
  const k = newKey();
  await pool.query("INSERT INTO api_keys (user_id, hash, prefix) VALUES ($1, $2, $3)", [id, k.hash, k.prefix]);
  console.log(`\nkey for user ${id} (shown once, store it now):\n\n  ${k.key}\n`);
};
const changed = (r, what) => { if (!r.rowCount) throw new Error(`${what}: not found`); console.log(`${what}: done`); };

try {
  switch (cmd) {
    case "users": {
      const { rows } = await pool.query(`
        SELECT u.id, u.label, u.plan, u.status, u.wallet,
               (SELECT count(*) FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS keys,
               COALESCE(sum(d.rpc_requests), 0) AS rpc, COALESCE(sum(d.rpc_cache_hits), 0) AS hits,
               COALESCE(sum(d.ai_requests), 0) AS ai, round(COALESCE(sum(d.ai_micro_usd), 0) / 1e6, 4) AS ai_usd
          FROM users u LEFT JOIN usage_daily d ON d.user_id = u.id AND d.day >= date_trunc('month', now())
         GROUP BY u.id ORDER BY u.id`);
      console.table(rows);
      break;
    }
    case "add": {
      if (!args[0]) throw new Error("usage: add <label> [--plan beta] [--wallet X]");
      const plan = planName(flags.plan || "beta");
      const { rows } = await pool.query("INSERT INTO users (label, plan, wallet) VALUES ($1, $2, $3) RETURNING id", [args[0], plan, flags.wallet || null]);
      console.log(`user ${rows[0].id} "${args[0]}" on plan ${plan}`);
      await issue(rows[0].id);
      break;
    }
    case "key": await issue(userId(args[0])); break;
    case "revoke": {
      if (!/^jimo_.{7}$/.test(args[0] || "")) throw new Error("usage: revoke <keyPrefix> (the first 12 characters, e.g. jimo_AbC1234)");
      changed(await pool.query("UPDATE api_keys SET revoked_at = now() WHERE prefix = $1 AND revoked_at IS NULL", [args[0]]), `revoke ${args[0]}`);
      break;
    }
    case "plan": changed(await pool.query("UPDATE users SET plan = $2 WHERE id = $1", [userId(args[0]), planName(args[1])]), `plan of user ${args[0]}`); break;
    case "suspend": changed(await pool.query("UPDATE users SET status = 'suspended' WHERE id = $1", [userId(args[0])]), `suspend user ${args[0]}`); break;
    case "activate": changed(await pool.query("UPDATE users SET status = 'active' WHERE id = $1", [userId(args[0])]), `activate user ${args[0]}`); break;
    default:
      console.log("commands: users | add <label> [--plan beta] [--wallet X] | key <userId> | revoke <keyPrefix> | plan <userId> <plan> | suspend <userId> | activate <userId>");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
