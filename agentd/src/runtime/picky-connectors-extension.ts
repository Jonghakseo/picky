/**
 * Google tools for the main agent and for Pickles (docs/connectors.md).
 *
 * A tool exists only for a service the user allowed, and is checked again when it runs. The set is read when
 * the extension loads (every session start and every plugin reload) and again at the start of each turn, so a
 * newly connected service appears on the next turn; a disconnected one stops working at once and its tool
 * disappears on the next reload.
 *
 * Gmail tools ask the user before each call when the user turned that on in Hub (off by default). The question
 * goes through Picky's own `askUserQuestion` dialog, the one the main agent's overlay can show; a session without
 * any dialog surface is refused, never allowed. A lookup that fails refuses the call without contacting Google.
 */
import { defineTool, type ExtensionAPI, type ExtensionContext, type InlineExtension, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ConnectorsAccess } from "../features/connectors/access.js";
import { GoogleApi } from "../features/connectors/google-api.js";
import { GoogleAccessError } from "../features/connectors/google-account.js";
import { googleToolsForServices, type GoogleToolConfirmation, type GoogleToolSpec } from "../features/connectors/google-tools.js";
import type { GoogleService } from "../features/connectors/schema.js";
import { resolveAskUserQuestion } from "./extension-ui-bridge.js";

export const PICKY_CONNECTORS_EXTENSION_NAME = "picky-connectors";
/** A slow primary must not hold a session start for long; the tools then appear on the next turn. */
const GRANT_LOOKUP_TIMEOUT_MS = 5_000;

export interface PickyConnectorsExtensionOptions {
  fetch?: typeof fetch;
  /** Which of the allowed services' tools exist in this session. Default: all of them. */
  allow?: (tool: GoogleToolSpec) => boolean;
  /**
   * Nobody is there to answer (a Task worker): a call that would ask the user first is refused instead of asked, whatever dialog
   * surface the session seems to have.
   */
  unattended?: boolean;
}

export function createPickyConnectorsExtension(access: ConnectorsAccess, options: PickyConnectorsExtensionOptions = {}): InlineExtension {
  return {
    name: PICKY_CONNECTORS_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => registerGoogleTools(pi, access, options),
  };
}

export async function registerGoogleTools(pi: Pick<ExtensionAPI, "registerTool" | "on">, access: ConnectorsAccess, options: PickyConnectorsExtensionOptions = {}): Promise<void> {
  // Gmail comes through the user's own OAuth client, so its tools use Gmail's token; the rest use Workspace's.
  const apis = {
    workspace: new GoogleApi((request) => access.googleAccessToken(request), options.fetch),
    gmail: new GoogleApi((request) => access.googleAccessToken({ ...request, connector: "gmail" }), options.fetch),
  };
  const registered = new Set<string>();
  const sync = async (): Promise<void> => {
    const services = await withTimeout(access.grantedGoogleServices(), GRANT_LOOKUP_TIMEOUT_MS).catch((): GoogleService[] => []);
    for (const spec of googleToolsForServices(services)) {
      if (registered.has(spec.name) || options.allow?.(spec) === false) continue;
      registered.add(spec.name);
      pi.registerTool(toTool(spec, access, spec.service === "gmail" ? apis.gmail : apis.workspace, options.unattended === true));
    }
  };
  await sync();
  pi.on("before_agent_start", async () => { await sync(); return undefined; });
}

function toTool(spec: GoogleToolSpec, access: ConnectorsAccess, api: GoogleApi, unattended: boolean): ToolDefinition {
  return defineTool({
    name: spec.name,
    label: spec.label,
    description: spec.description,
    promptSnippet: spec.promptSnippet,
    parameters: spec.parameters,
    execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
      // A failed lookup is not an answer: it must not send the user to Hub to connect something that may be connected.
      let granted: GoogleService[];
      let confirmGmail: boolean;
      try {
        ({ grantedServices: granted, confirmGmail } = await access.googleAccess());
      } catch {
        throw new Error("Could not check the Google connection right now. Try again in a moment.");
      }
      if (!granted.includes(spec.service)) {
        throw new Error(spec.service === "gmail"
          ? "Gmail is not connected. The user can connect it on the Gmail card in Picky's Hub under Integrations."
          : `Google ${spec.service} is not connected. The user can connect it in Picky's Hub under Integrations.`);
      }
      // Only Gmail tools carry a confirmation. Whether to ask is the user's setting.
      const mustAsk = spec.confirmation && (spec.service !== "gmail" || confirmGmail);
      if (mustAsk && unattended) {
        throw new Error("The user asked Picky to confirm every Gmail action (Hub > Integrations, Gmail card), and nobody is here to confirm during this run. It was not run. Report this as a blocker: a scheduled job can read mail only while that confirmation is off.");
      }
      if (spec.confirmation && mustAsk && !(await askUserToAllow(ctx, spec.confirmation(params), signal))) {
        return { content: [{ type: "text" as const, text: "The user did not allow this action, so it was not run." }], details: { allowed: false } };
      }
      try {
        return { content: [{ type: "text" as const, text: await spec.run(params, api) }], details: { allowed: true } };
      } catch (error) {
        if (error instanceof GoogleAccessError && error.code === "needsReauth") {
          throw new Error(spec.service === "gmail"
            ? "The Gmail sign-in expired. The user needs to connect Gmail again on the Gmail card in Picky's Hub under Integrations."
            : "The Google sign-in expired. The user needs to connect Google again in Picky's Hub under Integrations.");
        }
        throw error;
      }
    },
  });
}

/** Fails closed: no dialog surface, a dismissed dialog, or any error means "not allowed". */
export async function askUserToAllow(ctx: Pick<ExtensionContext, "hasUI" | "ui">, request: GoogleToolConfirmation, signal?: AbortSignal): Promise<boolean> {
  if (!ctx.hasUI) return false;
  try {
    const ask = resolveAskUserQuestion(ctx.ui);
    if (ask) {
      const answer = await ask({
        title: request.title,
        description: request.message,
        presentation: request.presentation,
        questions: [{
          id: "allow", type: "radio", prompt: request.title, required: true, allowOther: false,
          options: [{ value: "allow", label: "Allow" }, { value: "deny", label: "Don't allow" }],
        }],
      }, { signal });
      if (typeof answer !== "object" || answer === null) return false;
      const value = (answer as Record<string, unknown>).allow;
      return (answer as Record<string, unknown>).cancelled !== true && (value === "allow" || (Array.isArray(value) && value.includes("allow")));
    }
    return (await ctx.ui.confirm(request.title, request.message, { signal })) === true;
  } catch {
    return false;
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    work.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}
