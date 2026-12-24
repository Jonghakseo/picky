import { readFile } from "node:fs/promises";
import { z } from "zod";
import { connectionInfoPath } from "@src/connection-info-store";
import { PROTOCOL_VERSION } from "@src/protocol-base";

/** What this client needs from the Host's connection file. Read loosely, so a Host of another version can still be told apart from no Host. */
const HostEndpointSchema = z.object({
  protocolVersion: z.string().min(1),
  url: z.string().refine(isLoopbackSocketUrl, "the Host's address must be a loopback WebSocket"),
  token: z.string().min(1),
  hostBuildId: z.string().optional(),
  hostRunId: z.string().optional(),
  hostLifetime: z.enum(["app", "background"]).optional(),
});
export type HostEndpoint = z.infer<typeof HostEndpointSchema>;

export type EndpointLookup =
  | { kind: "found"; endpoint: HostEndpoint }
  | { kind: "missing"; reason: string }
  /** `endpoint` is given because the lifecycle commands work across versions. */
  | { kind: "otherProtocol"; endpoint: HostEndpoint };

/** The token is a full local credential: it goes to this computer only, whatever the file says. */
function isLoopbackSocketUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
}

export async function findHostEndpoint(supportDir: string): Promise<EndpointLookup> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(connectionInfoPath(supportDir), "utf8"));
  } catch (error) {
    return { kind: "missing", reason: (error as NodeJS.ErrnoException).code ?? "unreadable" };
  }
  const parsed = HostEndpointSchema.safeParse(raw);
  if (!parsed.success) return { kind: "missing", reason: parsed.error.issues[0]?.message ?? "invalid" };
  return { kind: parsed.data.protocolVersion === PROTOCOL_VERSION ? "found" : "otherProtocol", endpoint: parsed.data };
}
