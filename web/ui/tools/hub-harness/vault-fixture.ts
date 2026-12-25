/** The Vault page on fixture data: the items of the Mac's gallery (PickyTests/PickyVaultRenderGalleryTests.swift). */
import { signal } from "@preact/signals";
import type { FailureCode, OtpKey, OtpRead, VaultActions, VaultData, VaultItem, VaultUse } from "../../src/hub/vault/types";
import { applied, sourceKey } from "../../src/hub/vault/list";
import { recorded } from "./fixture";

const query = new URLSearchParams(location.search);
export const VAULT_NOW = new Date(2026, 11, 23, 15, 0).getTime();
const ago = (minutes: number): string => new Date(VAULT_NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const base = { enabled: true, subject: "both", approval: "ask", notifySeconds: 5, createdAt: ago(30 * DAY), updatedAt: ago(30 * DAY) } as const;
const token = (id: string, name: string, hosts: string[], part: object = {}, target: object = {}): VaultItem => ({ ...base, id, name, kind: "token", target: { hosts, header: "Authorization", prefix: "Bearer ", ...target }, ...part }) as VaultItem;
const login = (id: string, name: string, host: string, username: string, part: object = {}): VaultItem => ({ ...base, id, name, kind: "login", target: { hosts: [host], username }, ...part }) as VaultItem;

export const galleryItems: VaultItem[] = [
  token("sentry", "Sentry API", ["sentry.io"], { approval: "direct", lastUsedAt: ago(12) }, { methods: ["GET", "POST"], pathPrefixes: ["/api/0/"] }),
  token("linear", "Linear API", ["api.linear.app"], { subject: "pickle", approval: "notify", lastUsedAt: ago(DAY) }, { prefix: "" }),
  token("github", "GitHub token", ["api.github.com", "uploads.github.com"], { subject: "main", lastUsedAt: ago(3 * DAY) }),
  token("datadog", "Datadog", ["api.datadoghq.com"], { askTimeoutSeconds: 30 }),
  token("figma", "Figma API", ["api.figma.com"], { enabled: false }),
  token("eleven", "ElevenLabs", [], { approval: "notify", lastUsedAt: ago(120), note: "Narration audio for videos" }, { prefix: "" }),
  login("aws", "AWS console", "signin.aws.amazon.com", "ops@example.com", { lastUsedAt: ago(40), otp: { approval: "ask", notifySeconds: 5 } }),
  login("admin", "Admin", "admin.example.com", "me@example.com", { subject: "main", approval: "notify" }),
];
const [personal, work, file] = [{ kind: "chrome", label: "Personal" }, { kind: "chrome", label: "Work" }, { kind: "file" }] as const;
const off = { enabled: false, approval: "notify" };
export const importedItems: VaultItem[] = [
  login("i1", "accounts.google.com", "accounts.google.com", "me@example.com", { ...off, source: personal }), login("i2", "figma.com", "www.figma.com", "me@example.com", { source: personal, subject: "main" }),
  login("i3", "id.atlassian.com", "id.atlassian.com", "me@example.com", { ...off, source: personal }), login("i4", "nid.naver.com", "nid.naver.com", "me_personal", { ...off, source: work }),
  login("i5", "slack.com", "example.slack.com", "me@example.com", { ...off, source: file }), login("i6", "vercel.com", "vercel.com", "me@example.com", { ...off, source: file }),
];
export const manyItems = (count: number): VaultItem[] => Array.from({ length: count }, (_, index) => login(`m${index}`, `site${index}.example`, `site${index}.example`, "me@example.com"));

const use = (id: number, minutes: number, target: string, part: Partial<VaultUse>): VaultUse => ({ id, itemId: "sentry", itemName: "Sentry API", requester: { kind: "pickle", sessionId: "s1", label: "Error report" }, route: "http", target, approval: "direct", outcome: "used", at: ago(minutes), ...part });
const main = { kind: "main", sessionId: "picky", label: "Picky" } as const;
const uses: VaultUse[] = [
  use(7, 12, "GET sentry.io/api/0/projects/", { approval: "grant" }), use(8, 30, "login.vaultlab.test/login", { requester: main, route: "browser", secrets: ["password"], approval: "notified", outcome: "cancelled" }),
  use(6, 95, "GET sentry.io/api/0/organizations/", { requester: main }), use(5, 190, "POST sentry.io/api/0/issues/", { outcome: "refused", detail: "vaultTargetNotAllowed" }),
  use(4, 600, "GET sentry.io/api/0/projects/", { requester: main, approval: "asked", outcome: "timeout" }), use(3, 1_500, "GET sentry.io/api/0/projects/", { approval: "asked", outcome: "denied" }),
];

/** Without `items` the page is as the Mac's Hub gallery has it: not connected. `items=grouped`, `none` or `many`. */
const chosen = query.get("items");
export const vault = signal<VaultData>({
  isConnected: chosen !== null, grants: [{ itemId: "sentry", sessionId: "s1", sessionLabel: "Error report", secret: "primary", createdAt: ago(10) }], withoutValue: ["datadog"], withoutOtp: [], importing: { kind: "choose" },
  ...(chosen === null ? {} : { items: chosen === "none" ? [] : chosen === "many" ? manyItems(300) : chosen === "grouped" ? [...galleryItems, ...importedItems] : galleryItems }),
});
export const changeVault = (part: Partial<VaultData>): void => { vault.value = { ...vault.value, ...part }; };
const changeItem = (id: string, patch: Parameters<typeof applied>[1]): void => changeVault({ items: vault.value.items!.map((item) => (item.id === id ? applied(item, patch) : item)) });
const drop = (ids: readonly string[]): void => changeVault({ items: vault.value.items!.filter(({ id }) => !ids.includes(id)) });

/** What the host answers next: a refusal, uses that cannot be read, a key's reading, and how long it takes. */
export const vaultAnswers: { failure: FailureCode | undefined; uses: readonly VaultUse[] | undefined; read: OtpRead | undefined; helper: boolean; left: number; value: string | undefined; hold: Promise<void> | undefined; release: () => void } = {
  failure: undefined, uses, read: undefined, helper: true, left: 0, value: "hunter22", hold: undefined, release: () => undefined,
};
/** Answers wait until `vaultAnswers.release()`. */
export const holdVault = (): void => { vaultAnswers.hold = new Promise((resolve) => { vaultAnswers.release = () => { vaultAnswers.hold = undefined; resolve(); }; }); };
const KEY: OtpKey = { issuer: "Amazon Web Services", account: "ops@example.com", digits: 6, period: 30 };
const answer = async (done: () => void = () => undefined): Promise<FailureCode | undefined> => {
  await vaultAnswers.hold;
  if (vaultAnswers.failure) return vaultAnswers.failure;
  done();
  return undefined;
};
const batch = async (ids: readonly string[], done: (ids: readonly string[]) => void): Promise<{ done: number; failed: number }> => {
  await vaultAnswers.hold;
  const taken = ids.slice(0, ids.length - vaultAnswers.left);
  done(taken);
  return { done: taken.length, failed: ids.length - taken.length };
};
const reading = async (from: OtpRead["from"]): Promise<OtpRead> => {
  await vaultAnswers.hold;
  return vaultAnswers.read ?? { from, key: KEY };
};

export const vaultActions = recorded<VaultActions>({
  update: (id, patch) => answer(() => changeItem(id, patch)),
  updateMany: (ids, patch) => batch(ids, (taken) => taken.forEach((id) => changeItem(id, patch))),
  create: (item) => answer(() => changeVault({ items: [...vault.value.items!, { ...base, ...item, id: "new" } as VaultItem] })),
  remove: (id) => answer(() => drop([id])),
  removeDisabled: (source) => batch(vault.value.items!.filter((item) => !item.enabled && item.source && sourceKey(item.source) === sourceKey(source)).map(({ id }) => id), drop),
  listUses: async (id) => { await vaultAnswers.hold; return id === "sentry" ? vaultAnswers.uses : vaultAnswers.uses && []; },
  revokeGrant: (grant) => answer(() => changeVault({ grants: vault.value.grants.filter((other) => other.sessionId !== grant.sessionId) })),
  checkValues: () => undefined,
  value: { show: async () => { const failure = await answer(); return failure ? { failure } : { value: vaultAnswers.value }; }, copy: () => answer(), replace: (id) => answer(() => changeVault({ withoutValue: vault.value.withoutValue.filter((other) => other !== id) })) },
  otp: {
    describe: async () => { await vaultAnswers.hold; return KEY; }, copyCode: () => answer(), chooseImage: async () => undefined, dropped: () => reading("image"), paste: () => reading("key"), typed: () => reading("key"), findOnScreen: () => reading("image"),
    add: (id) => answer(() => changeItem(id, { otp: {} })), discard: () => undefined, remove: (id) => answer(() => changeItem(id, { otp: null })),
    handOver: async () => { await vaultAnswers.hold; return vaultAnswers.helper ? { kind: "main" } : undefined; }, openHelper: () => undefined,
  },
  imports: {
    chooseFile: () => changeVault({ importing: { kind: "reading" } }), dropped: () => changeVault({ importing: { kind: "reading" } }), start: () => changeVault({ importing: { kind: "writing", done: 0, total: 311 } }),
    reset: () => changeVault({ importing: { kind: "choose" } }), close: () => changeVault({ importing: { kind: "choose" } }),
  },
});

export const importReview = {
  fileName: "Chrome passwords.csv", read: 319, added: 308, unchanged: 4,
  updates: { count: 3, logins: [{ name: "GitHub", host: "github.com", username: "me@example.com" }, { name: "Figma", host: "www.figma.com", username: "me@example.com" }, { name: "Admin", host: "admin.example.com", username: "me" }] },
  skipped: { count: 204, logins: Array.from({ length: 200 }, (_, index) => ({ site: `http://old${index}.example/`, username: "me", reason: "notHTTPS" as const })) },
};
