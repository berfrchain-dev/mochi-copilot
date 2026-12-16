# Security

This document states what Jimo does and does not do, where each guarantee is enforced, and how to
verify it from the source. Claims are scoped to the default configuration unless an optional
component is named.

## Contents

- [Threat model](#threat-model)
- [Guarantees](#guarantees)
- [Inbound: the local core](#inbound-the-local-core)
- [Outbound connections](#outbound-connections)
- [Screen access](#screen-access)
- [Browser extension](#browser-extension)
- [Language models](#language-models)
- [Data at rest](#data-at-rest)
- [Optional components](#optional-components)
- [Verifying the claims](#verifying-the-claims)
- [Reporting a vulnerability](#reporting-a-vulnerability)

## Threat model

| Asset | Threat | Mitigation |
| --- | --- | --- |
| Trading funds | The tool is used to move funds. | No key handling, no wallet connection, no transaction building or signing anywhere in the code. |
| Browser session | A component reads cookies, storage or form inputs of the trading site. | The desktop app runs outside the browser. The extension has no `cookies`, `tabs`, `scripting` or `webRequest` permission and does not read inputs. |
| Local core | A web page the user visits sends commands to `127.0.0.1:8787`. | Origin and Host checks, a per-launch secret for every state-changing command, rate limits. |
| Screen contents | Pixels or the clipboard are read while an unrelated window is in front. | A fail-closed foreground rule, checked before and after each capture. |
| Model prompts | Token metadata, websites or social bios inject instructions into a model. | Sanitisation, injection filtering, delimited data blocks, secret redaction. |
| API credit | A loop or an attacker drains a paid model key. | Monthly budget and hourly cap on every model call; commands that spend credit require the launch secret. |

Out of scope: a compromised operating system account, malicious browser extensions installed by the
user, and the trading sites themselves.

## Guarantees

- **No keys, no signing, no transactions.** Jimo never asks for a private key or seed phrase, never
  connects to a wallet and never builds, signs or sends a transaction. The Solana RPC methods in use
  are reads (`getAccountInfo`, `getTransaction`, `getSignaturesForAddress`, `getTokenLargestAccounts`
  and similar) and log subscriptions. `WALLET_ADDRESS` is a public address used read-only.
- **No access to browser data.** The desktop app cannot read cookies, sessions, passwords or other
  extensions.
- **No remote code.** In the default configuration everything that runs is in this repository or in
  its declared npm dependencies (`ws`, `tesseract.js`, `@anthropic-ai/sdk`, and `electron` for the
  overlay). Nothing is downloaded and executed at run time. The optional engine pack is the exception
  and is described under [Optional components](#optional-components).
- **No account.** All state is local. The optional cloud gateway is only used when the user points
  an endpoint at it.

## Inbound: the local core

The core binds to `127.0.0.1` on port `8787` (`JIMO_PORT`) and is never exposed on the network.
Every HTTP request and WebSocket connection is classified by its `Origin` (`core/server.js`):

| Ring | Who | Allowed |
| --- | --- | --- |
| owner | The overlay page served by the core, holding the launch secret | Everything |
| local | A process on this machine without the secret (no `Origin`) | Read only |
| reporter | The extension and pages on `axiom.trade`, `gmgn.ai`, `padre.gg` | Report what is on screen (`/ingest`) and read |
| refused | Any other origin, including `null` | Nothing (HTTP 403) |

Additional controls (`core/guard.js`):

- The launch secret is 24 random bytes generated at start-up and compared in constant time. Only a
  page served from the core's own origin can read it.
- The `Host` header must name this machine, which defeats DNS rebinding.
- Commands are rate-limited.
- The state broadcast never carries a secret; keys are reported as set or not set.

## Outbound connections

All outbound traffic is HTTPS or WSS to public, read-only endpoints, plus whatever endpoints the
user configures.

| Destination | Purpose | When |
| --- | --- | --- |
| Solana RPC (`SOLANA_RPC`, default `api.mainnet-beta.solana.com`) | Mint, holders, first transactions, the configured wallet's history, live trade tape | Always |
| `api.dexscreener.com` | Pairs, liquidity, volume, socials | Always |
| `api.rugcheck.xyz` | Risk report | Always |
| `lite-api.jup.ag` | Token list and price data | Always |
| `api.llama.fi` | Solana DEX volume for the market pulse | Always |
| Token metadata URIs, `ipfs.io` and other public IPFS gateways | Token metadata JSON | Per token |
| The token's own website, `rdap.org` | Site checks, domain age | Per token, open-source intelligence stage |
| `api.fxtwitter.com`, `syndication.twitter.com` | The X account linked by a token | Per token |
| `api.github.com` | The GitHub repository linked by a token (`GITHUB_TOKEN` optional) | Per token |
| `html.duckduckgo.com`, `www.bing.com` | Keyless web search for a token's background | When background research runs |
| `api.search.brave.com` | Web search | Only with a Brave Search key |
| `openapi.gmgn.ai` | Wallet labels for top holders | Only with `GMGN_API_KEY` |
| `pumpportal.fun` (WebSocket) | Launch feed | Only when `FEED_PUMPPORTAL` is on |
| `api.typesafe.ai`, or the configured judgment endpoint | Typed judgments on takes | Only with a judgment API key |
| Configured model endpoints, `api.anthropic.com` | Optional voice model | Only when a model is configured |
| `fonts.googleapis.com`, `fonts.gstatic.com` | Web fonts for the overlay UI | When the overlay page loads |

Each key is sent only to the service it belongs to.

## Screen access

**Rule: nothing is read from the screen unless the foreground window is a browser showing a
supported site.** It is enforced fail-closed:

- `app/foreground.cjs` reports the foreground window's process name and title. The address bar is
  read through Windows UI Automation only when the process is a known browser and the title names a
  supported site. A real address on any other site answers nothing, whatever the title claims. A
  stale or missing report answers nothing.
- `app/eyes.cjs` starts every tick with that check. With no supported site, no OCR capture, no
  clipboard read and no parsing runs. The capture checks again immediately before and after the
  pixels are taken and discards them if the answer changed. While the app sleeps the eyes stay shut.
- OCR runs locally (`tesseract.js`); no image leaves the machine for recognition.
- On a platform without the foreground watcher, the eyes do not open.

`node scripts/test-golden-rule.cjs` drives the real eyes through hostile states (a video site with
the supported name in its title, an editor, a look-alike domain, a hidden window, sleep) and fails if
any read would happen.

## Browser extension

Permissions are declared in `extension/manifest.json` and are the minimum that works:

- `host_permissions`: the three supported sites and the local core. No `<all_urls>`.
- `permissions`: `storage`, for the widget's position only.
- No `cookies`, `tabs`, `scripting` or `webRequest`.

The content script reads text and links of token rows, reports token addresses and button clicks
labelled buy or sell (with the token they refer to) to `127.0.0.1:8787`, and draws a badge. It does
not read form inputs, does not touch wallet pages and sends nothing off the machine. There is no
build step: the loaded files are the files in the repository.

## Language models

Models are optional. When configured:

- Untrusted text (token names, descriptions, websites, social bios, the user's own notes) is
  sanitised, length-capped, kept out of system prompts and wrapped in delimited data blocks the model
  is told to read as data. Common injection shapes are refused before the text is stored.
- Every configured key, the identity's private key and local paths are redacted from every prompt.
- Each call is priced at list rates; the month's total and the hour's call count are capped
  (`aiBudget`, default 10 USD; `aiHourlyCap`, default 150). Over the cap, model calls stop and the
  rest of the copilot keeps working.
- Token pictures are sent only to models that accept images, and are downscaled first.

## Data at rest

Everything is stored under the data directory (`~/.jimo-copilot`, or `JIMO_HOME`), written atomically
(`core/util/store.js`). Notable files:

| File | Contents | Sensitivity |
| --- | --- | --- |
| `settings.json` | Switches and any API keys entered in the app | Secret, stored unencrypted |
| `owner.json` | The local identity: an ed25519 key pair used to sign exports | Secret, stored unencrypted; not a wallet key |
| Brain files, `outcomes.jsonl`, `diary.jsonl` | Learned state and graded verdicts | Private |
| `wallets.json`, `wallet-preset.csv` | Tracked and labelled public wallets | Private |
| `ai-spend.json` | The month's estimated model spend | Low |

Protect the data directory with operating system permissions. An export (`jimo-export/1`) is signed
with the identity key; the private key is included only when the user explicitly asks for a backup
export.

## Optional components

These components extend the trust boundary and should be reviewed separately.

**Engine pack.** Distributed separately from this repository. When installed, the copilot starts its
brain host as a local child process and talks to it over standard input and output
(`core/brain/host.js`), and may start a long-term memory server bound to `127.0.0.1`
(`core/memory/server.js`). Both run with the copilot's privileges and inherit its environment,
including any API keys set in `.env`. Without the pack, neither process is started.

**Cloud gateway** (`server/`). A metered proxy for the RPC and for an OpenAI-compatible model API,
for hosted plans. It authenticates users by key, enforces per-plan budgets, forwards an allowlist of
request fields and never forwards the user's key upstream. See [server/README.md](server/README.md).

**Launch feeds.** Off by default. When on, the copilot connects to the configured feed and scans
every new launch instead of only what is on screen.

## Verifying the claims

List every outbound host referenced in the code:

```sh
grep -rhoE "https?://[a-zA-Z0-9.-]+" core extension app --include=*.js --include=*.cjs --include=*.html | sort -u
```

Confirm there is no signing or transaction submission:

```sh
grep -rnE "signTransaction|sendTransaction|sendRawTransaction|Keypair|secretKey" core app extension server/src
```

The only matches are detection patterns that flag such code on scanned token websites.

Run the security-relevant suites:

```sh
node tests/run.mjs security golden shutdown
```

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's security advisory form for this repository
("Report a vulnerability" under the Security tab). Do not open a public issue for an unpatched
vulnerability. Include the affected file, a reproduction and the impact.
