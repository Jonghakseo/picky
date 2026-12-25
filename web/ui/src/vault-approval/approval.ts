/**
 * What the desktop's card says when an agent asks to use a Vault item (`PickyVaultApprovalPresentation`): a token on a request or in a
 * command, a login typed into a page, or a one-time code registered from a page. The phone's card is the room's plain question; this
 * one is drawn where the user sits, so it offers every choice the daemon did.
 */
import type { PickyExtensionUiRequest } from "@src/protocol";
import { currentLocale, t } from "../i18n";

type Params = Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"];
type Option = NonNullable<NonNullable<PickyExtensionUiRequest["questions"]>[number]["options"]>[number];
export type Scope = Params["scopes"][number];
type Route = "http" | NonNullable<Params["route"]>;

const SCOPES: readonly Scope[] = ["once", "session", "always"];
const TITLES: Record<Route, string> = { http: "vault.approval.card.title", browser: "vault.approval.browser.title", otpEnroll: "vault.approval.enroll.title", command: "vault.approval.command.title" };

export interface Approval {
  title: string;
  detail: string;
  /** What is offered, the shortest first; never empty. */
  scopes: Array<{ scope: Scope } & Pick<Option, "label" | "description">>;
  /** "This time" as the only choice needs no row: the buttons say it all. */
  showsScopes: boolean;
  allow: string;
  /** When silence denies, in milliseconds; absent when the question waits as long as it takes. */
  deadline?: number;
}

/** The card's text is inline Markdown, and a name or an address with `*` or `_` in it must stay as it was typed. */
const escaped = (text: string): string => text.replace(/[\\`*_{}[\]()#+!<>~|]/g, "\\$&");

/** Who asks, as the end of a key and the words before the target. The main agent goes by its role: Korean cannot pick a particle for its name. */
function asker({ requesterKind, requesterLabel, requesterTask }: Params, knowsTasks: boolean): { key: string; words: string[] } {
  const label = requesterLabel?.trim();
  if (requesterKind === "pickle") return label ? { key: "pickle", words: [escaped(label)] } : { key: "pickleUnnamed", words: [] };
  const task = requesterTask?.trim();
  return task && knowsTasks ? { key: "task", words: [escaped(task)] } : { key: "main", words: [] };
}

function typed(secrets: Params["secrets"] = []): string {
  const [password, otp] = [secrets.includes("password"), secrets.includes("otp")];
  return password && otp ? t("vault.approval.browser.what.passwordAndOtp") : password ? t("vault.approval.browser.what.password") : otp ? t("vault.approval.browser.what.otp") : t("vault.approval.browser.what.username");
}

/** Every key is written out: the build finds the sentences it has to ship by reading them here. */
const DETAILS: Record<Route, Record<string, string>> = {
  http: { main: "vault.approval.card.detail.main", task: "vault.approval.card.detail.task", pickle: "vault.approval.card.detail.pickle", pickleUnnamed: "vault.approval.card.detail.pickleUnnamed" },
  command: { main: "vault.approval.command.detail.main", task: "vault.approval.command.detail.task", pickle: "vault.approval.command.detail.pickle", pickleUnnamed: "vault.approval.command.detail.pickleUnnamed" },
  browser: { main: "vault.approval.browser.detail.main", pickle: "vault.approval.browser.detail.pickle", pickleUnnamed: "vault.approval.browser.detail.pickleUnnamed" },
  otpEnroll: { main: "vault.approval.enroll.detail.main", pickle: "vault.approval.enroll.detail.pickle", pickleUnnamed: "vault.approval.enroll.detail.pickleUnnamed" },
};
function detailOf(params: Params, route: Route): string {
  const { key, words } = asker(params, "task" in DETAILS[route]);
  const detail = t(DETAILS[route][key]!, ...words, escaped(params.target), ...(route === "browser" ? [typed(params.secrets)] : []));
  return route === "otpEnroll" ? `${detail}\n\n${t("vault.approval.enroll.warning")}` : detail;
}

/** What "always" changes: every secret this use types, or the token, is used without a question from then on. */
function alwaysDetail(route: Route, secrets: Params["secrets"] = []): string {
  if (route !== "browser") return t("vault.approval.scope.always.detail");
  if (!secrets.includes("otp")) return t("vault.approval.scope.always.detail.password");
  return secrets.includes("password") ? t("vault.approval.scope.always.detail.passwordAndOtp") : t("vault.approval.scope.always.detail.otp");
}

/** Undefined for another question, and for a use this build does not know: then the daemon's own text stands. */
export function approvalOf({ presentation, createdAt }: Pick<PickyExtensionUiRequest, "presentation" | "createdAt">): Approval | undefined {
  if (presentation?.code !== "vaultUseApproval") return undefined;
  const { params } = presentation;
  const route: Route = params.route ?? "http";
  if (!Object.hasOwn(TITLES, route)) return undefined;
  const offered = SCOPES.filter((scope) => params.scopes.includes(scope));
  const words: Record<Scope, Pick<Option, "label" | "description">> = {
    once: { label: t("vault.approval.scope.once") }, session: { label: t("vault.approval.scope.session"), description: t("vault.approval.scope.session.detail") },
    always: { label: t("vault.approval.scope.always"), description: alwaysDetail(route, params.secrets) },
  };
  const scopes = offered.length > 0 ? offered : ["once" as const];
  return {
    title: t(TITLES[route], escaped(params.item)), detail: detailOf(params, route), scopes: scopes.map((scope) => ({ scope, ...words[scope] })), showsScopes: scopes.join() !== "once",
    allow: route === "otpEnroll" ? t("vault.approval.enroll.allow") : t("vault.approval.allow"),
    ...(params.timeoutSeconds === undefined ? {} : { deadline: Date.parse(createdAt) + params.timeoutSeconds * 1_000 }),
  };
}

/** Whole seconds, rounded up; 0 when the time is over. */
export const secondsUntil = (deadline: number, now: number): number => Math.max(0, Math.ceil((deadline - now) / 1_000));
export const deadlineText = (seconds: number): string => t(seconds === 1 && currentLocale() === "en" ? "vault.approval.deadline.one" : "vault.approval.deadline.other", seconds);

/** An answered approval in the same words, for the room's locked form. */
export function answeredApproval(request: PickyExtensionUiRequest): PickyExtensionUiRequest {
  const approval = approvalOf(request);
  if (!approval) return request;
  const { title, detail, scopes } = approval;
  const questions = request.questions?.map((question) => ({ ...question, prompt: title, options: scopes.map(({ scope, label, description }) => ({ value: scope, label, ...(description === undefined ? {} : { description }) })) }));
  return { ...request, title, description: detail, ...(questions ? { questions } : {}) };
}
