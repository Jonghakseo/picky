/** What the Add and Edit forms take, before the Host sees it (`PickyVaultFormPolicy`). It checks again. */
import { t } from "../../i18n";
import { approvalOf, DEFAULT_APPROVAL, newItemApproval, type ApprovalChoice, type Subject } from "./choices";
import type { NewItem, VaultItem, VaultItemPatch } from "./types";

export const FORM_LIMITS = { name: 80, hosts: 10, username: 200, note: 200 } as const;
/** A shorter value turns up in ordinary words, so it is not looked for in the note. */
const LEAST_SEARCHED = 6;
type TokenTarget = Extract<VaultItem, { kind: "token" }>["target"];
export type Method = NonNullable<TokenTarget["methods"]>[number];
export const METHODS: readonly Method[] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

export const HEADER_PRESETS = {
  bearer: { header: "Authorization", prefix: "Bearer " },
  authorization: { header: "Authorization", prefix: "" },
  apiKey: { header: "X-API-Key", prefix: "" },
} as const;
export type HeaderPreset = keyof typeof HEADER_PRESETS | "custom";
const PRESETS = Object.keys(HEADER_PRESETS) as (keyof typeof HEADER_PRESETS)[];
export const presetOptions = (): { value: HeaderPreset; title: string }[] => [
  ...PRESETS.map((value) => ({ value, title: `${HEADER_PRESETS[value].header}: ${HEADER_PRESETS[value].prefix}${t("vault.field.tokenPlaceholder")}` })), { value: "custom", title: t("vault.field.attach.custom") },
];

export interface FormValues {
  kind: VaultItem["kind"];
  name: string;
  /** The token or the password; each keeps its text while the other kind is chosen. */
  token: string;
  password: string;
  username: string;
  hosts: string;
  preset: HeaderPreset;
  header: string;
  prefix: string;
  methods: readonly Method[];
  paths: string;
  subject: Subject;
  approval: ApprovalChoice;
  enabled: boolean;
  note: string;
}
/** A web login is the usual one. */
export const EMPTY_FORM: FormValues = { kind: "login", name: "", token: "", password: "", username: "", hosts: "", preset: "bearer", header: "", prefix: "", methods: [], paths: "", subject: "both", approval: DEFAULT_APPROVAL, enabled: true, note: "" };

export function formOf(item: VaultItem): FormValues {
  const form: FormValues = { ...EMPTY_FORM, kind: item.kind, name: item.name, hosts: item.target.hosts.join("\n"), subject: item.subject, approval: approvalOf(item), enabled: item.enabled, note: item.note ?? "" };
  if (item.kind === "login") return { ...form, username: item.target.username };
  const { header, prefix, methods = [], pathPrefixes = [] } = item.target;
  const preset = PRESETS.find((name) => HEADER_PRESETS[name].header.toLowerCase() === header.toLowerCase() && HEADER_PRESETS[name].prefix === prefix) ?? "custom";
  return { ...form, preset, header, prefix, methods, paths: pathPrefixes.join("\n") };
}

export type FormField = "name" | "value" | "username" | "note" | "hosts" | "header" | "prefix" | "paths";
/** The first thing to correct, and the field it is about. */
export class FormIssue extends Error {
  constructor(readonly field: FormField, key: string, ...args: (string | number)[]) { super(t(key, ...args)); }
}

const length = (text: string): number => [...new Intl.Segmenter().segment(text)].length;
const words = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);
const unique = <Value>(values: Value[]): Value[] => [...new Set(values)];

