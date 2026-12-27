# Handoff Ready Check

**Make an AI-generated handoff reviewable before the next agent trusts it.**

A tiny, local CLI for the moment one AI coding session stops and another picks up.
A handoff that says both "done" and "blocked," omits evidence, or repeats a JSON key
can look convincing until someone acts on it. This check catches those structural
problems before the next session starts.

- No dependencies, API calls, model credits, server, setup wizard or config.
- Strict five-field JSON contract; duplicate keys are rejected, even escaped aliases.
- Honest blocked/review/input-needed handoffs are accepted as valid but not ready.
- Distinct exit codes for invalid, not checked, and valid-but-blocked.
- Works with any editor or coding assistant that can write a JSON file.

## Try it

Requires Node.js 20 or newer. Open a terminal from an extracted copy of this
repository. Do not install anything.

```sh
node bin/check.js examples/done.json
node bin/check.js examples/blocked.json
node bin/check.js examples/invalid.json
```

Expected output:

```
DONE CONTRACT: structurally valid. Independently verify evidence before acting.
NOT READY: valid blocked handoff. Review the blocker or missing information.
INVALID HANDOFF
- Duplicate field: status.
- Empty field: evidence.
- Missing field: next_action.
```

Want the result in automation? Use a single JSON result:

```sh
node bin/check.js --json examples/blocked.json
```

```json
{"valid":true,"ready":false,"status":"blocked","issues":[]}
```

The same command supports stdin: `node bin/check.js --json -`.

## The contract

All five fields are mandatory nonblank strings in a single JSON object. No extra
fields, duplicate fields, nested objects, arrays, comments, Markdown fences or
trailing content. Field order does not matter. Input is bounded to 64 KiB.

```json
{
  "task": "Fix a broken contact form",
  "status": "needs_review",
  "evidence": "Ran npm test: 3 passed; no live submission attempted.",
  "uncertainty": "Staging environment was unavailable.",
  "next_action": "Ask for staging access and verify a test submission."
}
```

| Field | What the next session needs |
| --- | --- |
| `task` | The assignment and scope |
| `status` | Exactly `done`, `needs_review`, `needs_input` or `blocked` |
| `evidence` | Command + observed result, artifact reference or honest reason no check ran |
| `uncertainty` | What remains unverified; describe the blocker for non-done statuses |
| `next_action` | One concrete step to resume safely |

`done` rejects common no-evidence placeholders, and non-done states reject
explicit "none" uncertainty. The check cannot decide whether a nonempty statement
is true or complete.

## A 60-second workflow

1. Copy [examples/prompt.md](examples/prompt.md) into the final instruction of
   the outgoing coding assistant.
2. Ask it to write `handoff.json` in the project folder, then run the check.
3. If invalid, fix the handoff record rather than starting the next session.
4. If valid but not done, resolve the missing context or blocker first.
5. If structurally done, give the **independent reviewer** the handoff, the
   actual diff and verification commands. Only after review decide whether to
   merge, publish or deploy.

The examples are fictional and do not claim real tests or payment actions.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Valid contract with self-reported `done` status |
| 1 | Invalid contract (including over-size input) |
| 2 | Not checked: usage error or unreadable/non-UTF-8 input |
| 3 | Valid contract with `blocked`, `needs_review` or `needs_input` |

`ready` means structurally eligible for independent review, **not** permission to
execute the next action. A non-zero exit is expected for a valid blocked handoff.

## What it does not do

This is a structure check, not an evaluator model, trust certificate, secret
scanner, permission system or task orchestrator. It does not open URLs, run
evidence commands, verify test results, inspect diffs, or enforce user approval.
Self-reported evidence must be verified separately. Keep secrets and customer
data out of the handoff; the CLI does not echo arbitrary values in diagnostics.

