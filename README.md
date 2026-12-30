<p align="center">
  <img src="./assets/banner.svg" alt="Genesis Agent OS v2.0 — Zero-Dependency Portable Agent Operating System" width="100%" />
</p>

Turn a coding request into a project-specific work plan. Genesis Agent OS looks for relevant files, identifies who should do what and describes how to check the outcome.

## What should happen between a request and a code change?

A developer asks for a parser and a report renderer. The parser needs a test for malformed input. The renderer needs a consistent example of the parsed data. Use the planning output to agree on that example and split the files before the two tasks start.

- **Scope a bug fix** — Start with a short routing result to find the likely part of the project and decide whether a small task needs a larger plan.
- **Plan a larger change** — Review assigned files and checks together before parallel work begins. Catch gaps such as a new feature with no named reviewer.

> [!TIP]
> Run `npm run demo`. Check `routeFastAndCompact`, `microValid` and `fullValid`, then inspect [the sample requests](tests/routing-layers.test.cjs).

The plan organizes the work. You still need to implement the change and run the checks on the resulting files.

## Need just the prompt audit?

**Frontier Autopilot now ships here.** Choose [the two-minute evidence exercise](frontier.md) or [download only the Frontier kit](../../releases/download/standalone-2026.12/frontier-prompting-autopilot-kit.zip). Both use the same twelve library files. The independent kit retains its original import and command. If you already use this repository, run `node bin/frontier-autopilot.cjs verify` here. You need only one copy.

## A password reset email shows the wrong expiry time

Ask a coding assistant for a fix and it may start by changing the text. The time could also come from configuration. Working in the wrong file can produce a convincing but incorrect patch.

**Worked example** — Use a small sample project with a message template and a settings file. Request a plan to make the displayed expiry agree with the configured duration. Inspect which files the planner suggests. Assign one owner to the change and another to check the rendered example. Change the fixture from 15 minutes to 30 and expect the displayed value to follow it.

**What you gain** — The plan gives a reviewer an observable failure to challenge. A message hard-coded to 15 passes the first example and fails the second.

**When to keep it simple** — If you already know the exact typo to fix, edit it directly. The planner does not run this application test.

[Compare related tools](../../../genesis-suite/blob/codex/initial-release/TOOLS.md) · [Test against your current workflow](../../../genesis-suite/blob/codex/initial-release/WORKFLOWS.md)

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D20.0.0-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js >= 20.0.0" />
  <img src="https://img.shields.io/badge/Dependencies-0_npm_packages-06b6d4?style=for-the-badge" alt="Zero npm Dependencies" />
  <img src="https://img.shields.io/badge/License-MIT-10b981?style=for-the-badge" alt="MIT License" />
  <img src="https://img.shields.io/badge/CLI-27_Commands-0f172a?style=for-the-badge&labelColor=1e293b" alt="27 CLI Commands" />
  <img src="https://img.shields.io/badge/Frontier_Audit-12_Gates-059669?style=for-the-badge" alt="12 Frontier Gates" />
  <img src="https://img.shields.io/badge/Red--Team-12%2F12_Blocked-0891b2?style=for-the-badge" alt="12/12 Red-Team Attacks Blocked" />
</p>

<p align="center">
  <a href="#30-second-quickstart">Quickstart</a> &nbsp;·&nbsp;
  <a href="#6-layer-execution-architecture-l0l5">Architecture</a> &nbsp;·&nbsp;
  <a href="#v20-frontier-autopilot-modules">Frontier v2.0</a> &nbsp;·&nbsp;
  <a href="#complete-cli-command-deck-27-commands">27 CLI Commands</a> &nbsp;·&nbsp;
  <a href="#anti-gaming-rl--peer-teaching-protocol">Anti-Gaming RL</a> &nbsp;·&nbsp;
  <a href="#honest-scope--limits">Honest Scope</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

> [!TIP]
> **Drop into any repository in 30 seconds:** Zero `npm install`, zero cloud API keys, zero background daemons, and zero edits to existing `AGENTS.md` / `CLAUDE.md` unless you pass `--force`. Works cleanly across **Claude Code**, **Antigravity**, **Cursor**, **Codex**, and custom CI harnesses on Windows, macOS, and Linux.

**Genesis Agent OS v2.0** replaces brittle ad-hoc agent prompting with a deterministic local kernel. Every incoming task is discovered in **< 50 ms**, compiled across **6 execution layers (`L0`–`L5`)**, audited against **12 frontier gates (`G1`–`G12`)**, protected by **persistent scar immune memory**, checked with **strict 1-based line provenance**, and closed out via **anti-gaming RL rewards** (`author !== verifier`).

## Why Genesis Agent OS?

