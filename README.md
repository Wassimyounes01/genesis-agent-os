# Genesis Agent OS v2.0

**A zero-dependency, MIT-licensed portable Agent Operating System for Windows, macOS, and Linux.**

Now upgraded to **v2.0.0**: includes all core routing, 6-layer compilation, RL rewards, and peer teaching **plus** the complete 12-gate Frontier Prompting & Autopilot suite (KV-cache prefix telemetry, cross-family verifier guardrails, ADK 2.0 `JoinNode` + `Verdict` export, GEPA Pareto reflection, claim provenance, blast-radius scanning, scar immune memory, sub-2KB checkpoints, mid-task pivot controller, seeded unseen holdouts, and 12-attack live red-team fuzzing).

Drop `genesis-agent-os` into any repository or project folder to give coding agents (Claude Code, Antigravity, Cursor, Codex, or custom harnesses) sub-50ms capability discovery, 6-layer execution planning, proportional 8-gate prompt compilation and linting, pre-flight multi-agent swarm contracts, deterministic anti-gaming RL rewards, bounded real-time peer teaching, and safe workspace hygiene auditing.

- **Zero npm runtime dependencies** — pure Node.js `>= 20.0.0` built-in modules only.
- **Works in any directory** — auto-discovers skills (`.agents/skills`, `.claude/skills`, `skills/`), agents (`.claude/agents`, `agents/`), rules (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/`), docs/prompts, scripts, and `package.json` under `--root <dir>` or `process.cwd()`.
- **Isolated runtime state** — persists indexes, RL policy stores, peer lessons, and dry-run plans cleanly under `<root>/.agent-os/`.

---

## 30-Second Quickstart

```bash
# 1. Run the offline end-to-end demo inside a fresh temp workspace
node bin/genesis-agent-os.cjs demo

# 2. Initialize any project folder (never overwrites existing files unless --force)
node bin/genesis-agent-os.cjs init --root /path/to/your-project

# 3. Build the metadata-only capability index (< 150 ms)
node bin/genesis-agent-os.cjs index --write --root /path/to/your-project

# 4. Route a task in < 50 ms (< 350 compact tokens)
node bin/genesis-agent-os.cjs route "refactor parser and run unit tests" --compact --root /path/to/your-project

# 5. Compile a 6-layer execution blueprint (L0..L5)
node bin/genesis-agent-os.cjs compile "build parser and renderer in parallel" --compact --root /path/to/your-project

# 6. Verify all selftests + 20 public behavioral regression cases
npm test
npm run verify
```

See [QUICKSTART.md](QUICKSTART.md) for a full walkthrough and flag reference.

---

## CLI Command Reference

Every command accepts `--root <dir>` (defaults to `process.cwd()`) and `--json` for machine-readable output.

| Command | Purpose | Key Guarantees |
| --- | --- | --- |
| `init [--force]` | Scaffolds `<root>/.agent-os/` + starter `AGENTS.md` & `CLAUDE.md` | Non-destructive by default |
| `index [--write]` | Builds `.agent-os/capability-index.json` + `CAPABILITY-INDEX.md` | `< 150 ms`, metadata-only, skips build/VCS dirs |
| `route "<query>" [--compact]` | Sub-50ms inverted-index + synonym + RL-weighted router | `< 350` est. tokens compact, `<= 6`-file shortlist |
| `compile "<objective>" [--compact]` | 6-layer blueprint (`L0`–`L5`) with pre-validated swarm contract | Selects `solo-fast`, `paired-author-verifier`, `parallel-swarm-2`, or `parallel-swarm-3` |
| `prompt "<objective>" [--tier auto\|micro\|standard\|full]` | Proportional per-task Genesis prompt compiler | `micro <= 3 KB`, `standard`, `full` (`>= 5` unasked tasks); 100% paths resolve on disk |
| `lint <file.md> [--min-unasked N]` | Non-vacuous 8-gate prompt, link, density & freshness linter | Exit `2` on 0 mechanisms checked; blocks dead paths & model-floor drift |
| `audit [--fail-on P0\|P1\|P2\|P3\|any]` | Workspace rule & hygiene auditor | Enforces `24 KB`/file & `20k`-tok aggregate rule caps, broken links, stubs, model floor, `.bak` clutter |
| `organize [--write] [--verify-safe]` | Reversible dry-run clutter planner | `0` files mutated on disk; `path.posix.normalize` + mid-path `..`/`//`/`/./` traversal guard |
| `swarm-check --plan <file.json> \| --selftest` | Pre-flight multi-agent swarm & handoff validator | Disjoint `ownedFiles`, `<= 4` native + `<= 1` external slots, High/Pro floor, `workspace: "share"`, `author != verifier` |
| `rl score\|record\|rank\|waste\|rollback` | Deterministic anti-gaming RL reward engine | `SELF_GRADING_FORBIDDEN`, unverified `<= 0` cap, 64-hex SHA-256 evidence, 7 waste penalties, EMA/UCB1 |
| `teach add\|pull\|endorse\|refute\|distill` | Bounded real-time peer-teaching bus | `live-hint -> verified -> promoted`, `SELF_ENDORSEMENT_FORBIDDEN`, secret/PII guard, `<= 180` tok pull, `< 2 KB` digest |
| `eval` | Runs all 20 public behavioral regression cases | Explicit non-holdout honesty receipt (`holdoutUnseenVerified: false`) |
| `demo` | Offline E2E walkthrough in an isolated `os.tmpdir()` workspace | Cleans up temp folder automatically |
| `verify` | Runs swarm selftest + 20-case eval + temp-dir E2E demo | Single-command release readiness proof |

---

## 6-Layer Execution Architecture (`L0`–`L5`)

`genesis-agent-os compile "<objective>"` assembles six deterministic layers:

1. **`L0_route`** — Inverted-index + synonym + RL-weighted capability discovery (`< 50 ms`) surfacing top-3 skills, agents, docs, and scripts.
2. **`L1_scenario`** — Topology selection (`solo-fast`, `paired-author-verifier`, `parallel-swarm-2`, `parallel-swarm-3`), external-lane sensitivity gating, and live validation through `lib/swarm-contract.cjs`.
3. **`L2_contextAndWasteGuards`** — Progressive-disclosure read shortlist (`<= 6` files), estimated token savings vs full-corpus reading, 60%/75% cache-only compaction policy, and explicit waste guards.
4. **`L3_peerLessons`** — Ranked peer lessons (`[promoted] > [verified] > [live-hint]`, never refuted) strictly bounded to `<= 180` estimated tokens.
5. **`L4_verificationAndReward`** — Independent verification contract (`author != verifier`, `defaultVerdict: "refuted"`, `minChecks >= 3`, 64-hex SHA-256 artifact evidence).
6. **`L5_recursiveCloseout`** — Exact closeout commands for `rl record`, `teach add`, and `index --write`.

---

## Anti-Gaming RL & Peer-Teaching Protocol

- **No self-grading:** `rl-engine.cjs` throws `SELF_GRADING_FORBIDDEN` whenever `authorAgent === verifierAgent`.
- **No unverified or vacuous reward:** Unverified outcomes, incomplete checks (`requiredChecksPassed < requiredChecksTotal` or `0/0`), or missing/mismatched 64-hex SHA-256 receipts cap reward at `<= 0`.
- **7 explicit waste penalties:** `repeated_read` (`0.06`), `broad_disk_scan` (`0.15`), `unused_loaded_skill` (`0.05`), `redundant_search` (`0.06`), `over_budget_context` (`0.10`), `idle_worker_churn` (`0.08`), and `verifier_bounce` (`0.08`).
- **Promotion & rollback:** Utilities start as `candidate`, promote to `active` only after `>= 3` distinct verified `taskId` passes with `avgReward >= 0.55` and `0` recent failures, and auto-demote to `demoted` on regression (`avgReward < 0.20` or `>= 2` consecutive failures). Repairing the same `taskId` never grants duplicate distinct-task credit.
- **Peer-teaching bus:** New lessons enter as `live-hint`, become `verified` on first independent endorsement (`verifierAgent !== teacherAgent`), and `promoted` at `>= 3` distinct task endorsements. Secret and PII patterns are rejected immediately without echoing the matched payload; `refute` removes bad guidance from future pulls and digests in real time.

---

## Publishing Without `git` or `gh`

`scripts/publish-github-api.cjs` publishes this package directly over Node's built-in `node:https` using `GH_TOKEN` or `GITHUB_TOKEN` (never printed):

```bash
node scripts/publish-github-api.cjs --dry-run
GH_TOKEN=<token> node scripts/publish-github-api.cjs --repo genesis-agent-os
```

---

## Honest Scope & Limits

- **Workflow/routing reinforcement only:** `lib/rl-engine.cjs` ranks workspace utilities and routing choices with EMA/UCB1 bandits; it does **not** train or modify foundation model weights.
- **Public regression cases are not unseen holdouts:** `templates/prompt-eval-cases.json` and `genesis-agent-os eval` explicitly emit `evaluationScope: "public-regression-only-not-unseen-holdout"` and `holdoutUnseenVerified: false`. Construct separate held-out tests before making promotion claims.
- **No hidden network calls or daemons:** Every core CLI command runs 100% locally and offline; only `scripts/publish-github-api.cjs` makes HTTPS calls when explicitly run without `--dry-run`.

## License

MIT — see [LICENSE](LICENSE).
