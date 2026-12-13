import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { readDeviceCallerIdentity } from "./caller-context.js";
import { loadCliConnection } from "./connection-loader.js";
import { sendCommand } from "./ws-client.js";
import { DEVICE_CONTROL_APPROVAL_WAIT_MS, DEVICE_CONTROL_DEFAULT_DURATION_MS, DeviceControlRunInputSchema, type DeviceControlRunInput, type DeviceControlRunResult } from "../features/device-control/schema.js";

/** Exit codes of `picky device run` and `picky device snapshot` (docs/device-control-design.md section 8.6). */
export const DEVICE_EXIT = { completed: 0, stopped: 1, refused: 2, inputError: 64 } as const;

/** Raised for a request body the CLI will not send; the command exits 64. */
export class DeviceControlInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeviceControlInputError";
  }
}

/** Reads the `{ steps, limits? }` body of `picky device run`. Anything else in the body is dropped, a caller included. */
export function parseDeviceRunInput(text: string): DeviceControlRunInput {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (error) {
    throw new DeviceControlInputError(`The request is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = DeviceControlRunInputSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
  throw new DeviceControlInputError(`The request is not a valid device control run${where}: ${issue?.message ?? "unknown problem"}`);
}

/** The one-step body of `picky device snapshot`. */
export function snapshotRunInput(options: { app: string; window?: string; query?: string; max?: string; frames?: boolean }): DeviceControlRunInput {
  const app = options.app.trim();
  if (!app) throw new DeviceControlInputError("--app needs a bundle id, for example com.apple.TextEdit.");
  const window = options.window?.trim();
  const query = options.query?.trim();
  let max: number | undefined;
  if (options.max !== undefined) {
    max = Number(options.max);
    if (!Number.isInteger(max) || max < 1) throw new DeviceControlInputError("--max needs a whole number of rows, 1 or more.");
  }
  return {
    steps: [{
      op: "snapshot", app, ...(window ? { window } : {}), ...(query ? { query } : {}), ...(max !== undefined ? { max } : {}),
      ...(options.frames ? { frames: true } : {}),
    }],
  };
}

/** The one-step body of `picky device screenshot`. */
export function screenshotRunInput(options: { app: string; window?: string }): DeviceControlRunInput {
  const app = options.app.trim();
  if (!app) throw new DeviceControlInputError("--app needs a bundle id, for example com.apple.TextEdit.");
  const window = options.window?.trim();
  return { steps: [{ op: "screenshot", app, ...(window ? { window } : {}) }] };
}

/** How long the CLI waits: the run's own budget, the wait for a `confirm` answer, and a margin for the round trips. */
export function deviceRunTimeoutMs(input: DeviceControlRunInput): number {
  return (input.limits?.maxDurationMs ?? DEVICE_CONTROL_DEFAULT_DURATION_MS) + DEVICE_CONTROL_APPROVAL_WAIT_MS + 15_000;
}

export function deviceExitCode(result: DeviceControlRunResult): number {
  return DEVICE_EXIT[result.status];
}

/** One line per step, then the text of the last snapshot the run produced. */
export function formatDeviceRunResult(result: DeviceControlRunResult): string {
  const lines = result.steps.map((step) => {
    const parts = [`${step.index}`, step.op, step.effect];
    if (step.next && step.next !== "none") parts.push(`next=${step.next}`);
    if (step.detail) parts.push(step.detail.replace(/\s*\n\s*/g, " "));
    else if (step.value !== undefined) parts.push(`value=${JSON.stringify(step.value)}`);
    if (step.imagePath !== undefined) parts.push(`image=${step.imagePath}`);
    return parts.join("\t");
  });
  lines.push(`status=${result.status}`);
  const lastSnapshot = [...result.steps].reverse().find((step) => step.snapshot !== undefined)?.snapshot;
  if (lastSnapshot !== undefined) lines.push("", lastSnapshot.trimEnd());
  return `${lines.join("\n")}\n`;
}

export function formatDeviceStatus(appConnected: boolean): string {
  return [
    `app\t${appConnected ? "connected" : "not connected"}`,
    "engine\treported by the app during a run (try: picky device snapshot --app <bundle-id>)",
    "",
  ].join("\n");
}

/** The request body of `picky device run`, from exactly one of a file or standard input. Every problem is an input error. */
export async function loadDeviceRunInput(options: { file?: string; stdin?: boolean }): Promise<DeviceControlRunInput> {
  if (Boolean(options.file) === Boolean(options.stdin)) throw new DeviceControlInputError("Give the request with exactly one of --file <path> or --stdin.");
  let text: string;
  try {
    text = options.file ? await readFile(resolvePath(options.file), "utf8") : await readStdin();
  } catch (error) {
    throw new DeviceControlInputError(`Could not read the request: ${(error as Error).message}`);
  }
  return parseDeviceRunInput(text);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** Sends one run to the daemon and returns its result. Who is calling comes from the injected session context. */
export async function sendDeviceRun(input: DeviceControlRunInput, options?: { timeoutMs?: number }): Promise<DeviceControlRunResult> {
  const { callerContext, parentSessionId } = readDeviceCallerIdentity();
  const connection = await loadCliConnection();
  const event = await sendCommand(connection, {
    type: "runDeviceControl",
    request: input,
    ...(callerContext ? { callerContext } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  }, {
    timeoutMs: options?.timeoutMs ?? deviceRunTimeoutMs(input),
    matchEvent: (event, id) => event.type === "deviceControlResult" && event.commandId === id ? event : null,
  });
  return event.result;
}

/** Sends one run to the daemon, prints its result, and leaves the exit code for the process to end with. */
export async function executeDeviceRun(input: DeviceControlRunInput, asJson: boolean | undefined): Promise<void> {
  const result = await sendDeviceRun(input);
  process.stdout.write(asJson ? `${JSON.stringify(result, null, 2)}\n` : formatDeviceRunResult(result));
  process.exitCode = deviceExitCode(result);
}

export async function executeDeviceStatus(asJson: boolean | undefined): Promise<void> {
  const connection = await loadCliConnection();
  const event = await sendCommand(connection, { type: "getDeviceControlStatus" }, {
    timeoutMs: 12_000,
    matchEvent: (event, id) => event.type === "deviceControlStatus" && event.commandId === id ? event : null,
  });
  process.stdout.write(asJson ? `${JSON.stringify({ appConnected: event.appConnected })}\n` : formatDeviceStatus(event.appConnected));
  process.exitCode = event.appConnected ? DEVICE_EXIT.completed : DEVICE_EXIT.refused;
}
