/**
 * The Node version check both entry points run before they load anything else
 * (`index.ts` for the daemon, `host/index.ts` for the Host). The Swift launcher
 * recognises the `PICKY_UNSUPPORTED_NODE` stderr line and exit code 2, so the
 * format here is a contract with `PickyAgentDaemonLauncher`.
 *
 * Keep this module free of imports and of syntax newer than the minimum
 * version: it has to run on the Node it is about to reject.
 */
export const MINIMUM_SUPPORTED_NODE_VERSION = "22.19.0";
export const UNSUPPORTED_NODE_TOKEN = "PICKY_UNSUPPORTED_NODE";
export const UNSUPPORTED_NODE_EXIT_CODE = 2;

export function parseNodeVersion(version: string): number[] {
  return version
    .trim()
    .replace(/^[vV]/, "")
    .split(".")
    .map((part) => {
      const digits = part.match(/^\d+/)?.[0];
      return digits ? Number.parseInt(digits, 10) : 0;
    });
}

export function isNodeVersionAtLeast(candidate: string, required: string): boolean {
  const candidateParts = parseNodeVersion(candidate);
  const requiredParts = parseNodeVersion(required);
  const length = Math.max(candidateParts.length, requiredParts.length);
  for (let index = 0; index < length; index += 1) {
    const lhs = candidateParts[index] ?? 0;
    const rhs = requiredParts[index] ?? 0;
    if (lhs !== rhs) return lhs > rhs;
  }
  return true;
}

export function unsupportedNodeLine(currentVersion: string): string {
  return `${UNSUPPORTED_NODE_TOKEN}:${currentVersion}:required=${MINIMUM_SUPPORTED_NODE_VERSION}\n`;
}

interface NodeGuardEffects {
  version?: string;
  write?: (line: string) => void;
  exit?: (code: number) => void;
}

/** Writes the token line and exits with code 2 when the running Node is too old. */
export function assertSupportedNodeVersion(effects: NodeGuardEffects = {}): void {
  const version = effects.version ?? process.versions.node;
  if (isNodeVersionAtLeast(version, MINIMUM_SUPPORTED_NODE_VERSION)) return;
  (effects.write ?? ((line) => process.stderr.write(line)))(unsupportedNodeLine(version));
  (effects.exit ?? ((code) => process.exit(code)))(UNSUPPORTED_NODE_EXIT_CODE);
}
