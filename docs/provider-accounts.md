# Provider accounts

Picky keeps its Claude, ChatGPT, and Google AI Ultra plan sign-ins in its own file and can hold several per provider, with one in use everywhere. This note records the decisions (2026-11-12) and what is not covered. The user-facing description is in [the user manual, 2.7](user-manual.md#27-settings).

## What the user asked for

Several Claude accounts, switched by hand from Picky, with the credentials kept apart from the local Pi CLI. Switching is global: one account per provider for the main agent, every Pickle, Tasks, subagents, and scheduled jobs. A per-Pickle account was ruled out.

## Layout

```text
<app support>/Auth/auth.json      credentials, in the Pi SDK's own format
<app support>/Auth/accounts.json  names and order only
```

- The account in use sits under the provider's key (`anthropic`). That is the only key the SDK reads, so nothing that makes a request needs to know about accounts.
- Every other account waits under `<provider>#<account id>`. The SDK lists unknown keys and never uses them.
- Which account is in use is read from `auth.json` itself: it is the listed account with no waiting key. `accounts.json` can therefore never disagree about it, and a write that stopped halfway is repaired on the next read (`reconcileProviderAccounts`).
- A switch swaps two keys in one write under the SDK's file lock. A session that is refreshing a token in another process waits for the lock and then refreshes whatever the provider's key holds, so a refreshed token always lands on the account it belongs to.
- Sessions do not reload after a switch. The SDK re-reads the file when its revision changes, so the next request of every runtime in every daemon uses the new account (`provider-account-store.test.ts` checks this against a live `ModelRuntime`).

## How every Pi process finds the file

`PI_CODING_AGENT_AUTH_PATH`, read by a patch to the SDK's `auth-storage` module (`patches/pi-coding-agent@*.patch`, both `dist/core` and the bundled CLI chunk): when set, every `auth.json` the module opens is that file.

- Each daemon sets it for itself at startup (`usePickyCredentialFile`), which also covers Task workers, since they inherit the environment.
- The `picky-pi` wrapper exports it, which covers subagents and the cron LaunchAgent, which start outside any daemon.
- agentd's tests clear it (`running-picky-environment.ts`): a test run inside a Pickle would otherwise open the developer's real credentials for every temporary `auth.json`.

`mcp-auth.json` and `mcp.json` are not part of this. MCP still shares Pi's files.

## Taking over from the Pi CLI

The first primary start with no `accounts.json` copies every entry of `~/.pi/agent/auth.json`. Pi's file is left alone. Later starts copy only keys Picky does not have for providers it has no sign-in screen for (an API key, GitHub Copilot), so a sign-in made in the Pi CLI for those still reaches Picky. A Claude or ChatGPT sign-in is never taken a second time.

The account that came this way is marked `importedFromPi` in `accounts.json` until the user signs in to it in Picky. Setup skips its account step when a model is already available, so the ready screen is the only place that says so: "Claude (sign-in taken from Pi CLI)". The user kept the takeover on 2026-11-12 after seeing that it skips the sign-in step.

This departs from the stricter line in `picky-grok-bot-port-prd-b.md` ("do not read or copy the user's Pi `auth.json`"), which belongs to a plan that is not applied. Without the copy, every existing user would be signed out by the update.

## Known limits

- **Shared refresh token after the takeover.** Claude's refresh token is single-use. Picky and the Pi CLI start from the same one, so whichever refreshes second is rejected and has to sign in again, once. After that the two are independent. Someone who only uses Picky never sees it.
- **Unmanaged OAuth providers** (GitHub Copilot and the like) can only be signed in from the Pi CLI, and are picked up at the next Picky start when Picky has no credential for them yet. One that expired inside Picky is not replaced, so its failure suggests another model. Signing one out in the Pi CLI does not sign it out in Picky.
- **Mid-conversation switch.** The next request goes out on the new account, so the provider's prompt cache starts over. Whether a provider accepts thinking signatures produced under another account was not measured; if it does not, the turn fails with the provider's error and a new conversation works.
- **Limits of waiting accounts** cost one usage request per account every five minutes. The Hub card of a provider is hidden when the account in use is on a free plan, even if a waiting account is subscribed; Settings still lists and switches them.
- **Expired sign-ins** of the account in use are recognized when a request fails (a refused refresh, or a 401). The failure names that account and offers to sign it in again from the conversation (`PickySignInRecovery`); nothing is sent until the user continues, and a sign-in to another account is stored beside it without being put in use. A waiting account is marked only at the next limits check.
- **Several Picky installs** with different app support folders each take over Pi's sign-in and then share its refresh token the same way.
- **Keychain.** The file has the same protection as Pi's (`0600` in a `0700` folder). Moving it to the Keychain needs a backend with the SDK's synchronous lock contract.
- **Google AI Ultra plan** (since Pi 1.9.0, 2026-12-10). The account is named by Google's OpenID userinfo (`sub`, email). Google ends the sign-in after 7 days; the refresh token is bound to a DPoP key made on this Mac and stored in the credential, so a copied `auth.json` works only together with that key. Google reports no remaining allowance, so the plan has no limits card; a used-up allowance shows when a request fails, with Google's reset time. Requests follow Google's Unpaid Services terms, which Settings shows under the provider. A sign-in made in the Pi CLI is taken over only on Picky's first start, like Claude and ChatGPT.
