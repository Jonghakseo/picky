/** The MCP servers' state (`PickyHubMcpServersViewModel`). The daemon announces every change of `mcp.json`, so a change here needs no refresh of its own. */
import { signal, type ReadonlySignal } from "@preact/signals";
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import { failureText, settled, type Failure, type Result } from "../../plugins/shared/result";
import type { McpProposal, McpScope, McpServer } from "./mcp";
import type { NamedEntry } from "./mcp-draft";

export type McpErrorCode = "duplicate" | "invalid" | "notFound" | "cancelled";
type Answer<Value = void> = Promise<Result<Value, McpErrorCode>>;
export interface McpListing {
  /** Set once `mcp.json` exists. */
  configPath?: string;
  servers: readonly McpServer[];
  configErrors: readonly string[];
  proposals?: readonly McpProposal[];
}

export interface McpPort {
  /** Starts every enabled server, so it can take two minutes. */
  list(): Answer<McpListing>;
  add(server: NamedEntry, scope: McpScope): Answer;
  update(name: string, change: { enabled?: boolean; pickyScope?: McpScope; configJson?: string }): Answer;
  remove(name: string): Answer;
  /** Answers when the browser sign-in ends. */
  signIn(name: string): Answer;
  cancelSignIn(name: string): void;
  signOut(name: string): Answer;
  /** Saves and connects; the daemon puts the old entry back when that fails. */
  apply(proposal: string, secrets: Readonly<Record<string, string>>, scope: McpScope): Answer<{ name: string; needsSignIn: boolean; toolCount: number }>;
  dismiss(proposal: string): Answer;
  /** An ordinary message in the main conversation. Rejects with words for the user. Absent when nobody can be asked. */
  ask?(message: string): Promise<void>;
  /** `mcp.json` in the user's editor. */
  openFile(path: string): void;
}

export type AgentRequest = { kind: "add"; text: string } | { kind: "edit"; server: string; text: string } | { kind: "fix"; server: string; error: string };
export const requestMessage = (request: AgentRequest): string => (request.kind === "add" ? t("hub.mcp.ask.message.add", request.text) : request.kind === "edit" ? t("hub.mcp.ask.message.edit", request.server, request.text) : t("hub.mcp.ask.message.fix", request.server, request.error));

export type ApplyOutcome =
  | { kind: "connected"; name: string; toolCount: number }
  /** Saved, but the sign-in did not end well. Without a message the user cancelled it. */
  | { kind: "needsSignIn"; name: string; message?: string }
  | { kind: "failed"; message: string };

export interface McpState {
  servers: readonly McpServer[];
  configErrors: readonly string[];
  configPath?: string;
  isLoading: boolean;
  hasLoaded: boolean;
  loadError?: string;
  busy: readonly string[];
  signingIn?: string;
  feedback?: { text: string; isError: boolean };
  /** Oldest first. */
  proposals: readonly McpProposal[];
  /** When the main agent was asked, until its proposal comes. */
  waitingSince?: number;
}

export interface McpModel {
  state: ReadonlySignal<McpState>;
  port: McpPort;
  canAsk: boolean;
  open(): void;
  refresh(): Promise<void>;
  changed(): void;
  receiveProposals(proposals: readonly McpProposal[]): void;
  /** These three give what went wrong, for the dialog that asked. */
  add(servers: readonly NamedEntry[], scope: McpScope): Promise<string | undefined>;
  save(server: McpServer, configJson: string, scope: McpScope): Promise<string | undefined>;
  ask(request: AgentRequest): Promise<string | undefined>;
  stopWaiting(): void;
  setEnabled(server: McpServer, isOn: boolean): Promise<void>;
  setScope(server: McpServer, scope: McpScope): Promise<void>;
  remove(server: McpServer): Promise<void>;
  signIn(name: string): Promise<void>;
  cancelSignIn(name: string): void;
  signOut(name: string): Promise<void>;
  apply(proposal: McpProposal, secrets: Readonly<Record<string, string>>, scope: McpScope): Promise<ApplyOutcome>;
  signInAgain(name: string): Promise<ApplyOutcome>;
  dismiss(proposal: McpProposal): Promise<void>;
}

const at = ({ createdAt }: McpProposal): number => Date.parse(createdAt);
/** The newest one made since then, for that server when one is named. */
export const proposalSince = (proposals: readonly McpProposal[], since: number, server?: string): McpProposal | undefined => proposals.filter((proposal) => at(proposal) >= since && (server === undefined || proposal.name === server)).sort((one, other) => at(other) - at(one))[0];
/** The agent usually answers in a minute or two. */
export const isLate = (since: number, now: number): boolean => now - since >= hubTokens.mcpServers.waitingStatus.lateAfter;

const isCancelled = (failure: Failure<McpErrorCode>): boolean => failure.kind === "rejected" && failure.code === "cancelled";

