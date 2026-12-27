# End-of-task prompt

Before stopping, write `handoff.json` as one JSON object with exactly five string fields.
Do not duplicate keys or place the object inside Markdown fences.

- task: the specific job you were asked to do.
- status: done, needs_review, needs_input, or blocked.
- evidence: what you actually observed; include a command and result, or say why no check ran.
- uncertainty: what you did not establish; say "none" only if appropriate.
- next_action: the concrete next step for the next person or agent.

Do not include passwords, tokens, customer information, or unredacted logs. Do not claim a
test ran unless you observed its result. A blocker is an acceptable, honest handoff.
Run: node bin/check.js handoff.json
