# Host remote access files (fixed across versions)

What the app and a background Host share in `<app support>/Remote/` and `Settings/settings.json` for remote access
(docs/host-background-mode.md, U6). A new app and an older Host (or the other way round, during the version handover of
`docs/host-version-handover.md`) read each other's files, so these shapes only grow: add optional fields, never rename,
remove, or retype one. agentd's `agentd/src/host/remote-access/contracts.test.ts` and the app's
`PickyTests/PickyHostRemoteAccessContractTests.swift` both read every file here.

| File | Written by | Read by |
|---|---|---|
| `settings.json` | the app (`PickySettings.remoteAccess`) | the Host (`host/remote-access/settings.ts`), and the gateway for `notificationChannel` (`gateway/push/remote-alerts.ts`), `entrance`, `trustedNetworkPairing` and `webVaultAlwaysAllow` (`gateway/ingress.ts`; the switches are off unless exactly `true`), read only |
| `state-*.json` (`Remote/host-remote-access.json`) | the Host (`HostRemoteAccess`) | the app (`PickyHostRemoteAccessState`), the gateway (`public-address.ts`) |
| `hub-token` (`Remote/hub-token`, mode 0600) | the Host, once | the app's hub |
| `restart-request` (`Remote/restart-request`) | the app's "try again" | the Host; only a change of its size or modification time counts, the content is not read |
| `quick-tunnel-restart-request` (`Remote/quick-tunnel-restart-request`) | the app's "Get a new address" (with `restart-request`) | the Host, which starts `cloudflared` again even while it runs; read like `restart-request`. A Host from before it ignores it |
