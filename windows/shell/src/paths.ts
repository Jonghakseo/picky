/** Where the installed app keeps what it runs, and where the user's files are. */
import { join } from "node:path";
import { defaultPickyAppSupportDir } from "@src/platform/app-support-dir";

/** `resources\runtime` of the installed app, put together by package.mjs. `PICKY_SHELL_RUNTIME` names another one, for development. */
export interface Runtime {
  /** The Node client-core, the Host and the daemons run on, with its npm beside it (agentd/src/platform/bundled-npm.ts). */
  node: string;
  clientCore: string;
  pages: string;
  agentd: string;
  /** `picky-native.exe` (windows/native). client-core goes without a voice when it is not there. */
  helper: string;
}

export function runtimeAt(folder: string): Runtime {
  return { node: join(folder, "node", "node.exe"), clientCore: join(folder, "client-core", "main.mjs"), pages: join(folder, "pages"), agentd: join(folder, "agentd"), helper: join(folder, "native", "picky-native.exe") };
}

export interface UserFolders {
  support: string;
  logs: string;
  crashes: string;
  /** Chromium's own files. The single-instance lock lives there too, so each support folder has a Picky of its own. */
  profile: string;
  state: string;
}

export function userFolders(environment: NodeJS.ProcessEnv): UserFolders {
  const support = environment.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir({ env: environment });
  return { support, logs: join(support, "Logs"), crashes: join(support, "Logs", "Crashes"), profile: join(support, "Shell"), state: join(support, "Client", "shell.json") };
}

/** The shell's environment without what steers Electron's own Node. */
export function coreEnvironment(environment: NodeJS.ProcessEnv, support: string, helper: { program: string; shellPipe: string } | undefined): NodeJS.ProcessEnv {
  const kept = Object.entries(environment).filter(([name]) => !/^(ELECTRON_|NODE_OPTIONS$|PICKY_SHELL_|PICKY_NATIVE_)/i.test(name));
  return { ...Object.fromEntries(kept), PICKY_APP_SUPPORT_DIR: support, ...(helper ? { PICKY_NATIVE_HELPER: helper.program, PICKY_NATIVE_SHELL_PIPE: helper.shellPipe } : {}) };
}
