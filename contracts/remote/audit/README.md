# Remote access audit log examples

`activity.jsonl` holds one line of each kind the gateway writes to `Remote/audit.jsonl`
(`agentd/src/gateway/audit.ts`, `AuditEvent`). Picky.app reads that file directly for
Hub > Remote access > Recent activity, so its shape is a contract:

- `agentd/src/gateway/audit.test.ts` checks that every kind in `AUDIT_ACTIONS` has an
  example here and that the examples name no other kind.
- `PickyTests/PickyRemoteActivityTests.swift` turns every line into a sentence the Hub shows.

Fields only grow. Add the example and the Mac's sentence in the same change as a new kind.