| Problem in Unstructured Agent Repos | Genesis Agent OS v2.0 Guarantee |
| --- | --- |
| **Recursive corpus scans** burn context on unrelated files | **< 50 ms metadata router** under `.agent-os/` emits compact (`< 350` tok) `<= 6`-file shortlists |
| **KV-cache prefix busts** replay full system prompts every turn | **Zone 0 static-prefix compilation** + diff telemetry (`>= 4,096`-tok cache hit alignment) |
| **Confident hallucinations & stale SHA-256 receipts** slip past review | **Claim provenance guard** verifies every `path:line` & hash on disk (`author !== verifier`, `defaultVerdict: "refuted"`) |
| **Agents repeat identical platform bugs** (PowerShell `&&`, Node Windows `readlink`) | **Immune scar ledger** + **6-trigger mid-task pivot** apply preventive guards on attempt 1 |
| **Self-graded metrics & empty tests** inflate utility rankings | **Anti-gaming RL engine** enforces `SELF_GRADING_FORBIDDEN`, `<= 0` cap on unverified runs, and 7 waste penalties |

---

## 30-Second Quickstart

```bash
# 1. Run all unit tests + offline temp-dir E2E verification suite (0 files touched)
npm test
npm run demo
npm run verify

# 2. Initialize safely in any project folder (keeps existing rules unless --force)
node bin/genesis-agent-os.cjs init --root /path/to/your-project
node bin/genesis-agent-os.cjs index --write --root /path/to/your-project

# 3. Route a task in < 50 ms (< 350 compact tokens) and compile L0..L5
node bin/genesis-agent-os.cjs route "refactor parser and add unit tests" --compact --root /path/to/your-project
node bin/genesis-agent-os.cjs compile "build parser and renderer in parallel" --compact --root /path/to/your-project

# 4. Run 12-gate frontier prompt audit, claim provenance & adversarial red-team
node bin/genesis-agent-os.cjs frontier-audit README.md --root /path/to/your-project
node bin/genesis-agent-os.cjs provenance YOUR-REPORT.md --root /path/to/your-project
node bin/genesis-agent-os.cjs redteam
```

<details>
<summary><strong>Sample compact output from <code>verify</code> &amp; <code>route --compact</code></strong></summary>

```text
Genesis Agent OS v2.0 verify: PASS
  swarm-contract selftest: PASS
  20-case public eval:     20/20 passed (public-regression-only-not-unseen-holdout)
  redteam adversarial:     12/12 BLOCKED
  12-gate frontier audit:  12/12 PASS
  temp-dir E2E demo:       PASS (route=4.2ms, compact=182 tok)
```

</details>

See [QUICKSTART.md](QUICKSTART.md) for a step-by-step flag guide.

---

## 6-Layer Execution Architecture (`L0`–`L5`)

<p align="center">
  <img src="./assets/architecture.svg" alt="Genesis Agent OS L0 to L5 Architecture Diagram" width="100%" />
</p>

```mermaid
flowchart LR
    T[Task Objective] --> L0["L0: Route<br/><50ms · <=6 files"]
    L0 --> L1["L1: Swarm Topology<br/>Disjoint Owned Files"]
    L1 --> L2["L2: Budget & Scars<br/>Blast Radar + 60/75% CP"]
    L2 --> L3["L3: Peer Bus<br/><=180 est. tokens"]
    L3 --> L4{"L4: Verifier<br/>author != verifier<br/>default: refuted"}
    L4 -->|FAIL max 2 rounds| P["6-Trigger Pivot<br/>Repair Cited Lines"]
    P --> L4
    L4 -->|PASS + SHA-256| L5["L5: RL Closeout<br/>Reward + Teach Bus"]
```

1. **`L0_route`** — Inverted-index + synonym + RL-weighted capability discovery (`< 50 ms`) surfacing top-3 skills, agents, docs, and scripts.
2. **`L1_scenario`** — Topology selection (`solo-fast`, `paired-author-verifier`, `parallel-swarm-2`, `parallel-swarm-3`), external-lane sensitivity gating, and live pre-flight checks via `lib/swarm-contract.cjs`.
3. **`L2_contextAndWasteGuards`** — Progressive-disclosure read shortlist (`<= 6` files), token savings telemetry, 60%/75% cache-only compaction policy, blast-radius coupling radar, and persistent scar matching.
4. **`L3_peerLessons`** — Ranked peer lessons (`[promoted] > [verified] > [live-hint]`, never refuted) strictly bounded to `<= 180` estimated tokens with automatic PII/secret filtering.
5. **`L4_verificationAndReward`** — Independent verification contract (`author != verifier`, `defaultVerdict: "refuted"`, `minChecks >= 3`, 1-based line provenance, 64-hex SHA-256 evidence).
6. **`L5_recursiveCloseout`** — Exact deterministic closeout commands for `rl record`, `teach add`, and `index --write`.

