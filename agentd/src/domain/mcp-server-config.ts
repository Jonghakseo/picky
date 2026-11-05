/**
 * Pure rules for showing and editing one `mcp.json` server entry without exposing its secrets.
 *
 * The Hub's edit form and the main agent's `manage_mcp_servers` tool both see an entry whose
 * secret-looking `env` and `headers` values are replaced by {@link MCP_SECRET_MASK}. When an edited
 * entry comes back, a value still equal to the mask keeps what the file had at the same place.
 */

export const MCP_SECRET_MASK = "••••••••";

/** Keys whose values hold credentials. `GITHUB_TOOLSETS` stays visible; `GITHUB_TOKEN` does not. */
const SECRET_KEY = /token|secret|passw|api[-_]?key|apikey|auth|credential|cookie|session|private[-_]?key|access[-_]?key/i;

export type McpSecretSection = "env" | "headers";

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A copy of the entry with every secret-looking `env`/`headers` value masked. */
export function maskMcpServerConfig(config: Record<string, unknown>): Record<string, unknown> {
  const masked: Record<string, unknown> = { ...config };
  for (const section of ["env", "headers"] as const) {
    const values = config[section];
    if (!isRecord(values)) continue;
    masked[section] = Object.fromEntries(Object.entries(values).map(([key, value]) => [
      key,
      typeof value === "string" && value.length > 0 && isSecretKey(key) ? MCP_SECRET_MASK : value,
    ]));
  }
  return masked;
}

/**
 * Puts the file's value back wherever the edited entry still holds the mask. A masked key the file
 * does not have is dropped, so the mask itself is never written as a credential.
 */
export function restoreMaskedValues(next: Record<string, unknown>, current: Record<string, unknown> | undefined): Record<string, unknown> {
  const restored: Record<string, unknown> = { ...next };
  for (const section of ["env", "headers"] as const) {
    const values = next[section];
    if (!isRecord(values)) continue;
    const previous = current && isRecord(current[section]) ? current[section] : {};
    const merged: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      if (value !== MCP_SECRET_MASK) merged[key] = value;
      else if (typeof previous[key] === "string") merged[key] = previous[key];
    }
    restored[section] = merged;
  }
  return restored;
}

/** `env.GITHUB_TOKEN` or `headers.Authorization`: where a proposal needs a value from the user. */
export interface McpSecretSlot {
  section: McpSecretSection;
  key: string;
}

export function parseSecretPath(path: string): McpSecretSlot | undefined {
  const match = /^(env|headers)\.(.+)$/.exec(path.trim());
  if (!match) return undefined;
  return { section: match[1] as McpSecretSection, key: match[2]! };
}

/**
 * Fills the user's secret values into the entry. `template` keeps the agent's text around the
 * placeholder, so `Bearer {secret}` becomes `Bearer <value>`. Empty values are left out, so an
 * update keeps the file's value through the mask.
 */
export function fillSecretValues(
  config: Record<string, unknown>,
  slots: readonly (McpSecretSlot & { template?: string })[],
  values: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const filled: Record<string, unknown> = { ...config };
  for (const slot of slots) {
    const value = values[`${slot.section}.${slot.key}`]?.trim();
    const section = isRecord(filled[slot.section]) ? { ...(filled[slot.section] as Record<string, unknown>) } : {};
    if (value) {
      section[slot.key] = slot.template?.includes("{secret}") ? slot.template.replace("{secret}", value) : value;
    } else {
      section[slot.key] = MCP_SECRET_MASK;
    }
    filled[slot.section] = section;
  }
  return filled;
}
