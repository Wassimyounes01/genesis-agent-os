# Frontier Autopilot

**Check the evidence behind an AI answer before relying on it.** You can run Frontier directly in Genesis Agent OS or use the smaller standalone kit. Both use the same command, 12 shared libraries and four agent templates. Pick one installation.

## Try a real mistake in a minute

A venue asks an assistant to draft an event announcement. It says guests can enter at **18:00** and cites line eight of a schedule. The schedule has only three lines. The announcement also says four checks passed, but the test log records three. The time happens to be correct. The evidence is stale.

With Node.js 20 or newer, run these commands from the root of either distribution. No model, account or dependency installation is needed.

```sh
node bin/frontier-autopilot.cjs provenance examples/frontier/outdated.md --receipt examples/frontier/receipt.txt --json
```

Expect exit **1** and two specific findings. `line-out-of-range` means line eight does not exist. `receipt-mismatch` means the reported `4/4 PASS` does not appear in the supplied [receipt](examples/frontier/receipt.txt). Open the [schedule](examples/frontier/schedule.txt) and check line two. Now run the [corrected draft](examples/frontier/accepted.md).

```sh
node bin/frontier-autopilot.cjs provenance examples/frontier/accepted.md --receipt examples/frontier/receipt.txt --json
```

Expect exit **0**, one verified citation and zero failures. The comparison is repeatable even if the next assistant phrases the announcement differently.

**Where a human still matters** — Try changing just the time in a copy of the corrected draft. A real line can be misquoted. This check tests that a line exists and that a supported result string appears in the supplied receipt. You still need to read the line and establish that the log came from the right test run. Confirm the receipt file exists before calling the command. An omitted or missing receipt skips that comparison.

## Which workflow fits?

| Situation | Add this check to your current assistant | Benefit and limit |
| --- | --- | --- |
| A release note cites files after a refactor | Run `provenance` on the report with a receipt from the same revision. | Catch a missing file, a shifted line range or an unsupported pass count before sign-off. A valid reference can still be irrelevant. |
| A long task resumes tomorrow | Save a `checkpoint` with the files that support the result. Resume it after editing a tracked file. | Identify when earlier verification needs repeating. Only tracked files participate. |
| A team revises a shared prompt | Run `audit-prompt` on a prompt written to the Frontier format and inspect each failing rule. | Everyone checks the same structural requirements. A passing structure cannot establish answer quality. |
| A prompt prefix changes each day | Compare two saved prompts with `telemetry diff`. | See where the shared text ends. Provider-specific cache hits and actual billing require separate measurement. |

## Move an existing project

- **Already using the standalone kit?** Keep `node bin/frontier-autopilot.cjs` or your installed `frontier-autopilot` command. When moving to Genesis Agent OS, point the executable path at the OS checkout and keep the same project directory or `--root`. The original `audit-prompt` spelling remains available through this entry point.
- **Already using Genesis Agent OS?** Keep `genesis-agent-os` for project discovery, routing and compilation. Its equivalent prompt check is `frontier-audit`. Use the bundled `frontier-autopilot` entry point for existing Frontier scripts. Both installs expose that command, so avoid installing both globally.
- **Importing the library?** The standalone package retains the name `frontier-prompting-autopilot-kit` and its main module `lib/frontier-audit.cjs`. The OS has a different package entry point. From the OS project root, import `require('./lib/frontier-audit.cjs')` explicitly.
- **Keeping project history?** The demo uses a temporary workspace. Running `init` in a real project creates local state and templates. Review existing files first. Avoid `--force` if you have customized them.

## Check the installation

```sh
node bin/frontier-autopilot.cjs demo --json
node bin/frontier-autopilot.cjs verify --json
node --test tests/frontier-autopilot.test.cjs
```

The demo uses sample inputs in a temporary directory. Look for `ok` set to `true`. The verification run also checks 12 built-in failure cases. These are local regression tests. They do not run a model or assess your project.

## Export the standalone kit from Genesis Agent OS

In the **OS checkout only**, choose a new output folder whose parent already exists.

```sh
node scripts/export-frontier.cjs ../frontier-kit
cd ../frontier-kit
npm test
npm run verify
```

The exporter takes the command, libraries, templates, tests, examples and notices from the same source tree. It refuses an existing destination. The output runs independently and can be moved to another computer with Node.js. Each distribution includes MIT notices for the Frontier and Genesis contributors.