For broader independent verification techniques, see
[Agent verification lessons](https://github.com/vgrosetti-maker/agent-verification-lessons),
a complementary reference guide, not a dependency.

## v0.2: Verify artifact receipts, not just claims

The same handoff can remain structurally valid after its referenced files change.
A Git status listing can also stay identical when an already-dirty file changes
again. The receipt command checks the actual bytes, not the agent's statement or
the working tree's status summary. It uses SHA-256 and checks only named artifacts.

Try the two fictional artifacts included in the repository:

```sh
node bin/receipt.js verify examples/receipt-workspace demo-001 examples/receipt-manifest.jsonl
node bin/receipt.js verify examples/receipt-workspace demo-001 examples/receipt-manifest.jsonl examples/receipt-review.json
```

The first command reports two MATCH entries and exits 3 because no review
declaration was supplied. The second exits 0 because the file bytes match and
the supplied review declaration is bound to this task and manifest. **Neither
result authenticates a reviewer or grants approval.**

### Capture a receipt for your own task

1. A coordinator chooses the expected task ID and explicit paths, for example
   `task-42`, `src/checkout.js` and `test/checkout.test.js`. Confirm that this
   is the complete scope you need to inspect.
2. After the executor finishes, capture a snapshot without executing any code:
   
   ```sh
   node bin/receipt.js snapshot . task-42 src/checkout.js test/checkout.test.js > manifest.jsonl
   ```

   The command writes JSON Lines to stdout; it does not edit the files. In Windows
   PowerShell 5.1, redirection may produce UTF-16; use Bash, cmd.exe redirection or
   another UTF-8-without-BOM capture method.
3. Retain the manifest as trusted input and give it to the reviewer along with
   the diff, original assignment and verification instructions. Do not recreate
   it merely to make a failed check green.
4. Check the exact bytes again:

   ```sh
   node bin/receipt.js verify . task-42 manifest.jsonl --json
   ```

   The output includes the task ID, SHA-256 of the exact manifest bytes, and each
   artifact's state: `match`, `missing`, `mismatch` or `unknown`.
5. A human or independently selected reviewer can inspect the actual changes and
   tests, then write a separate declaration with the matching task ID and manifest
   digest. A separate Markdown report may document the actual checks. The JSON
   declaration format is:

   ```json
   {
     "task_id": "demo-001",
     "manifest_sha256": "0b9fa1066f079491896f91374c3d2daf15d1a84fec6023d029d53b6723989d78",
     "reviewer": "Example Reviewer",
     "verdict": "reviewed"
   }
   ```

   This example corresponds to the bundled manifest. For your task, use the
   digest printed by your own verification. The only verdicts are `reviewed` and
   `rejected`. Identity is self-declared, not authenticated; supplying a name is
   not signing a receipt.
6. Supply the declaration on a subsequent verification:

   ```sh
   node bin/receipt.js verify . task-42 manifest.jsonl review.json --json
   ```

### Format and limits

The manifest is UTF-8 JSON Lines: first line contains string fields
`version` (must be `"1"`) and `task_id`; subsequent lines contain string fields
`path` and `sha256`. The SHA-256 is exactly 64 lowercase hexadecimal digits.
Duplicate and extra fields, duplicate paths (including case aliases), absolute
paths, traversal, backslashes and nonportable path components are rejected.

Limits: 64 KiB per manifest or review receipt; 1–64 explicit artifacts; 4 MiB per
artifact and 16 MiB total. Only ordinary single-link regular files are eligible.
The chosen root and each artifact are checked for existing symlinks, junctions
and realpath aliases. A file that cannot be safely read remains `unknown`, not
a match. No recursive scans, commands, network or external dependencies are
used by the receipt CLI. It emits neither file contents nor arbitrary paths
outside the selected root. Keep sensitive names and data out of the manifest.

| Receipt verify exit | Meaning |
| --- | --- |
| 0 | All expected bytes match and a review declaration is bound to the manifest |
| 1 | Malformed manifest, wrong task, missing/mismatched bytes or invalid/mismatched review declaration |
| 2 | Not fully checked: unreadable, unsafe or oversize file/root/control input |
| 3 | All bytes match but review declaration is absent or declares rejection |

Snapshot exits 0 when a manifest is emitted, 2 if it cannot be produced.

**Trust boundary:** this is not a sandbox against a hostile concurrent process or
atomic multi-file snapshot. It checks path identity and metadata around bounded
reads, but cannot fully eliminate filesystem race conditions. Use it on a
quiescent local checkout with the manifest and scope chosen by a trusted person.
A matching digest proves only the current named bytes. It does not prove code
correctness, detect edits outside scope, execute evidence, verify that a test
ran, authenticate the reviewer's identity, or authorize a merge/deploy. A malicious
party could generate its own manifest and review declaration. Treat those files
as attestations of content, not cryptographic signatures.

## Tests

```sh
npm test
```

Tests use Node's built-in test runner. They cover valid and invalid contracts,
escaped duplicate keys, missing/blank fields, exact status, malformed JSON,
stdin, file reads, invalid UTF-8 and the exit-code distinction. Receipt tests include actual dirty Git status comparison (optional if Git is unavailable), mutated bytes, link rejection, path escape, size bounds, manifest and task mismatches, and missing review declarations.

## License

Licensed under the [MIT License](LICENSE). Copyright (c) 2026 Vitor Gabriel Lirio Rosetti.

This repository is intended for direct use with Node.js. The package remains
marked private to prevent accidental npm registry publication.