export function createMcp(port: McpPort, now: () => number = Date.now): McpModel {
  const state = signal<McpState>({ servers: [], configErrors: [], isLoading: false, hasLoaded: false, busy: [], proposals: [] });
  const set = (part: Partial<McpState>): void => { state.value = { ...state.peek(), ...part }; };
  let turn = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  /** A success goes by itself, since the row shows the result; an error stays until the next action. */
  const show = (feedback?: McpState["feedback"]): void => {
    clearTimeout(expiry);
    set({ feedback });
    if (feedback && !feedback.isError) expiry = setTimeout(() => set({ feedback: undefined }), hubTokens.mcpServers.successFeedbackLifetime);
  };
  const succeed = (text: string): void => show({ text, isError: false });
  const fail = (text: string): void => show({ text, isError: true });

  const refresh = async (): Promise<void> => {
    const own = ++turn;
    set({ isLoading: true, loadError: undefined });
    const result = await settled(port.list());
    if (own !== turn) return;
    if (!result.ok) return set({ isLoading: false, hasLoaded: true, loadError: failureText(result.failure) });
    const { servers, configErrors, configPath, proposals } = result.value;
    set({ isLoading: false, hasLoaded: true, servers, configErrors, configPath });
    if (proposals) receiveProposals(proposals);
  };
  function receiveProposals(proposals: readonly McpProposal[]): void {
    const { waitingSince } = state.peek();
    set({ proposals: [...proposals].sort((one, other) => at(one) - at(other)), ...(waitingSince !== undefined && proposalSince(proposals, waitingSince) ? { waitingSince: undefined } : {}) });
  }
  const busyWith = async <Value>(name: string, work: () => Promise<Value>): Promise<Value> => {
    set({ busy: [...state.peek().busy, name] });
    try {
      return await work();
    } finally {
      set({ busy: state.peek().busy.filter((other) => other !== name) });
    }
  };
  const change = async (name: string, request: () => Answer, onDone: () => void = () => undefined): Promise<void> => {
    show();
    const result = await busyWith(name, () => settled(request()));
    if (result.ok) onDone();
    else fail(t("hub.mcp.error.operation", name, failureText(result.failure)));
  };
  const signInWith = async (name: string): Promise<Result<void, McpErrorCode>> => {
    set({ signingIn: name });
    const result = await settled(port.signIn(name));
    set({ signingIn: undefined });
    return result;
  };
  const finishSignIn = async (name: string): Promise<ApplyOutcome> => {
    const result = await signInWith(name);
    await refresh();
    if (!result.ok) return { kind: "needsSignIn", name, ...(isCancelled(result.failure) ? {} : { message: failureText(result.failure) }) };
    return { kind: "connected", name, toolCount: state.peek().servers.find((server) => server.name === name)?.tools.length ?? 0 };
  };

  return {
    state, port, refresh, receiveProposals, canAsk: port.ask !== undefined,
    open: () => { const { hasLoaded, isLoading } = state.peek(); if (!hasLoaded && !isLoading) void refresh(); },
    changed: () => { if (state.peek().hasLoaded) void refresh(); },
    async add(servers, scope) {
      for (const server of servers) {
        const result = await settled(port.add(server, scope));
        if (result.ok) continue;
        const { failure } = result;
        if (failure.kind !== "rejected") return failureText(failure);
        return failure.code === "duplicate" ? t("hub.mcp.add.error.duplicate", server.name) : t("hub.mcp.add.error.invalid", server.name, failure.detail);
      }
      return undefined;
    },
    async save({ name }, configJson, pickyScope) {
      const result = await busyWith(name, () => settled(port.update(name, { configJson, pickyScope })));
      if (!result.ok) return result.failure.kind === "rejected" ? t("hub.mcp.add.error.invalid", name, result.failure.detail) : failureText(result.failure);
      succeed(t("hub.mcp.feedback.saved", name));
      return undefined;
    },
    async ask(request) {
      if (!port.ask) return t("hub.mcp.ask.error.unavailable");
      const since = now();
      try {
        await port.ask(requestMessage(request));
      } catch (cause) {
        return t("hub.mcp.ask.error.send", (cause instanceof Error && cause.message) || t("hub.mcp.ask.error.unavailable"));
      }
      // The proposal may have been quicker than the answer to the message.
      if (!proposalSince(state.peek().proposals, since)) set({ waitingSince: since });
      return undefined;
    },
    stopWaiting: () => set({ waitingSince: undefined }),
    async setEnabled({ name, enabled }, isOn) { if (enabled !== isOn) await change(name, () => port.update(name, { enabled: isOn })); },
    async setScope({ name, pickyScope }, scope) {
      if (pickyScope !== scope) await change(name, () => port.update(name, { pickyScope: scope }), () => set({ servers: state.peek().servers.map((server) => (server.name === name ? { ...server, pickyScope: scope } : server)) }));
    },
    remove: ({ name }) => change(name, () => port.remove(name), () => {
      set({ servers: state.peek().servers.filter((server) => server.name !== name) });
      succeed(t("hub.mcp.feedback.removed", name));
    }),
    async signIn(name) {
      show();
      const result = await busyWith(name, () => signInWith(name));
      if (result.ok) succeed(t("hub.mcp.feedback.signedIn", name));
      else if (!isCancelled(result.failure)) fail(t("hub.mcp.error.signIn", name, failureText(result.failure)));
      await refresh();
    },
    cancelSignIn: (name) => { if (state.peek().signingIn === name) port.cancelSignIn(name); },
    async signOut(name) {
      await change(name, () => port.signOut(name), () => succeed(t("hub.mcp.feedback.signedOut", name)));
      await refresh();
    },
    apply: (proposal, secrets, scope) => busyWith(proposal.name, async () => {
      const typed = Object.fromEntries(Object.entries(secrets).filter(([, value]) => value.trim() !== ""));
      const result = await settled(port.apply(proposal.id, typed, scope));
      if (!result.ok) return { kind: "failed", message: failureText(result.failure) };
      const { name, needsSignIn, toolCount } = result.value;
      return needsSignIn ? finishSignIn(name) : { kind: "connected", name, toolCount };
    }),
    signInAgain: (name) => busyWith(name, () => finishSignIn(name)),
    async dismiss({ id, name }) {
      const result = await settled(port.dismiss(id));
      if (!result.ok) fail(t("hub.mcp.error.operation", name, failureText(result.failure)));
    },
  };
}
