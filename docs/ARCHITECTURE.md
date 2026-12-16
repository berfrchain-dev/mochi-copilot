# Architecture

This document describes how Jimo Copilot is put together: the processes, the data flow from a
token address on screen to a graded lesson, the trust boundaries and the state kept on disk. It is
written for reviewers and contributors. For the security model in depth see
[SECURITY.md](../SECURITY.md); for every setting see [CONFIGURATION.md](CONFIGURATION.md).

## Contents

- [Processes](#processes)
- [Data flow](#data-flow)
- [The scan pipeline](#the-scan-pipeline)
- [Brains](#brains)
- [Outcome grading](#outcome-grading)
- [Voices](#voices)
- [Live page features](#live-page-features)
- [The local server](#the-local-server)
- [Companion state](#companion-state)
- [State on disk](#state-on-disk)
- [Failure behaviour](#failure-behaviour)

## Processes

| Process | Started by | Role |
| --- | --- | --- |
| Electron main (`app/main.cjs`) | `npm start` | Owns the overlay window, the desktop eyes and the foreground-window watcher. Starts the core in-process. |
| Core (`core/index.js`) | Electron main, or `npm run core` alone | Scan pipeline, brain, grading, voices, local HTTP and WebSocket server on `127.0.0.1:8787`. |
| Foreground watcher (`app/foreground.cjs`) | Electron main | Reports which window is in front. Screen access depends on it. |
| Extension (`extension/`) | The user's browser | Reads token addresses from the DOM of the three supported sites and posts them to the core. |
| Engine brain host | Core, only when the engine pack is installed | Python child process speaking JSON lines on stdin and stdout. See [ENGINE.md](ENGINE.md). |
| Memory server | Core, only when the engine pack is installed | Local HTTP service for long-term memory. See [ENGINE.md](ENGINE.md). |

Every child process is tracked and ended by process tree on quit (`core/brain/host.js`,
`trackHost` and `endAllHosts`). The `shutdown` suite verifies that nothing survives the parent and
nothing respawns afterwards.

## Data flow

```mermaid
sequenceDiagram
  participant Screen as Supported site
  participant In as Extension or eyes
  participant Core as Core
  participant Net as Public sources
  participant Brain as Brain
  participant UI as Overlay

  Screen->>In: row hovered, page opened, address copied
  In->>Core: POST /ingest {mint, context}
  Core->>Brain: probe(stage 0 observation)
  Brain-->>Core: action and policy
  Core-->>UI: verdict (stage 0)
  Core->>Net: chain, market, holders, bundles
  Core->>Brain: probe(stage 1 observation)
  Core-->>UI: verdict (stage 1)
  Core->>Net: website, X account, GitHub
  Core->>Brain: probe(stage 2 observation)
  Core-->>UI: verdict (final) and playbook
  Note over Core,Net: 1, 3, 10, 30 and 60 minutes later
  Core->>Net: price and liquidity now
  Core->>Brain: lesson(final observation, outcome)
```

Inputs are only token addresses. The eyes and the extension never send page text, balances or
form contents; see [SECURITY.md](../SECURITY.md#screen-access).

## The scan pipeline

`core/scan/pipeline.js` runs one token through three stages. Each stage ends the same way: an
observation vector, a brain probe and a verdict card pushed to the screen. A verdict therefore
appears within milliseconds and sharpens as data arrives.

| Stage | Inputs | Budget | Modules |
| --- | --- | --- | --- |
| 0 | What the launch itself carried: name, ticker, description, socials, platform. No network. | Under 1 ms for the narrative, a few ms for the brain | `narrative.js`, `metas.js` |
| 1 | First 100 transactions, mint and freeze authorities, top holders, bundles, snipers, liquidity, volume, rug report. | 1.5 s (`CONFIG.budgets.stage1`) | `chain.js`, `market.js`, `holders.js`, `bundles.js`, `dev.js`, `ruggers.js`, `flows.js` |
| 2 | Open-source intelligence: website (domain age, template detection, quality), X account, GitHub repository, off-chain research. | 6.5 s (`CONFIG.budgets.stage2`) | `osint/`, `research.js`, `images.js` |

At most four tokens are analysed at once (`CONFIG.concurrency`); the rest wait in a queue, newest
first. A token hovered on screen jumps the queue.

After the final stage the playbook (`core/scan/playbook.js`) turns the measurements into a phase,
a position size and a written exit plan. The playbook is rule-based and deterministic; it states
facts and the one fact that would prove the plan wrong. It never tells the user to buy.

The wallet book (`walletbook.js`, `labels.js`, `gmgn.js`) keeps a judgment of every wallet seen:
launch wallets, wallets linked by funding, wallets that repeatedly sell into retail. With
`GMGN_API_KEY` set it also reads public holder tags.

## Brains

The brain answers one question: given this observation, which of four actions (`skip`, `watch`,
`ape_small`, `ape`) and with what policy. All brains share one interface (`boot`, `decide`,
`lesson`, `sleep`, `save`, `report`) and one input specification.

### Input specification

`core/brain/spec.js` defines the observation: 68 senses population-coded into 220 cells between 0
and 1. A quantity uses three cells (low, mid, high), a kind is one-hot, a fact is one bit. A fact
not known yet leaves its cells at zero, and the `stage` cells tell the brain how much is known.
No sense encodes a verdict.

A saved brain fits exactly one specification. `core/brain/layouts.js` keeps every registered
layout so that graded history recorded under an older specification is re-read by sense name;
adding a sense costs no history.

### Implementations

| Kind | File | Runs | Notes |
| --- | --- | --- | --- |
| `native` | `core/brain/native.js` | In-process, always available | Softmax policy over the senses plus an associative store of lived moments, read back by similarity. Nightly consolidation. |
| `engine` | `core/brain/host.js` | Engine pack Python host | A learning network born empty, raised only by this installation's lessons. |
| `trader` | `core/brain/trader.js` | Engine pack Python host | Fuses a value head, a records-based market memory and the network, weighted by how well each ranked the market so far; sizes by fractional Kelly. Pre-trained at boot from the graded log. |

Selection (`core/brain/index.js`, `JIMO_BRAIN`): `auto` uses `trader` when the engine pack passes
its self-check (`python -m jimo.check`), and `native` otherwise, including when the pack is present
but fails to boot. Requesting `engine` or `trader` explicitly without a working pack is an error at
start, with a message naming the setup command; it never falls back silently.

Decisions are probes: private evaluations that change nothing in the brain, so many interleaved
tokens never steal each other's reward. Learning happens only through lessons.

## Outcome grading

`core/trades/outcomes.js` asks the market what happened after every verdict at each horizon in
`JIMO_HORIZONS` (default 1, 3, 10, 30 and 60 minutes). A rug is detected from liquidity and price,
not inferred from the verdict.

Two kinds of report card are written to `outcomes.jsonl`:

- **Verdict**: the first full scan of a token. Every learner listens.
- **Snapshot**: a later reading of a token held open on screen. Only the brain listens, so a token
  watched for an hour teaches its whole life, not one moment.

Pending grades are persisted (`pending-grades.json`), so a restart resumes them. With
`WALLET_ADDRESS` set, closed trades from that public address are graded too and weigh more
(`core/trades/wallet.js`, read-only).

## Voices

`core/voice/router.js` decides who speaks and what it may cost, cheapest first.

| Voice | Cost | Used for |
| --- | --- | --- |
| Reflex (`reflex.js`) | Free, instant | Every hover and verdict. Every phrase is built from a number the scan produced, so it cannot invent. |
| Jev (`jev.js`) | About USD 0.0001 a judgment | Optional typed judgment (vibe, risk, risk play, apeable) from TypeSafe AI's System One. Text only. |
| Fast model | Metered | Chat, notes on an open page, takes without the picture. |
| Analysis model | Metered | Research briefs, deep scans, and an open page's take when the cheaper voices cannot settle it. |

Model calls go through `core/voice/providers.js`, which prices each call at list rates, keeps the
month's spend in `ai-spend.json`, and stops at the monthly budget or the hourly cap. A provider
that fails three times in a row is paused for five minutes. Untrusted text reaches a model only
through `core/guard.js`; see [SECURITY.md](../SECURITY.md#language-models).

The chat (`core/ask/`) resolves wallets and tokens in the question without a model, gathers facts
from specialists in parallel, then makes one model call with those facts.

## Live page features

These run only while a token page is open, never on a list view.

| Module | What it does |
| --- | --- |
| `core/focus.js` | Keeps the open token's numbers fresh and speaks when something material changes. |
| `core/tape.js` | Subscribes to the mint's logs over the RPC WebSocket, parses each transaction and calls out the developer selling, known wallets, linked wallets and large trades. A five-second poll backs up the socket. |
| `core/dip.js` | Describes a pullback only when every condition holds (depth, stabilisation, buyers, volume, story); otherwise stays silent or says which condition failed. |
| `core/scout.js` | Only while the user is idle: scans up to 40 trending fresh pairs an hour from public lists so the brain keeps learning. Never reads the screen. |

## The local server

`core/server.js` serves the overlay page, accepts reports and streams verdicts, on one port.

| Route | Method | Who | Purpose |
| --- | --- | --- | --- |
| `/api/session` | GET | Same-origin page only | Returns this launch's secret. Refused to any other origin and to cross-site fetches. |
| `/ingest` | POST | Owner, local, reporter | A token address seen on screen. |
| `/api/analyze` | POST | Owner, local, reporter (rate-limited) | Scan one address. |
| `/api/command` | POST | Read-only commands for local and reporter; everything else owner only | Settings, chat, wallets, export, sleep, and so on. |
| `/api/state` | GET | Owner and local; a reporter only learns the core is up | Full state snapshot. |
| `/api/recent`, `/api/token` | GET | Owner, local, reporter | Recent verdict cards. |
| `/api/export` | GET | Owner, with the secret in the URL | Signed export of the identity and brain. |
| `/api/import`, `/api/duel` | POST | Owner | Import an export, or run an offline duel against one. |
| `/img` | GET | Same-site only | Image proxy, public hosts only (private, loopback and link-local ranges refused). |
| `/ws` | WebSocket | The owner's socket (secret in its URL) gets every event; any other socket gets only `verdict`, `scanned`, `focus` and `comment`, and may send only read-only commands | Live stream and commands. |

Every request must carry a `Host` of `127.0.0.1` or `localhost` on the configured port (DNS
rebinding defence). Origins are classified into three rings (owner, local, reporter) by
`trustOf`; an unknown origin or `null` is refused. The full policy and its tests are in
[SECURITY.md](../SECURITY.md#inbound-the-local-core).

## Companion state

Jimo is also a companion that grows with use. None of this affects verdicts, and none of it
moves funds.

| Module | Role |
| --- | --- |
| `core/life/` | Needs, mood and arousal; evolution stages driven by graded calls and the user's realised results; the owner profile. |
| `core/life/owner.js` | An ed25519 key pair generated locally. The public key in base58 is the Jimo ID. Exports are signed with it so a recipient can verify their origin. |
| `core/collection/` | Deterministic collectible traits (a three-gene system per part slot), reputation and conduct. `JIMO_COLLECTION_REGISTRY` can replace the built-in type list with an external JSON file of the same shape. |
| `core/arena/duel.js` | Offline duel: two brains answer the same already-graded tokens without seeing the grade; scoring rewards avoided rugs and called pumps. |

## State on disk

Everything lives in the data directory (`~/.jimo-copilot`, or `JIMO_HOME`). Nothing is written
elsewhere except the optional engine pack's own virtual environment.

| File | Contents |
| --- | --- |
| `settings.json` | In-app settings, including any API keys entered there. Plain text; see [SECURITY.md](../SECURITY.md#data-at-rest). |
| `owner.json` | The owner profile and its ed25519 key pair. Plain text. |
| `state.json`, `evolution.json`, `diary.jsonl` | Companion state and its journal. |
| `brain.native.json`, `brain.life`, `brain.trader` | Saved brains, one per kind. |
| `outcomes.jsonl`, `pending-grades.json` | The graded log and grades in flight. |
| `spec-layouts.json` | Every input layout a brain has used, for re-reading old history. |
| `trades.jsonl`, `friends.json` | Closed trades of the configured wallet; tracked public wallets. |
| `*-memory.json`, `dossier.json`, `ruggers.json`, `metas.json`, `fee-norms.json` | Rule learners and the wallet book. |
| `ai-spend.json`, `said-ledger.json`, `owner-lessons.json`, `guard-refusals.json` | Model spend, recent phrases, feedback and refused prompt inputs. |
| `memory.json`, `memory-server.log` | Long-term memory client state and server log (engine pack only). |

JSON and text state goes through `core/util/store.js`, which writes to a temporary file and
renames it, so a crash never leaves a half-written file. A file that fails to parse at start is
moved aside and its default is used. The `.jsonl` logs are append-only.

## Failure behaviour

| Failure | Behaviour |
| --- | --- |
| A stage exceeds its budget | The stage returns what it has; missing facts stay unknown in the observation. |
| RPC rate-limited | Chain facts that could not be read stay unknown; the verdict says how much is known. |
| Engine host crashes | Restarted from the last save on the next call. After 20 restarts within ten-minute windows the brain reports itself broken instead of looping. |
| Saved brain does not fit the current specification | Kept aside under a new name; a new brain starts and is pre-trained from the graded log where supported. |
| Memory server absent or slow | Every call has a deadline; the copilot continues without recall. |
| Model provider down, over budget or refused | The reflex voice continues; the provider is skipped for a cool-down period. |
| Foreground state unknown | Screen access closes until the state is known again. |
