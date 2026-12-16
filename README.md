<p align="center">
  <img src="docs/assets/cover.jpg" alt="Jimo" width="100%">
</p>

# Jimo Copilot

A local-first desktop copilot for Solana memecoin traders. Jimo reads the new pairs already on the
trader's screen in Axiom, GMGN or Padre, scores each one through a staged pipeline (narrative,
on-chain, market and open-source intelligence), and learns from how the market grades its calls
minutes later.

Jimo is read-only by design. It never holds a private key, never connects to a wallet, never builds
or signs a transaction, and cannot trade.

## Contents

- [Design principles](#design-principles)
- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Testing](#testing)
- [Security](#security)
- [Optional components](#optional-components)
- [Limitations](#limitations)
- [License](#license)

## Design principles

| Principle | What it means in practice | Where to verify |
| --- | --- | --- |
| Read-only | No keys, no signing, no transaction building. The only Solana RPC methods used are reads (`get*`) and log subscriptions. A wallet address, when configured, is public and used to read closed trades. | `core/scan/chain.js`, `core/trades/wallet.js` |
| Local-first | All state lives in the user's data directory (`~/.jimo-copilot`, or `JIMO_HOME`). No account is required. | `core/config.js`, `core/util/store.js` |
| Loopback only | The core listens on `127.0.0.1:8787`, validates `Host` and `Origin`, and requires a per-launch secret for every command that changes state, exports the identity or spends credits. | `core/server.js`, `core/guard.js` |
| Fail-closed screen access | The desktop eyes read pixels and the clipboard only while a browser showing a supported site is the foreground window. A stale or ambiguous answer closes them. | `app/foreground.cjs`, `app/eyes.cjs`, `scripts/test-golden-rule.cjs` |
| Untrusted text stays data | Token names, websites and social bios reach a language model only inside delimited data blocks, after sanitisation and injection filtering. Secrets are redacted from every prompt. | `core/guard.js` |
| Bounded spend | Every model call is priced at list rates and capped per month and per hour. | `core/voice/providers.js` |
| No model required | The default voice is a deterministic template engine. Language models are optional and only write long-form notes. | `core/voice/reflex.js` |

## How it works

```mermaid
flowchart LR
  subgraph Browser
    S[Axiom / GMGN / Padre tab]
    X[Extension<br/>optional]
  end
  subgraph Desktop
    E[Desktop eyes<br/>local OCR]
    O[Overlay window<br/>Electron]
  end
  subgraph Core["Core (Node.js, 127.0.0.1:8787)"]
    P[Scan pipeline]
    B[Brain]
    G[Outcome grader]
    V[Voice]
  end
  D[(Data directory<br/>~/.jimo-copilot)]
  N[Public data sources<br/>RPC, DEX and risk APIs]

  S -- DOM --> X -- token addresses --> P
  S -. pixels .-> E -- token addresses --> P
  P <--> N
  P --> B --> V --> O
  B --> G -- lessons --> B
  G <--> N
  Core <--> D
```

1. **Input.** A token address arrives from the extension (DOM of the user's own tab), the desktop
   eyes (local OCR around the cursor, or a copied address), or an optional launch feed.
2. **Scan.** The pipeline (`core/scan/pipeline.js`) runs three stages under time budgets:
   narrative (microseconds, no network), chain and market (about 1.5 s), then open-source
   intelligence on the website, X account and GitHub repository (about 6.5 s). The brain is asked
   after each stage, so a verdict appears early and sharpens.
3. **Verdict.** The brain returns one of four actions (`skip`, `watch`, `ape_small`, `ape`) with a
   policy. The playbook (`core/scan/playbook.js`) turns the measurements into a phase, a size and a
   written exit plan.
4. **Grading.** Every verdict is graded against the market at 1, 3, 10, 30 and 60 minutes
   (`JIMO_HORIZONS`). The grade becomes a lesson for the brain (`core/trades/outcomes.js`).
5. **Voice.** A deterministic reflex voice describes what was measured. An optional language model
   writes long-form notes when a token page is open, the chat and the briefing.

The brain is pluggable. The built-in JavaScript brain (`core/brain/native.js`) is always available;
an optional engine brain runs as a local child process behind a narrow JSON-lines contract
(`core/brain/host.js`, see [docs/ENGINE.md](docs/ENGINE.md)).

Further detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `app/` | Electron overlay: main process, desktop eyes (`eyes.cjs`), foreground-window watcher (`foreground.cjs`), renderer. |
| `extension/` | Chromium extension (Manifest V3, no build step) that reads the supported sites and reports token addresses to the core. |
| `core/scan/` | Scan pipeline: narrative, chain, market, holders, bundles, open-source intelligence, playbook. |
| `core/brain/` | Brain selection, the JavaScript brain, the engine host adapter and the input specification. |
| `core/trades/` | Outcome grading, read-only wallet watching, tracked wallets. |
| `core/voice/` | Reflex voice, optional model providers, spend limits, feedback. |
| `core/memory/` | Optional long-term memory client and server lifecycle. |
| `core/life/`, `core/collection/`, `core/arena/` | Companion state: needs, mood, evolution, signed identity, collectible traits, offline duels. |
| `core/server.js`, `core/guard.js` | Local HTTP and WebSocket server, transport policy, prompt hygiene. |
| `server/` | Optional cloud gateway: metered RPC and model proxy for hosted plans. |
| `scripts/` | Launcher, desktop shortcut, chart build, engine setup, screen-access rule test. |
| `tests/` | Offline test suites and golden fixtures; live checks are separate. |
| `docs/` | Architecture, configuration, engine contract. |

## Getting started

### Requirements

- Node.js 20 or later.
- Windows 10 or 11 for the desktop eyes and the overlay's foreground tracking. The core and the
  extension run on any platform with Node.js.
- A Chromium-based browser for the optional extension.

### Install and run

```sh
npm install
cp .env.example .env    # optional; every entry is optional
npm start               # overlay and core
npm run core            # core only; open http://127.0.0.1:8787/ in a browser
```

On Windows, `powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1` adds a desktop
shortcut that starts the app without a console window.

### Load the extension (optional)

1. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select the
   `extension/` folder.
2. Open the Axiom Pulse, GMGN new pairs or Padre Trenches. Hover a row: that token is scanned with
   top priority and the verdict appears next to the cursor and in the overlay.

The desktop eyes make the extension optional. The extension's permissions are limited to the three
supported sites and the local core; see [SECURITY.md](SECURITY.md).

### A note on RPC

The public `api.mainnet-beta.solana.com` endpoint rate-limits the calls the chain scan depends on.
Set `SOLANA_RPC` to a dedicated endpoint for complete first-transaction analysis.

## Configuration

All configuration is optional. The most common settings:

| Variable | Purpose |
| --- | --- |
| `SOLANA_RPC` | Solana RPC endpoint (HTTPS). |
| `WALLET_ADDRESS` | Public wallet address, read-only, to learn from closed trades. |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Primary OpenAI-compatible endpoint for the optional voice model. |
| `ANTHROPIC_API_KEY` | Anthropic as an alternative voice model. |
| `JIMO_HOME` | Data directory (default `~/.jimo-copilot`). |

Everything else, including in-app settings and spend limits:
[docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Testing

```sh
npm test                 # every offline suite, each in its own process and temporary data directory
npm run test:unit        # pure functions, screen parsers and the screen-access rule
npm run test:live        # live network checks (not part of npm test)
```

| Suite | Covers |
| --- | --- |
| `unit`, `eyes` | Decision and text functions, screen parsers, frozen against golden fixtures. |
| `golden` | The screen-access rule against hostile foreground states (look-alike sites, spoofed titles). |
| `security` | Transport policy (foreign origins, DNS rebinding, missing secret), prompt-injection refusal. |
| `flows` | Transaction reading on recorded real transactions. |
| `brain`, `trader`, `evolution` | Brain lifecycle, learning, export, signature verification, import. |
| `memory` | Long-term memory client against a fake server. |
| `collection` | Collectible traits, reputation and conduct, deterministic. |
| `shutdown` | Every child process ends on quit; nothing respawns afterwards. |

Suites that need the optional engine report `skip` when it is absent.

## Security

Read [SECURITY.md](SECURITY.md) for the threat model, every outbound host, the inbound policy,
data at rest and how to verify each claim from the source.

## Optional components

| Component | Status | Documentation |
| --- | --- | --- |
| Engine pack | Learning brain host and long-term memory server. Distributed separately; the copilot runs fully without it. | [docs/ENGINE.md](docs/ENGINE.md) |
| Cloud gateway | Metered RPC and model proxy with per-user budgets, for hosted plans. | [server/README.md](server/README.md) |
| Launch feeds | Pre-scan every new launch instead of only what is on screen. Off by default. | [docs/CONFIGURATION.md](docs/CONFIGURATION.md) |

## Limitations

Jimo is a reading aid, not an oracle and not financial advice. Its verdicts are probabilistic, its
data sources can be wrong or late, and memecoin markets are adversarial. Screen layouts of the
supported sites change; the extension locates tokens by the address in each row's link, which is
the most stable element on those pages.

## License

[MIT](LICENSE). Portions derived from other open-source projects are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
