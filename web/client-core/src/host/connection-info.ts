import { readFile } from "node:fs/promises";
import { z } from "zod";
import { connectionInfoPath } from "@src/connection-info-store";
import { isHostOfFolder } from "@src/host/lifetime";
import { usesPipes, type ProcessControlSeams } from "@src/platform/process-control";
import { PROTOCOL_VERSION } from "@src/protocol-base";

/** What this client needs from the Host's connection file. Read loosely, so a Host of another version can still be told apart from no Host. */
const HostEndpointSchema = z.object({
  protocolVersion: z.string().min(1),
  url: z.string().refine(isLoopbackSocketUrl, "the Host's address must be a loopback WebSocket"),
  token: z.string().min(1),
  pid: z.number().int().positive(),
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

/** Whether a pid is a running Host of this user. */
export type VerifyHost = (pid: number) => Promise<boolean>;

/**
 * A Host that died leaves its file, and a background Host keeps its token across restarts, so whoever took its port would be
 * handed a token that still opens the next Host. The process behind the recorded pid has to be a live Host this user may signal
 * (POSIX) or whose control pipe answers (Windows, where only this user can ask).
 *
 * This is not proof: the port may still belong to another process than the pid. That needs a challenge from the client before the
 * token is sent, which every client of the Host would have to learn (open design item).
 */
export async function isOwnLiveHost(supportDir: string, pid: number, seams: ProcessControlSeams = {}): Promise<boolean> {
  if (!usesPipes(seams)) {
    try {
      // Unlike `isPidAlive`: EPERM means another user's process.
      process.kill(pid, 0);
    } catch {
      return false;
    }
  }
  // Windows: asked under the control id and with the key that this folder recorded, as the Host itself asks (`host/lifetime.ts`).
  return await isHostOfFolder(supportDir, pid, seams);
}

export async function findHostEndpoint(supportDir: string, verify: VerifyHost = (pid) => isOwnLiveHost(supportDir, pid)): Promise<EndpointLookup> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(connectionInfoPath(supportDir), "utf8"));
  } catch (error) {
    return { kind: "missing", reason: (error as NodeJS.ErrnoException).code ?? "unreadable" };
  }
  const parsed = HostEndpointSchema.safeParse(raw);
  if (!parsed.success) return { kind: "missing", reason: parsed.error.issues[0]?.message ?? "invalid" };
  if (!(await verify(parsed.data.pid))) return { kind: "missing", reason: "the recorded Host is not running" };
  return { kind: parsed.data.protocolVersion === PROTOCOL_VERSION ? "found" : "otherProtocol", endpoint: parsed.data };
}