---

## v2.0 Frontier Autopilot Modules

Genesis Agent OS v2.0 integrates the complete 12-module **Frontier Prompting & Autopilot Kernel** directly inside the CLI and `lib/`:

- **12-Gate Prompt & Agent Auditor** (`frontier-audit`, `audit-agents`) — Validates `G1`–`G8` plus `G9` KV-cache static prefix placement, `G10` reasoning hygiene (blocks deprecated `thinking_budget`, `minimal`, `temperature=0`, CoT filler), `G11` cross-model verifier discipline, `G12` mode/quota brakes, and `.agents/agents/*.md` sandbox YAML contracts.
- **Claim Provenance Guard** (`provenance`) — Confirms every `path:line`, `file:///...#L`, `#Lstart-Lend`, `X/Y PASS` summary, and SHA-256 digest against live workspace files (`exit 2` on empty/vacuous docs).
- **Pre-Edit Blast-Radius Radar** (`blast-radar`) — Surfaces top-3 riskiest coupled targets, exact 1-based line numbers, and runnable checks in `<= 10` lines.
- **Immune Scar Memory + 6-Trigger Pivot** (`scars`, `pivot`) — Pre-seeded with 8 recurring engineering scars; diagnoses `tool_failure`, `verifier_reject`, `context_pressure`, `scope_expansion`, `quota_spike`, and `dependency_discovered`.
- **Sub-2KB Resume Checkpoints** (`checkpoint`) — Content-hashes tracked files on save and automatically invalidates stale verification claims when any tracked file drifts.
- **KV-Cache Telemetry, Tool Radar & Held-Out Evals** (`telemetry`, `discover`, `holdouts`) — Pinpoints exact `L:C` prefix divergence, reports presence-only credentials (`SET`/`MISSING`), and synthesizes deterministic unseen holdout sets.
- **ADK 2.0 + GEPA Export & Red-Team** (`export-adk`, `gepa`, `redteam`) — Exports portable Python `ParallelAgent -> JoinNode -> LlmAgent` Pydantic workflows, prunes vacuous Pareto candidates, and proves `12/12` adversarial policy attacks fail closed.

---

## Complete CLI Command Deck (27 Commands)

Every command accepts `--root <dir>` (defaults to `process.cwd()`) and `--json` for structured machine output.

<details>
<summary><strong>Click to expand all 27 CLI commands across Core OS, Frontier v2.0, RL/Teaching, and Publishing</strong></summary>

| Group | Command | Purpose & Key Guarantee |
| --- | --- | --- |
| **Core OS** | `init [--force]` | Scaffolds `<root>/.agent-os/` + starter `AGENTS.md` & `CLAUDE.md` (non-destructive by default) |
| **Core OS** | `index [--write]` | Builds `.agent-os/capability-index.json` + `CAPABILITY-INDEX.md` (`< 150 ms`, metadata-only) |
| **Core OS** | `route "<query>" [--compact]` | Sub-50ms inverted-index + synonym + RL-weighted router (`< 350` compact tokens) |
| **Core OS** | `compile "<objective>" [--compact]` | 6-layer blueprint (`L0`–`L5`) with pre-validated swarm contract |
| **Core OS** | `prompt "<objective>" [--tier auto\|micro\|standard\|full]` | Proportional per-task prompt compiler (`micro <= 3 KB`, `standard`, `full`) |
| **Core OS** | `lint <file.md> [--min-unasked N]` | Non-vacuous 8-gate prompt, link, density & policy-freshness linter (`exit 2` on 0 mechanisms) |
| **Core OS** | `audit [--fail-on P0\|P1\|P2\|P3\|any]` | Enforces `24 KB`/file & `20k`-tok rule caps, broken links, stubs, model floor, `.bak` clutter |
| **Core OS** | `organize [--write] [--verify-safe]` | Reversible dry-run organization planner (`0` files mutated, POSIX path traversal guard) |
| **Swarm** | `swarm-check --plan <file.json> \| --selftest` | Enforces disjoint `ownedFiles`, `<= 4` native + `<= 1` external lanes, `workspace: "share"`, `author != verifier` |
| **RL** | `rl score\|record\|rank\|waste\|rollback` | Anti-gaming EMA/UCB1 utility engine (`SELF_GRADING_FORBIDDEN`, 64-hex SHA-256 receipts, 7 waste penalties) |
| **Teaching** | `teach add\|pull\|endorse\|refute\|distill` | Bounded real-time peer bus (`live-hint -> verified -> promoted`, `<= 180` tok pull, `< 2 KB` digest) |
| **Frontier** | `frontier-audit <file.md> [--min-unasked N]` | Full 12-gate (`G1`–`G12`) strict frontier prompt audit |
| **Frontier** | `audit-agents [dir]` | Validates `.agents/agents/*.md` sandbox execution policy, `model: inherit`, and contract sections |
| **Frontier** | `provenance <file.md> [--receipt <log>]` | Verifies every `path:line`, `#Lstart-Lend`, PASS ratio, and 64-hex SHA-256 against disk |
| **Frontier** | `blast-radar <file...>` | Scans static file coupling, top-3 riskiest targets, and runnable checks |
| **Frontier** | `scars init\|match\|record\|prevent` | Persistent 8-seed immune scar ledger with secret/PII sanitization |
| **Frontier** | `checkpoint save\|resume` | Sub-2KB SHA-256 handoff checkpoints with automatic drift detection |
| **Frontier** | `pivot --trigger <name>` | Deterministic 6-trigger mid-task recovery controller (`two_strike_escalation`) |
| **Frontier** | `telemetry diff <a.md> <b.md> \| burn` | KV-cache prefix similarity (`>= 4,096` tokens) + `>= 4x` quota burn warnings |
| **Frontier** | `discover [--write]` | Read-only binary, agent, skill & env-presence (`SET`/`MISSING`) snapshot |
| **Frontier** | `holdouts [--seed N] [--count N]` | Deterministic `mulberry32` 8-category unseen adversarial evaluation generator |
| **Frontier** | `export-adk [--task name] [--out file.py]` | Portable Python ADK 2.0 `ParallelAgent -> JoinNode -> Verdict` exporter |
| **Frontier** | `gepa diagnose\|frontier` | Failure trace diagnosis + non-vacuous Pareto frontier pruning |
| **Quality** | `eval` | Runs all 20 public regression cases (`holdoutUnseenVerified: false` disclosure) |
| **Quality** | `redteam` | Executes 12 adversarial attacks across all guards in temp sandboxes (`12/12 BLOCKED`) |
| **Quality** | `demo` | Offline E2E walkthrough inside an isolated `os.tmpdir()` workspace |
| **Quality** | `verify` | Single-command release readiness gate across swarm, evals, red-team, 12-gate & demo |

