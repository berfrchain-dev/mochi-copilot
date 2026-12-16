# Configuration

Every setting is optional. With none at all, Jimo runs on the public Solana RPC, the public data
sources, the JavaScript brain and the template voice.

## Contents

- [Where settings come from](#where-settings-come-from)
- [Core](#core)
- [Solana](#solana)
- [Brain and engine pack](#brain-and-engine-pack)
- [Voice models](#voice-models)
- [Spend limits](#spend-limits)
- [Typed judgments (Jev)](#typed-judgments-jev)
- [Research and data sources](#research-and-data-sources)
- [Long-term memory](#long-term-memory)
- [In-app settings](#in-app-settings)
- [Hosted plan](#hosted-plan)
- [Development and diagnostics](#development-and-diagnostics)

## Where settings come from

Highest precedence first:

1. **In-app settings** the user has changed on the settings tab, stored in
   `<data directory>/settings.json`. A value the user never touched does not override anything.
2. **`.env`** at the repository root (parsed by `core/config.js`, no dependency). Values in `.env`
   win over the machine's environment, so a stale variable there cannot shadow it.
3. **The process environment.**
4. **Built-in defaults.**

Copy [`.env.example`](../.env.example) to `.env` to start. Variables carrying the project's former
`MOCHI_` prefix are still read as their `JIMO_` equivalents.

API keys entered in the app are stored in plain text in `settings.json` and are never included in
the state broadcast or in exports. See [SECURITY.md](../SECURITY.md#data-at-rest).

## Core

| Variable | Default | Description |
| --- | --- | --- |
| `JIMO_HOME` | `~/.jimo-copilot` | Data directory. A leading `~` expands to the home directory. |
| `JIMO_PORT` | `8787` | Port of the local server. It always binds to `127.0.0.1`. The extension is built for 8787; change both together. |
| `JIMO_HORIZONS` | `1,3,10,30,60` | Minutes after a verdict at which the market is asked for the outcome. |
| `FEED_PUMPPORTAL` | `false` | Pre-scan every new launch from the PumpPortal feed instead of only what is on screen. |
| `FEED_DEXSCREENER` | `false` | Same, from DexScreener's latest token profiles and boosts. |
| `JIMO_PASSIVE_SCAN` | `false` | Scan every row a list view shows instead of only the row under the cursor. Noisy. |

Boolean variables accept `0`, `false`, `no` and `off` as false; anything else is true.

## Solana

| Variable | Default | Description |
| --- | --- | --- |
| `SOLANA_RPC` | `https://api.mainnet-beta.solana.com` | HTTPS RPC endpoint. The WebSocket URL is derived from it. The public endpoint rate-limits the first-transaction analysis; a dedicated endpoint is recommended. |
| `WALLET_ADDRESS` | none | A public wallet address. Its closed trades are read (never signed for) and become weighted lessons. |

Only read methods and log subscriptions are used. See
[SECURITY.md](../SECURITY.md#guarantees).

## Brain and engine pack

| Variable | Default | Description |
| --- | --- | --- |
| `JIMO_BRAIN` | `auto` | `auto`: the trader brain when the engine pack is ready, else the JavaScript brain. `trader` or `engine`: require the pack and fail at start without it. `native`: always the JavaScript brain. |
| `JIMO_ENGINE_DIR` | `<repo>/engine` | Where the engine pack is installed. |
| `JIMO_PYTHON` | the pack's `.venv-brain` | Python interpreter for the brain host. It must pass `python -m jimo.check`. |

The engine pack is distributed separately. See [ENGINE.md](ENGINE.md).

## Voice models

A language model is optional. Without one, the template voice still describes every token, and
only the chat, the briefing, open-page notes and deep scans are unavailable.

The in-app `voice` setting chooses the provider: `auto`, `openai`, `secondary`, `local`,
`anthropic` or `off`. While it is `auto`, `JIMO_VOICE` can pin one of the same values. In `auto`
the first configured and healthy provider is used, in this order: primary, secondary, Anthropic,
local.

### Primary: any OpenAI-compatible endpoint

| Variable | Default | Description |
| --- | --- | --- |
| `OPENAI_API_KEY` | none | Key for the primary endpoint. A prepaid key is the safe choice: when the balance is gone, calls stop. |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible base URL, including gateways. |
| `OPENAI_MODEL` | `gpt-5-mini` | Analysis model: research briefs, deep scans, takes with the token picture. |
| `OPENAI_FAST_MODEL` | the analysis model | Fast model: chat, notes, takes without the picture. A smaller model cuts cost and latency. |

### Secondary: a second OpenAI-compatible endpoint

Used after the primary. All three values are required; with any missing the slot is off.

| Variable | Description |
| --- | --- |
| `JIMO_SECONDARY_API_KEY` | Key. |
| `JIMO_SECONDARY_BASE_URL` | OpenAI-compatible base URL. |
| `JIMO_SECONDARY_MODEL` | Model name as that endpoint spells it. |

### Local model server

A model server on the same machine, spoken to through its native chat API (`/api/chat`, with
`/api/tags` as the health check).

| Variable | Default | Description |
| --- | --- | --- |
| `JIMO_LOCAL_URL` | `http://127.0.0.1:11434` | Server base URL. |
| `JIMO_LOCAL_MODEL` | `qwen3:8b` | Model name. Pictures are sent only to vision-capable models. |

### Anthropic

| Variable | Default | Description |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | none | API key. `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_PROFILE` also enable the provider through the SDK's own resolution. |
| `JIMO_ANTHROPIC_MODEL` | `claude-haiku-4-5-20251001` | Model id. |

The paid web search tool (USD 0.01 a search, at most two per token) is used only when the
`webSearch` setting is on, or for an explicit deep scan.

## Spend limits

Every model call is priced at list rates and summed for the calendar month in
`ai-spend.json`.

| Variable | Default | Description |
| --- | --- | --- |
| `JIMO_AI_BUDGET` | `10` | Monthly budget in USD. At the limit, model calls stop until next month; everything else keeps running. |
| `JIMO_AI_HOURLY` | `150` | Maximum model calls per hour, a guard against loops. |
| `JIMO_JEV_HOURLY` | `60` | Maximum typed judgments per hour. |
| `JIMO_SWARM_ROUNDS` | `3` | Rounds of the deep-scan rehearsal. Each round is one model call. |

The budget is an estimate from token counts and published prices; the provider's own bill is
authoritative.

## Typed judgments (Jev)

Optional typed judgments (vibe, risk, risk play, apeable) from TypeSafe AI's System One model.
Text only; pictures are never sent.

| Variable | Default | Description |
| --- | --- | --- |
| `TYPESAFE_API_KEY` | none | Key for TypeSafe directly, or for the JevStation reseller. `JEVSTATION_API_KEY` is read as a fallback. |
| `JEV_URL` | `https://api.typesafe.ai/v1/systemone` | Endpoint. For JevStation: `https://jevstation.com/api/v1/systemone`. |

## Research and data sources

| Variable | Description |
| --- | --- |
| `GMGN_API_KEY` | GMGN OpenAPI key. Adds public holder tags (smart money, KOL, sniper, bundler, insider) to the wallet book. Only read routes are used. |
| `BRAVE_SEARCH_API_KEY` | Brave Search API key, used when the keyless search engines challenge automated requests. |
| `GITHUB_TOKEN` | Raises the GitHub API limit for repository checks from 60 to 5,000 requests an hour. Only public repositories are read, so the token needs no scopes. |

## Long-term memory

Requires the engine pack. Storing and recalling memories is local and free; only consolidation
("learning") uses a language model.

| Variable | Default | Description |
| --- | --- | --- |
| `JIMO_MEMORY_PORT` | `8798` | Port of the local memory server. |
| `JIMO_MEMORY_MODEL` | `auto` | Model the memory learns with, until the user picks one in the app. |

| `JIMO_MEMORY_MODEL` | Meaning |
| --- | --- |
| `auto` | Free sources only: the secondary endpoint, else the local server, else no learning. |
| `secondary` | The secondary endpoint. |
| `fallback` | The secondary endpoint, and the primary only while the secondary is down. |
| `primary` | The primary endpoint (paid). |
| `local` | The local model server. |
| `off` | No model calls; memories are stored and recalled without consolidation. |

## In-app settings

The settings tab writes to `settings.json`. Switches:

| Key | Default | Effect |
| --- | --- | --- |
| `hideWhenAway` | on | Hide the overlay when no supported site is in front. |
| `eyesOcr` | on | Desktop eyes: local OCR around the cursor, only with a supported site in front. |
| `eyesClipboard` | on | A copied token address becomes a scan. |
| `takes` | on | A take on every token under the cursor. |
| `focusNotes` | on | Model-written notes while a token page is open. |
| `warnings` | on | Warn when the token in front resembles one of the user's losing patterns. |
| `notify` | on | System notification on a confident call. |
| `scout` | on | Background scanning of trending pairs while the user is idle, at most 40 an hour. |
| `walletDiscovery` | on | Learn and name wallets in watched tokens. |
| `jevOnHover` | on | A typed judgment after three seconds on the same row. |
| `tradeMode` | off | Watch only the open token page: no calls, no scouting, no takes on hovers. |
| `modeTrencher`, `modeMidcap`, `modeLargecap` | on | Which market-cap tiers may trigger a call (bonding curve or under USD 50k; 50k to 1M; above 1M). |
| `alwaysOnTop` | on | Keep the overlay above other windows. |
| `focusTakeLlm` | on | Let the model rewrite an open page's take with the picture. One call per page opened. |
| `webSearch` | off | Allow the paid Anthropic web search on open pages. |
| `memory` | on | Long-term memory, when the engine pack is installed. |

Keys and choices mirror the environment variables above: `voice`, `openaiKey`, `openaiUrl`,
`openaiModel`, `openaiFastModel`, `secondaryKey`, `secondaryUrl`, `secondaryModel`,
`anthropicKey`, `localUrl`, `localModel`, `typesafeKey`, `jevUrl`, `braveSearchKey`, `aiBudget`,
`aiHourlyCap` and `memoryModel`. A saved key that no longer exists, or a saved choice that is no
longer an option, is dropped at start.

## Hosted plan

With a hosted plan, one key replaces separate RPC and model keys. The gateway in
[`server/`](../server/README.md) meters both against a per-user budget.

```sh
SOLANA_RPC=https://<gateway-host>/rpc?api-key=<plan-key>
OPENAI_BASE_URL=https://<gateway-host>/ai/v1
OPENAI_API_KEY=<plan-key>
```

## Development and diagnostics

These are for development and are not needed in normal use.

| Variable | Effect |
| --- | --- |
| `JIMO_DEBUG_EVENTS` | Enables the `debug_emit` command, which injects an arbitrary event into the stream. Owner session only. |
| `JIMO_DEBUG_HIT` | Logs the overlay's pointer hit-testing. |
| `JIMO_TEST` | Set by the test runner; the memory server is not started. |
| `JIMO_LAUNCHER_PID`, `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA` | Set by `scripts/start.mjs`. On Windows the launcher hands the system's trusted root certificates to Node so corporate or antivirus TLS inspection does not break requests. |
