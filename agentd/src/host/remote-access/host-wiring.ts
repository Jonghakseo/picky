/**
 * How a background Host runs remote access: the gateway entry next to the Host's own module, the environment it gets,
 * and the keep-awake holder. Kept out of `host/main.ts` so the Host's composition stays one line.
 */
import type { LogField } from "../../local-log.js";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostRemoteAccessStatePath } from "../../remote/host-remote-access.js";
import { readControlKey } from "../../platform/control-key.js";
import type { HostRemoteControl } from "./control.js";
import { HostRemoteAccess, type HostRemoteAccessOptions } from "./supervisor.js";

/** What the Host keeps of remote access: a way to stop it with everything it started. */
export interface HostRemoteAccessHandle {
  stop: () => Promise<void>;
}

/** Read by the gateway (`gateway/config.ts`): the Host it links to without the app, and the file it reads the public address from. */
export const GATEWAY_HOST_URL_ENV = "PICKY_GATEWAY_HOST_URL";
export const GATEWAY_HOST_TOKEN_ENV = "PICKY_GATEWAY_HOST_TOKEN";
export const GATEWAY_HOST_STATE_FILE_ENV = "PICKY_GATEWAY_HOST_STATE_FILE";

/** Daemon-only values the gateway must not inherit from the Host's environment. */
const GATEWAY_REMOVED_KEYS = ["PICKY_AGENTD_TOKEN", "PICKY_AGENTD_MODE", "PICKY_AGENTD_PORT", "PICKY_HOST_PORT", "PICKY_AGENTD_SESSION_ID", "PICKY_AGENTD_SESSION_CWD"] as const;

export interface HostRemoteAccessWiring {
  appSupportDir: string;
  /** The Host's session endpoint, `ws://127.0.0.1:<port>`. */
  hostUrl: string;
  hostToken: string;
  env: NodeJS.ProcessEnv;
  /** Remote access wants the Mac kept awake (the user's switch, with the gateway up): the Host's `KeepAwake` counts it. */
  keepAwake: (wanted: boolean) => void;
  /** The gateway process belongs in the Host's registry (Windows). */
  recordGateway?: HostRemoteAccessOptions["recordGateway"];
  log: (event: string, fields?: Record<string, LogField>) => void;
  /** Set in a Host that drives remote access itself (`control-wiring.ts`); without it the Mac app does. */
  control?: HostRemoteControl;
  /** Where the gateway entry is; tests point it elsewhere. Defaults to `gateway/main.{js,ts}` beside the Host. */
  gatewayEntry?: string;
}

export function gatewayEnvironment(wiring: Pick<HostRemoteAccessWiring, "appSupportDir" | "hostUrl" | "hostToken" | "env">, hostPid: number, webRoot?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...wiring.env };
  for (const key of GATEWAY_REMOVED_KEYS) delete env[key];
  env.PICKY_APP_SUPPORT_DIR = wiring.appSupportDir;
  // The gateway exits with the Host that started it; the next Host starts its own.
  env.PICKY_AGENTD_PARENT_PID = String(hostPid);
  env[GATEWAY_HOST_URL_ENV] = wiring.hostUrl;
  env[GATEWAY_HOST_TOKEN_ENV] = wiring.hostToken;
  env[GATEWAY_HOST_STATE_FILE_ENV] = hostRemoteAccessStatePath(wiring.appSupportDir);
  if (webRoot) env.PICKY_GATEWAY_WEB_ROOT = webRoot;
  return env;
}

export function startHostRemoteAccess(wiring: HostRemoteAccessWiring): HostRemoteAccessHandle {
  const here = fileURLToPath(import.meta.url);
  const extension = extname(here);
  // `dist/host/remote-access/host-wiring.js` -> `dist/gateway/main.js`; under tsx, `src/gateway/main.ts`.
  const entry = wiring.gatewayEntry ?? join(dirname(here), "..", "..", "gateway", `main${extension}`);
  // From source the PWA is only built into `dist/web`; the compiled gateway finds its sibling `dist/web` itself.
  const webRoot = extension === ".ts" ? join(dirname(here), "..", "..", "..", "dist", "web") : undefined;
  const remote = new HostRemoteAccess({
    appSupportDir: wiring.appSupportDir,
    hostPid: process.pid,
    gateway: {
      command: process.execPath,
      // The Host's own Node flags (tsx's loader in development) run the gateway the same way.
      args: [...process.execArgv, entry],
      env: gatewayEnvironment(wiring, process.pid, webRoot),
      cwd: dirname(dirname(entry)),
      controlKey: () => readControlKey(wiring.appSupportDir),
    },
    keepAwake: wiring.keepAwake,
    ...(wiring.control ? { onState: (state) => wiring.control?.processesChanged(state) } : {}),
    ...(wiring.recordGateway ? { recordGateway: wiring.recordGateway } : {}),
    log: wiring.log,
  });
  wiring.control?.start(remote);
  remote.start();
  return {
    stop: () => {
      wiring.control?.stop();
      return remote.stop();
    },
  };
}