/** Labels of letters, digits and inner hyphens. No wildcard, port or path. */
export const isHostName = (text: string): boolean => text.length <= 253 && text.split(".").every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
/** The host of an entry; an `https` address that was pasted gives its own. */
function hostOf(entry: string): string | undefined {
  const text = entry.toLowerCase();
  if (!text.includes("://")) return isHostName(text) ? text : undefined;
  if (!text.startsWith("https://") || !URL.canParse(text)) return undefined;
  const { hostname, port } = new URL(text);
  return port === "" && !/^https:\/\/[^/?#]*:\d+/.test(text) && isHostName(hostname) ? hostname : undefined;
}
export function readHosts(text: string, kind: VaultItem["kind"]): string[] {
  const hosts = unique(words(text).map((entry) => {
    const host = hostOf(entry);
    if (host === undefined) throw new FormIssue("hosts", "vault.form.error.hostInvalid", entry);
    return host;
  }));
  // A token without a destination may go anywhere; a login belongs to a site.
  if (hosts.length === 0 && kind === "login") throw new FormIssue("hosts", "vault.form.error.hostsMissing");
  if (hosts.length > FORM_LIMITS.hosts) throw new FormIssue("hosts", "vault.form.error.hostsTooMany", FORM_LIMITS.hosts);
  // A login covers the subdomains of its sites, so `com` alone would cover far too much.
  const bare = kind === "login" ? hosts.find((host) => !host.includes(".")) : undefined;
  if (bare !== undefined) throw new FormIssue("hosts", "vault.form.error.hostNeedsDot", bare);
  return hosts;
}
export function readPaths(text: string): string[] {
  const paths = unique(words(text));
  const wrong = paths.find((path) => !path.startsWith("/"));
  if (wrong !== undefined) throw new FormIssue("paths", "vault.form.error.pathInvalid", wrong);
  return paths;
}
/** None or all of them is no limit. */
export const methodLimit = (chosen: readonly Method[]): Method[] | undefined => (chosen.length === 0 || chosen.length === METHODS.length ? undefined : METHODS.filter((method) => chosen.includes(method)));

function readAttachment({ preset, header, prefix }: FormValues): { header: string; prefix: string } {
  if (preset !== "custom") return HEADER_PRESETS[preset];
  const name = header.trim();
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(name)) throw new FormIssue("header", "vault.form.error.headerInvalid");
  if (/[\r\n]/.test(prefix)) throw new FormIssue("prefix", "vault.form.error.prefixInvalid");
  return { header: name, prefix };
}
function readTarget(values: FormValues): VaultItem["target"] {
  const hosts = readHosts(values.hosts, values.kind);
  if (values.kind === "login") {
    const username = values.username.trim();
    if (length(username) > FORM_LIMITS.username) throw new FormIssue("username", "vault.form.error.usernameTooLong", FORM_LIMITS.username);
    return { hosts, username };
  }
  const attachment = readAttachment(values);
  const [methods, pathPrefixes] = [methodLimit(values.methods), readPaths(values.paths)];
  return { hosts, ...attachment, ...(methods ? { methods } : {}), ...(pathPrefixes.length > 0 ? { pathPrefixes } : {}) };
}
function readName({ name }: FormValues): string {
  const text = name.trim();
  if (text === "") throw new FormIssue("name", "vault.form.error.nameMissing");
  if (length(text) > FORM_LIMITS.name) throw new FormIssue("name", "vault.form.error.nameTooLong", FORM_LIMITS.name);
  return text;
}
function readNote({ note }: FormValues): string {
  const text = note.normalize("NFC").trim();
  // The Host counts code points.
  if ([...text].length > FORM_LIMITS.note) throw new FormIssue("note", "vault.form.error.noteTooLong", FORM_LIMITS.note);
  return text;
}
const caught = <Value>(read: () => Value): Value | FormIssue => {
  try {
    return read();
  } catch (error) {
    if (error instanceof FormIssue) return error;
    throw error;
  }
};

/** Whether "Add" can be pressed. What is wrong with the text is said after the press. */
export const isFilled = ({ kind, name, token, password, hosts }: FormValues): boolean => name.trim() !== "" && (kind === "login" ? password !== "" && hosts.trim() !== "" : token.trim() !== "");

export const newItem = (values: FormValues): { item: NewItem; value: string } | FormIssue => caught(() => {
  const name = readName(values);
  const isLogin = values.kind === "login";
  const value = isLogin ? values.password : values.token;
  if (isLogin ? value === "" : value.trim() === "") throw new FormIssue("value", isLogin ? "vault.form.error.passwordMissing" : "vault.form.error.tokenMissing");
  const target = readTarget(values);
  const note = readNote(values);
  // Agents read the note: the one place a value must never be.
  if (length(value.trim()) >= LEAST_SEARCHED && note.includes(value.trim())) throw new FormIssue("note", "vault.form.error.noteHoldsValue");
  return { item: { kind: values.kind, name, target, subject: values.subject, enabled: values.enabled, ...newItemApproval(values.approval), ...(note ? { note } : {}) } as NewItem, value };
});

const same = (one: VaultItem["target"], other: VaultItem["target"]): boolean => {
  const fields = (target: VaultItem["target"]): string => JSON.stringify(Object.entries(target).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
  return fields(one) === fields(other);
};
/** Only what is different. An empty note takes the note away. */
export const editPatch = (values: FormValues, item: VaultItem): VaultItemPatch | FormIssue => caught(() => {
  const [name, target, note] = [readName(values), readTarget(values), readNote(values)];
  return { ...(name === item.name ? {} : { name }), ...(same(target, item.target) ? {} : { target }), ...(note === (item.note ?? "") ? {} : { note }) };
});
