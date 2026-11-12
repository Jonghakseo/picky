import type { WebSocket } from "ws";
import { modelBundleForProvider } from "../../domain/model-bundles.js";
import { logAgentd } from "../../local-log.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { PiOAuthProviderId, PiOAuthPromptOption } from "./schema.js";

export type PiOAuthCommandType =
  | "getPiOAuthStatus"
  | "signInPiOAuth"
  | "signOutPiOAuth"
  | "switchPiOAuthAccount"
  | "renamePiOAuthAccount"
  | "answerPiOAuthPrompt"
  | "cancelPiOAuth"
  | "reloadPiAuthentication";

export interface PiOAuthStatusResult {
  configured: boolean;
  source?: string;
  label?: string;
  accounts?: { id: string; label?: string; name?: string; active: boolean }[];
  signIn?: { accountId: string; outcome: "added" | "refreshed" };
}

/** Login progress this slice renders. Other kinds are logged and not forwarded. */
export type PiOAuthNotification =
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string }
  | { type: "info" | "progress"; message: string };

/** A step the provider needs the user to answer. Mirrors the Pi SDK auth prompt. */
export type PiOAuthPrompt =
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: readonly PiOAuthPromptOption[] };

/**
 * The provider authentication work this slice delegates. Implemented by
 * `runtime/pi-oauth-service.ts`, which owns the Pi SDK credential store.
 */
export interface PiOAuthPort {
  status(providerId: string): Promise<PiOAuthStatusResult>;
  login(request: {
    requestId: string;
    providerId: string;
    accountId?: string;
    owner: object;
    onNotify(event: PiOAuthNotification): void;
    onPrompt(promptId: string, prompt: PiOAuthPrompt): void;
  }): Promise<PiOAuthStatusResult>;
  logout(providerId: string, accountId?: string): Promise<PiOAuthStatusResult>;
  switchAccount(providerId: string, accountId: string): Promise<PiOAuthStatusResult>;
  renameAccount(providerId: string, accountId: string, name: string): Promise<PiOAuthStatusResult>;
  answerPrompt(answer: { owner: object; requestId: string; promptId: string; value?: string; cancelled?: boolean }): void;
  cancel(owner: object, requestId: string): boolean;
}

export interface PiOAuthFeatureContext {
  socket: WebSocket;
  /** Throws on a child daemon, which has no OAuth coordinator. */
  requirePiOAuth: () => PiOAuthPort;
  /** Narrow supervisor port: refreshes credentials on live runtime handles. */
  reloadAuthentication: () => Promise<number>;
  /** Sets up a new user's models after their first account is connected. Absent on a child daemon. */
  firstAccount?: {
    /** No model is usable yet and nothing was ever asked: no main-agent message, no Pickle. */
    isNewUser(): Promise<boolean>;
    applyModelBundle(providerId: PiOAuthProviderId): Promise<void>;
  };
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function piOAuthCommandHandlers(ctx: PiOAuthFeatureContext): CommandHandlersFor<PiOAuthCommandType> {
  const sendStatus = (requestId: string, providerId: PiOAuthProviderId, status: PiOAuthStatusResult) => {
    ctx.send(ctx.socket, { type: "piOAuthStatus", requestId, providerId, ...status });
  };
  return {
    getPiOAuthStatus: async (command) => {
      sendStatus(command.id, command.providerId, await ctx.requirePiOAuth().status(command.providerId));
    },
    signInPiOAuth: async (command) => {
      // Read before the sign-in: it must reflect the accounts the user had, not the one being added.
      const isFirstAccount = ctx.firstAccount && modelBundleForProvider(command.providerId)
        ? await ctx.firstAccount.isNewUser().catch(() => false)
        : false;
      const status = await ctx.requirePiOAuth().login({
        requestId: command.id,
        providerId: command.providerId,
        accountId: command.accountId,
        owner: ctx.socket,
        onNotify: (event) => {
          if (event.type === "auth_url") {
            ctx.send(ctx.socket, {
              type: "piOAuthUrlRequested",
              requestId: command.id,
              providerId: command.providerId,
              url: event.url,
              instructions: event.instructions,
            });
          } else if (event.type === "device_code") {
            ctx.send(ctx.socket, {
              type: "piOAuthUrlRequested",
              requestId: command.id,
              providerId: command.providerId,
              url: event.verificationUri,
              userCode: event.userCode,
            });
          } else {
            logAgentd("pi oauth progress", { requestId: command.id, providerId: command.providerId, eventType: event.type });
          }
        },
        onPrompt: (promptId, prompt) => ctx.send(ctx.socket, {
          type: "piOAuthPromptRequested",
          requestId: command.id,
          providerId: command.providerId,
          promptId,
          promptType: prompt.type,
          message: prompt.message,
          ...("placeholder" in prompt && prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
          ...(prompt.type === "select" ? { options: [...prompt.options] } : {}),
        }),
      });
      if (isFirstAccount && status.configured) {
        await ctx.firstAccount?.applyModelBundle(command.providerId).catch((error: unknown) => {
          logAgentd("first account model bundle failed", { providerId: command.providerId, error: error instanceof Error ? error.message : String(error) });
        });
      }
      sendStatus(command.id, command.providerId, status);
    },
    signOutPiOAuth: async (command) => {
      sendStatus(command.id, command.providerId, await ctx.requirePiOAuth().logout(command.providerId, command.accountId));
    },
    switchPiOAuthAccount: async (command) => {
      sendStatus(command.id, command.providerId, await ctx.requirePiOAuth().switchAccount(command.providerId, command.accountId));
    },
    renamePiOAuthAccount: async (command) => {
      sendStatus(command.id, command.providerId, await ctx.requirePiOAuth().renameAccount(command.providerId, command.accountId, command.name));
    },
    answerPiOAuthPrompt: (command) => ctx.requirePiOAuth().answerPrompt({
      owner: ctx.socket,
      requestId: command.requestId,
      promptId: command.promptId,
      value: command.value,
      cancelled: command.cancelled,
    }),
    cancelPiOAuth: (command) => { ctx.requirePiOAuth().cancel(ctx.socket, command.requestId); },
    reloadPiAuthentication: async (command) => {
      const reloadedHandleCount = await ctx.reloadAuthentication();
      ctx.send(ctx.socket, { type: "piAuthenticationReloaded", requestId: command.id, reloadedHandleCount });
    },
  };
}
