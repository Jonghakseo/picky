import { homedir } from "node:os";
import path from "node:path";
import { CronScheduler } from "../../features/cron-jobs/cron-scheduler.js";
import { cronDirectory } from "../../features/cron-jobs/cron-store.js";
import type { LogField } from "../../local-log.js";
import { hostRunsScheduledJobs } from "../../platform/job-scheduler.js";
import { CronJobsReader } from "./cron-jobs-reader.js";
import { CronJobsService } from "./cron-jobs-service.js";
import { PiSessionOwners } from "./pi-session-owners.js";
import { hostCronEffects, type HostCronEffectsOptions } from "./scheduler-effects.js";

export interface HostCronJobsInput extends Pick<HostCronEffectsOptions, "sendToPickle" | "sendToPrimary" | "isMainBusy"> {
  env: NodeJS.ProcessEnv;
  appSupportDir: string;
  /** No new job starts while this holds: the Host retires for its successor, which runs what is due. */
  paused: () => boolean;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

export interface HostCronJobs {
  service: CronJobsService;
  /** Once the primary is ready: it writes the launcher the jobs run through. Does nothing where the Cron package's daemon runs them. */
  start(): void;
  /** Before the daemons stop. A job that is cut short here runs again at the next start. */
  stop(): Promise<void>;
}

export function createHostCronJobs(input: HostCronJobsInput): HostCronJobs {
  // As the Host hands it to every Pickle (`HostSupervisor.launchValues`).
  const agentDir = input.env.PI_CODING_AGENT_DIR?.trim() || path.join(homedir(), ".pi", "agent");
  const cronDir = cronDirectory(agentDir);
  const owners = new PiSessionOwners(input.appSupportDir);
  const isScheduler = hostRunsScheduledJobs();
  const log = input.log ? { log: input.log } : {};
  const service = new CronJobsService({ reader: new CronJobsReader(cronDir), owners, scheduler: isScheduler ? "host" : "package", ...log });
  const scheduler = isScheduler
    ? new CronScheduler({ agentDir, cronDir, effects: hostCronEffects({ ...input, agentDir, cronDir, owners }), paused: input.paused, onStoreChanged: () => service.changed(), ...log })
    : undefined;
  return {
    service,
    start: () => void scheduler?.start(),
    stop: async () => {
      service.stop();
      await scheduler?.stop();
    },
  };
}
