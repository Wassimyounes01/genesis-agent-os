# Genesis Agent OS v2.0 — Quickstart

Get running in any repository on Windows, macOS, or Linux in under 30 seconds (Node.js `>= 20.0.0`, zero `npm install` required).

## 1. Try the Offline Demo

Runs every subsystem inside a fresh temporary directory and cleans up automatically:

```bash
node bin/genesis-agent-os.cjs demo
```

## 2. Drop Into Your Project

Point `--root` at any workspace (or `cd` into your repo and omit `--root`):

```bash
node bin/genesis-agent-os.cjs init --root ./my-project
node bin/genesis-agent-os.cjs index --write --root ./my-project
```

This creates:
- `<root>/.agent-os/config.json`, `capability-index.json`, `rl-policy-store.json`, `peer-lessons-bus.json`
- `<root>/CAPABILITY-INDEX.md`
- Starter `<root>/AGENTS.md` and `<root>/CLAUDE.md` (skipped if they already exist unless `--force` is passed)

## 3. Route, Compile & Generate Proportional Prompts

```bash
# Sub-50ms capability routing (< 350 compact tokens)
node bin/genesis-agent-os.cjs route "fix api parser tests" --compact --root ./my-project

# 6-layer execution blueprint (L0..L5) with pre-validated swarm contract
node bin/genesis-agent-os.cjs compile "build parser and renderer in parallel" --compact --root ./my-project

# Micro contract (<= 3 KB, zero swarm bloat) for a single-scope edit
node bin/genesis-agent-os.cjs prompt "Change one visible label" --tier auto --lint --root ./my-project

# Full 8-gate parallel swarm prompt saved to disk and linted
node bin/genesis-agent-os.cjs prompt "Implement parser and renderer in parallel" --tier full --out GENESIS-TASK.md --lint --root ./my-project
```

## 4. Guard Swarms, RL Rewards & Peer Lessons

```bash
# Pre-flight swarm contract selftest (or pass --plan my-plan.json)
node bin/genesis-agent-os.cjs swarm-check --selftest

# Record an independently verified RL outcome (author !== verifier required)
node bin/genesis-agent-os.cjs rl record \
  --utility skill:code-review --domain verification --task task-001 \
  --author author-1 --verifier verifier-1 --verified --passed 3 --total 3 \
  --evidence aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --root ./my-project

# Publish, independently endorse, and pull bounded peer lessons (<= 180 est. tokens)
node bin/genesis-agent-os.cjs teach add \
  --domain verification --teacher author-1 --tags parser,tests \
  --do "Run node --test before handing off to verifier" \
  --dont "Do not self-grade your own diff" \
  --evidence aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  --root ./my-project

node bin/genesis-agent-os.cjs teach pull --domain verification --query "parser" --root ./my-project
```

## 5. Audit, Safe Dry-Run Organize & Verify

```bash
# Check 24 KB/file & 20k-token rule caps, broken links, empty stubs, model floor, .bak clutter
node bin/genesis-agent-os.cjs audit --root ./my-project

# Reversible dry-run organization plan (mutates 0 files; blocks path traversal)
node bin/genesis-agent-os.cjs organize --write --verify-safe --root ./my-project

# Run all 20 public regression evals, 12 adversarial red-team attacks & full verification suite
node bin/genesis-agent-os.cjs eval
node bin/genesis-agent-os.cjs redteam
node bin/genesis-agent-os.cjs verify
```

## 6. Works With Your Existing Agent Harness

- **Claude Code:** Reads starter `CLAUDE.md`, `.claude/skills/`, and `.claude/agents/`.
- **Antigravity:** Reads `AGENTS.md`, `.agents/skills/`, and enforces the High/Pro model floor + `24 KB`/`20k`-token caps.
- **Cursor:** Audits `.cursor/rules/*.mdc` / `*.md` and rule budgets automatically.
- **Codex & custom CLI agents:** Use `--json` or `--compact` output from `route`, `compile`, `swarm-check`, `rl`, and `teach`.
