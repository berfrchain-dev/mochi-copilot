# Engine pack contract

The engine pack is an optional, separately distributed component that adds two things:

- a **learning brain host**: a Python process that runs the `engine` and `trader` brains;
- a **long-term memory server**: a local HTTP service that stores, recalls and consolidates
  memories.

The copilot does not depend on it. Without the pack, `JIMO_BRAIN=auto` selects the built-in
JavaScript brain and long-term memory is off. Every offline test suite passes without it; suites
that exercise the pack report `skip`.

This document specifies the two contracts the copilot expects, so that the boundary can be
audited and an alternative implementation can be written.

## Contents

- [Installation](#installation)
- [Pack layout](#pack-layout)
- [Readiness check](#readiness-check)
- [Brain host protocol](#brain-host-protocol)
- [Operations: engine brain](#operations-engine-brain)
- [Operations: trader brain](#operations-trader-brain)
- [Process lifecycle](#process-lifecycle)
- [Memory plugin](#memory-plugin)
- [Security boundary](#security-boundary)

## Installation

```sh
# place the pack at ./engine, or point JIMO_ENGINE_DIR at it
npm run setup:engine            # same as: npm run setup:engine -- all
npm run setup:engine -- brain   # brain host only
npm run setup:engine -- memory  # memory server only
```

`scripts/setup-engine.mjs` runs the pack's own `setup.mjs` with `JIMO_ROOT` set to the repository
root. When no pack is present it prints a message and exits with status 0.

The brain host runs in a virtual environment at `<repo>/.venv-brain` (ignored by git), or in the
interpreter named by `JIMO_PYTHON`.

## Pack layout

```text
<JIMO_ENGINE_DIR>/
  setup.mjs     installer; argument brain | memory | all; reads JIMO_ROOT
  memory.mjs    memory plugin (optional; absent means no long-term memory)
  python/       working directory of the brain host; contains the package `jimo`
    jimo/
      check.py        readiness check
      host.py         engine brain host     (python -m jimo.host)
      trader_host.py  trader brain host     (python -m jimo.trader_host)
```

Only the module names above are part of the contract. Everything else inside the pack is private
to it.

## Readiness check

```sh
python -m jimo.check    # run with cwd = <JIMO_ENGINE_DIR>/python
```

It must exit with status 0 and print `ok` when the host can run. The copilot runs it before using
an interpreter (`core/brain/index.js`, `findPython`) with a 20-second timeout. Any other result
means the pack is not ready.

## Brain host protocol

Implemented on the copilot side by `core/brain/host.js` (`HostBrain`) and
`core/brain/trader.js` (`TraderBrain`).

- **Transport**: the host's stdin and stdout, UTF-8, one JSON object per line.
- **Requests**: `{"op": "<name>", ...fields}`.
- **Replies**: exactly one JSON line per request, in request order. A reply with an `error` field
  is a failure; its value is the message.
- **Ordering**: the copilot serialises requests and never pipelines them.
- **Timeouts**: 10 s by default; `boot` 60 s; `save` 30 s (engine) or 60 s (trader); `sleep` and
  `grade` 120 s (trader); `pretrain` 15 min. A late reply to a request that already timed out is
  consumed and discarded.
- **Diagnostics**: stderr is free-form. Lines containing `Traceback` or `Error` are logged.
- **Environment**: the host inherits the copilot's environment, plus `PYTHONUNBUFFERED=1`,
  `PYTHONIOENCODING=utf-8` and `JIMO_PARENT_PID`.

### Shared types

| Name | Shape |
| --- | --- |
| `spec` | The input specification from `core/brain/spec.js`: named senses, their sizes and areas (68 senses, 220 cells). |
| `obs` | An observation: an array of 220 numbers in `[0, 1]`, in `spec` order. |
| `action` | Index into `["skip", "watch", "ape_small", "ape"]`. |
| `policy` | Array of four probabilities, one per action. |
| `report` | Object with at least `neurons` and `synapses`; the trader adds `lessons`. |

## Operations: engine brain

Module `jimo.host`. Brain file: `<data directory>/brain.life`.

| Op | Request fields | Reply fields | Purpose |
| --- | --- | --- | --- |
| `boot` | `spec`, `genes`, `seed`, optional `path` | `report`, `loaded` | Create a brain, or load the one at `path`. A saved brain that does not fit `spec` must fail; the copilot then keeps it aside and boots fresh. |
| `probe` | `obs: [obs]` | `answers: [{action, policy, qualified}]` | Evaluate without changing state. `qualified: false` means no confident answer. |
| `recall` | `obs: [obs]` | `{<store>: {lasting: [[4]], fresh: [[4]]}}` | Read the associative store for this observation. |
| `tick` | `obs`, `salience`, `aroused`, `record`, and either `guide` (with optional `margin`) or `reward` | optional `lesson: {taught, sure}` | One step of a lesson: show the right action, then deliver the reward. `margin: 0` records without teaching. |
| `streams` | none | any | Reset transient state between lessons. |
| `sleep` | none | `held` | Consolidate. |
| `save` | `path` | any | Persist the brain to `path`. |

## Operations: trader brain

Module `jimo.trader_host`. Brain file: `<data directory>/brain.trader`.

| Op | Request fields | Reply fields | Purpose |
| --- | --- | --- | --- |
| `boot` | `spec`, optional `path` | `report`, `loaded` | Create or load. |
| `pretrain` | `rows`: path to a temporary JSON file of graded lessons | `report` with `rows`, `ranking`, `per_decision_pct`, `taken_per_decision_pct`, `trust` | Learn the graded history before the first decision. Called only for a newly created brain. |
| `decide` | `obs` | `action`, `policy`, plus model-specific fields | Evaluate without changing state. |
| `grade` | `obs`, `outcomes`, `salience` | `written` | Learn from the market's outcome at each horizon. `outcomes` maps a horizon such as `h10` to `{pnl, rugged}`. |
| `trade` | `obs`, `pnl`, `rugged` | any | Learn from a closed trade of the configured wallet. |
| `vote` | `obs`, `good`, `action` | any | Record the user's feedback as an opinion. |
| `sleep` | none | `held` | Consolidate. |
| `report` | none | `report` | Current statistics. |
| `save` | `path` | any | Persist. |

## Process lifecycle

- One host per brain. Hosts are started on demand and tracked in `core/brain/host.js`.
- **Parent watch**: the host must exit when the process named by `JIMO_PARENT_PID` ends, even
  while busy, so a crashed copilot never leaves an orphan.
- **Graceful stop**: the copilot closes stdin and the host must exit on EOF. A host still running
  after 1.5 s is killed by process tree.
- **Quit**: each brain gets a final `save` (bounded to 3 s) and a graceful stop. Any host still
  alive when the copilot exits is killed by process tree, synchronously.
- **Crash**: the next request boots the host again from the last save. More than 20 restarts in
  ten-minute windows is treated as permanent failure.
- **Rest**: while the companion sleeps the brain is saved and its host stopped, and requests are
  refused. The first request after waking boots it again from the save.

The `shutdown` suite verifies these rules with a real host.

## Memory plugin

Implemented on the copilot side by `core/memory/server.js` (`MemoryServerHost`, `MemoryClient`)
and `core/memory/index.js`. The plugin is the ES module `<JIMO_ENGINE_DIR>/memory.mjs`, loaded
once; a module that fails to load is logged and treated as absent.

### Exports

```text
installed({ root })                     -> boolean
launch({ root, port, dataDir })         -> { command, args?, env? }
llmEnv(choice, keys, { localUp })       -> { provider, vars }
stop()                                  -> void
```

| Export | Contract |
| --- | --- |
| `installed` | Whether the server can be launched. `false` means no long-term memory. |
| `launch` | The command that starts the server on `127.0.0.1:<port>` with its data under `dataDir`. The copilot spawns it with cwd `dataDir`, at below-normal priority, output appended to `memory-server.log` (truncated past 5 MB). |
| `llmEnv` | Maps the user's `memoryModel` choice (`auto`, `secondary`, `fallback`, `primary`, `local`, `off`) and their configured keys to the environment the server needs. `provider` is a label for the log; `vars` is merged into the server's environment. Must not throw; a throw is treated as no learning. `localUp` is an async probe of the local model server. |
| `stop` | Called after the server process has ended, to clean up anything the plugin started beside it. Not called for a server the copilot only adopted. |

### Server

- Must answer `GET /health` with a 2xx status when ready. The copilot waits up to 240 s for the
  first start, polling every 1.5 s.
- A server already answering on the port is adopted and left running on quit.
- The REST calls the copilot makes are listed in `MemoryClient`. Every call has a deadline (1.5 s
  for recall, 8 s by default, 30 s for writes), so a slow server never delays a verdict.
- The port is `JIMO_MEMORY_PORT` (default 8798). The server must bind to loopback only.

## Security boundary

The pack runs with the user's privileges and inherits the copilot's environment, including any API
keys set there. Install only a pack you trust, from a source you can verify. The copilot passes it
observations, graded outcomes and memories; never a private key, since the copilot holds none. See
[SECURITY.md](../SECURITY.md#optional-components).