</details>

---

## Anti-Gaming RL & Peer-Teaching Protocol

- **No self-grading:** `lib/rl-engine.cjs` throws `SELF_GRADING_FORBIDDEN` whenever `authorAgent === verifierAgent`.
- **No unverified or vacuous reward:** Unverified runs, incomplete checks (`requiredChecksPassed < requiredChecksTotal` or `0/0`), or missing/mismatched 64-hex SHA-256 receipts cap reward at `<= 0`.
- **7 explicit waste penalties:** `repeated_read` (`0.06`), `broad_disk_scan` (`0.15`), `unused_loaded_skill` (`0.05`), `redundant_search` (`0.06`), `over_budget_context` (`0.10`), `idle_worker_churn` (`0.08`), and `verifier_bounce` (`0.08`).
- **Promotion & rollback:** Utilities start as `candidate`, promote to `active` only after `>= 3` distinct verified `taskId` passes with `avgReward >= 0.55` and `0` recent failures, and auto-demote to `demoted` on regression (`avgReward < 0.20` or `>= 2` consecutive failures). Re-running the same `taskId` never grants duplicate credit.
- **Bounded peer teaching:** Lessons enter as `live-hint`, become `verified` on first independent endorsement (`verifierAgent !== teacherAgent`), and `promoted` at `>= 3` distinct task endorsements. Secret/PII patterns are blocked without echoing matched strings.

---

## Publishing Without `git` or `gh`

`scripts/publish-github-api.cjs` publishes any directory cleanly via Node's built-in `node:https` using `GH_TOKEN` or `GITHUB_TOKEN` (tokens are never logged or printed):

```bash
node scripts/publish-github-api.cjs --dry-run
GH_TOKEN=<token> node scripts/publish-github-api.cjs --repo genesis-agent-os
```

---

## Honest Scope & Limits

> [!NOTE]
> - **Workflow & routing governance only:** `lib/rl-engine.cjs` optimizes workspace routing choices using EMA/UCB1 bandits — it never trains or alters foundation model weights.
> - **Public regression cases are not unseen holdouts:** `templates/prompt-eval-cases.json` and `genesis-agent-os eval` emit `evaluationScope: "public-regression-only-not-unseen-holdout"` and `holdoutUnseenVerified: false`. Use `holdouts` for non-overlapping unseen test generation and run independent verification on real diffs.
> - **Offline by default:** All 27 core CLI subcommands run 100% locally and offline without API keys; only `scripts/publish-github-api.cjs` performs network I/O when explicitly invoked without `--dry-run`.

---

## Contributing & License

Contributions, bug reports, and new domain scar seeds are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
Released under the **MIT License** — see [LICENSE](LICENSE).
