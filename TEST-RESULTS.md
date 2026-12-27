# v0.2.0 Verification

Environment: Node.js v24.24.0, Linux. No external dependencies installed.
Synthetic local artifacts and disposable fixtures only. No live endpoint, model,
private project code, customer data, production changes or publication.

- `npm test`: 75 passed, zero failed, zero skipped (46 original + 29 receipt tests).
- Real temporary Git fixture: an already-dirty file changed again, and
  `git status --porcelain` remained identical. Receipt verification reported mismatch.
- Same-size changed bytes with restored mtime: mismatch.
- Relative path traversal, absolute/drive paths, duplicate/case alias paths and
  escaped duplicate keys: rejected.
- Symlinked file, symlinked directory, hardlinked file: unknown, not a match.
  A symlinked root is rejected.
- Missing file: missing; regular file beyond cap: unknown.
- Exact manifest digest and expected task ID checked. Review declaration never
  authenticates identity (the JSON output always reports independent_review_verified:false).
- Example with matching bytes and bound fictional declaration: exit 0.
- Example with matching bytes but no declaration: exit 3.
- Original handoff check behavior unchanged: 46 tests still green.

Only Node 24/Linux was exercised. Node 20 compatibility is intended; Windows
compatibility is unmeasured. The optional Git fixture used a local disposable
repository; no external repositories were touched. The source is MIT-licensed; package remains marked private to prevent accidental npm registry publication.
