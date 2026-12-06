# Google Workspace MCP spike

Scripts that call Google's Workspace MCP servers with Picky's own OAuth clients on a real account. They produced the measurements in
`docs/google-workspace-mcp-migration.md` (4.4 and 4.5) and exist so the same checks can be run again when Google changes a server.

They are a development aid, not a test suite: nothing runs them automatically, and they need a person's Google account.

```bash
pnpm --dir agentd run build
SPIKE_ACCOUNT=<account> SPIKE_OTHER_ACCOUNT=<a second account> tools/google-mcp-spike/run.sh workspace.mjs invite,recur
SPIKE_ACCOUNT=<account> SPIKE_OTHER_ACCOUNT=<a second account> tools/google-mcp-spike/run.sh gmail.mjs
```

- `workspace.mjs` signs in with the bundled client and the shipped scopes. Sections (second argument, comma separated; all of the
  default ones when omitted): `invite`, `recur`, `write`, `deny`, `sheets`, `docs`, `drive`, `shared`, and the ones that run only when
  named: `invite2`, `retest`, `cals`, `old`. `invite` and `invite2` need an event titled `Picky MCP invite check` on 2026-12-22 that
  the second account organized and the first accepted; change the dates in the script when that day has passed.
- `gmail.mjs` signs in with the user's own Gmail client, read from the Keychain by Picky's code. It needs a thread whose text holds
  `Picky MCP invite check` (the invitation mail of the event above).
- `consent.sh` drives the Google consent page in the user's Chrome through `picky chrome`, choosing `SPIKE_ACCOUNT` and only the
  scopes the script asked for. Each run is a new sign-in; no token is kept.

Rules the scripts follow, to keep when changing them:

- Never print a token, a client secret, or content other people wrote. Print statuses, counts, key names, and the text of fixtures the
  script made itself.
- Answer an approval with `ALLOW_ONCE` only. A persistent answer stays on the account for 90 days and the user cannot see or revoke it.
- Remove what was made: test events are deleted, temporary files go to the Drive trash, drafts are deleted.

Moved here from `/tmp` on 2026-12-06 with the account names turned into variables; the moved copies have not been run again.
