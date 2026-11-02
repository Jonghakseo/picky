import type { GhAuthReading } from "./gh-auth-policy.js";
import type { GhTool } from "./gh-locator.js";
import { compareGhVersions } from "./gh-version.js";
import type { GithubConnectorState } from "./protocol.js";

/**
 * The card's state from what the Host knows (docs/github-connector-plan.md 4). Pure: the service gathers the facts, this picks the
 * one thing the card shows, so the order of precedence is in one place.
 */
export interface ConnectorFacts {
  /** The first look at `gh` has finished. */
  checked: boolean;
  tool: GhTool | undefined;
  auth: GhAuthReading | undefined;
  installing: boolean;
  installFailed: boolean;
  signingIn: boolean;
}

export function deriveConnectorState(facts: ConnectorFacts): GithubConnectorState {
  if (facts.installing) return "installing";
  if (facts.signingIn) return "signingIn";
  if (!facts.checked) return "checking";
  if (!facts.tool) return facts.installFailed ? "installFailed" : "notInstalled";
  switch (facts.auth?.kind) {
    case "connected": return "connected";
    case "missingScopes": return "missingScopes";
    case "failed": return "statusFailed";
    case "signedOut": return "signedOut";
    case undefined: return "checking";
  }
}

/** The copy Picky downloaded is older than the pinned version: it is replaced the next time the card looks (plan 4.2). */
export function pickyCopyNeedsUpdate(tool: GhTool | undefined, pinnedVersion: string): boolean {
  return tool?.source === "picky" && tool.version !== undefined && compareGhVersions(tool.version, pinnedVersion) < 0;
}

/** Whether the install button may run: nothing found, or only Picky's own (older) copy. A `gh` the user installed is never replaced. */
export function mayInstall(tool: GhTool | undefined): boolean {
  return tool === undefined || tool.source === "picky";
}
