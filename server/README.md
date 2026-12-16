# Gateway

An optional, self-hostable gateway for hosted plans. Each user still runs the copilot on their own
machine; the gateway replaces the user's own Solana RPC and model keys with one plan key, and
meters both against per-user limits.

The copilot does not require it. A user with their own RPC endpoint and model key never talks to
this service.

## Contents

- [Routes](#routes)
- [Design](#design)
- [Security](#security)
- [Configuration](#configuration)
- [Deployment](#deployment)
- [Operating users and keys](#operating-users-and-keys)
- [Connecting the copilot](#connecting-the-copilot)
- [Tests](#tests)

## Routes

| Route | Description | Copilot setting |
| --- | --- | --- |
| `POST /rpc?api-key=<key>` | Solana JSON-RPC, allowlisted read methods only. | `SOLANA_RPC` |
| `GET /rpc?api-key=<key>` (WebSocket upgrade) | `logsSubscribe`, `accountSubscribe` and their unsubscribes. | Derived from `SOLANA_RPC` |
| `POST /ai/v1/chat/completions` | OpenAI-compatible chat completions, `Authorization: Bearer <key>`. | `OPENAI_BASE_URL`, `OPENAI_API_KEY` |
| `GET /healthz` | Liveness. | |
| `GET /readyz` | Readiness: Postgres and Redis reachable, and not shutting down. | |

## Design

```mermaid
flowchart LR
  C[Copilot instances] -- HTTPS --> P[Caddy<br/>TLS, HSTS]
  P --> S[Gateway<br/>Node.js]
  S <--> R[(Redis<br/>cache, rate limits)]
  S <--> D[(Postgres<br/>users, keys, usage)]
  S -- allowlisted reads --> U1[Upstream Solana RPC]
  S -- rebuilt requests --> U2[Upstream OpenAI-compatible API]
```

- **Shared cache.** Users scanning the same new pairs issue the same reads. Confirmed
  transactions are cached for a day, holder maps for 5 s, accounts and signatures for 1 to 2 s.
  Identical requests in flight at the same moment share one upstream call, including reads that
  cannot be cached.
- **One upstream plan for all users**, behind a global concurrency limit
  (`UPSTREAM_RPC_CONCURRENCY`) and a bounded queue.
- **Per-user limits**, defined in code (`src/config.js`, `PLANS`) so a change is a reviewed commit:
  requests per second, requests in flight, a daily quota, WebSocket connections and subscriptions,
  a monthly model budget in USD, a model allowlist and a token ceiling. Requests over the in-flight
  limit wait in a queue instead of failing.

## Security

| Control | Detail | Source |
| --- | --- | --- |
| Key storage | Keys are 32 random bytes, shown once and stored as SHA-256. Revocation and suspension take effect within 60 s. | `src/auth.js` |
| Read-only RPC | Only allowlisted read methods pass. `sendTransaction`, airdrops, batch requests and `getProgramAccounts` without filters are refused before reaching the upstream. | `src/rpc.js` |
| Model requests | Rebuilt from an allowlist of fields, with the plan's token ceiling. The user's key never goes upstream, and paid upstream add-ons such as web search cannot be requested. | `src/ai.js` |
| Network | Only Caddy publishes ports. The gateway, Postgres and Redis share an internal Docker network with no external route. | `docker-compose.yml` |
| Transport | HTTPS with an automatic certificate and HSTS. | `Caddyfile` |
| Logging | Paths are logged, never full URLs. Caddy's access log is off because the RPC key travels in the query string. | `src/index.js`, `Caddyfile` |
| Runtime | The container runs as a non-root user. Secrets come only from `server/.env`, which is never committed. | `Dockerfile` |
| Fail closed | A missing required secret stops the boot. A plain-HTTP upstream is refused unless explicitly allowed. | `src/config.js` |

## Configuration

Environment only, injected by Docker Compose from `server/.env`. Start from
[`.env.example`](.env.example).

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DOMAIN` | yes | | Domain whose A record points at the host. Caddy obtains its certificate. |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | yes | | Generate with `openssl rand -hex 32`. |
| `UPSTREAM_RPC_URL` | yes | | HTTPS Solana RPC, with its key if the provider needs one. |
| `UPSTREAM_RPC_WS_URL` | no | `UPSTREAM_RPC_URL` with `wss://` | Only when the socket URL differs. |
| `UPSTREAM_RPC_CONCURRENCY` | no | `40` | Upstream calls in flight across all users. |
| `UPSTREAM_RPC_QUEUE` | no | `2000` | Maximum queued upstream calls. |
| `UPSTREAM_RPC_TIMEOUT_MS` | no | `10000` | Upstream RPC timeout. |
| `UPSTREAM_AI_URL` | yes | | OpenAI-compatible base URL. A prepaid account bounds the worst case to its balance. |
| `UPSTREAM_AI_KEY` | yes | | Key for that endpoint. |
| `UPSTREAM_AI_TIMEOUT_MS` | no | `90000` | Upstream model timeout. |
| `ALLOW_INSECURE_UPSTREAM` | no | | Set to `1` to allow a plain-HTTP RPC upstream. Development only. |

`DATABASE_URL` and `REDIS_URL` are set by `docker-compose.yml`. `PORT` defaults to 8080.

## Deployment

Requirements: Docker with the Compose plugin, a domain with an A record pointing at the host, and
ports 80 and 443 open (Caddy needs port 80 for the certificate challenge).

```sh
git clone <repository> jimo && cd jimo/server
cp .env.example .env
# set DOMAIN, the upstream RPC and model endpoint, and both passwords
chmod 600 .env
docker compose up -d --build
docker compose ps                 # every service healthy
curl https://$DOMAIN/healthz      # {"ok":true}
```

**Update**: `git pull && docker compose up -d --build server`. The gateway stops gracefully:
sockets are told to reconnect and usage is flushed.

**Backup**: `docker compose exec postgres pg_dump -U jimo jimo > jimo-$(date +%F).sql`. Schedule
it and copy the dump off the host.

## Operating users and keys

```sh
docker compose exec server node src/admin.js add "<name>" --plan beta
docker compose exec server node src/admin.js users
docker compose exec server node src/admin.js key <userId>        # an additional key
docker compose exec server node src/admin.js revoke <keyPrefix>  # first 12 characters
docker compose exec server node src/admin.js plan <userId> pro
docker compose exec server node src/admin.js suspend <userId>    # disables every key
docker compose exec server node src/admin.js activate <userId>
```

## Connecting the copilot

In the copilot's `.env`:

```sh
SOLANA_RPC=https://<domain>/rpc?api-key=<key>
OPENAI_BASE_URL=https://<domain>/ai/v1
OPENAI_API_KEY=<key>
```

Set the voice model to `openai`, or leave it on `auto` with no other model key configured. The
copilot derives the WebSocket URL from `SOLANA_RPC` and masks `api-key=` in its logs.

## Tests

```sh
npm test
```

Policy tests: which methods pass, what is cached and what is charged. They need no database.
