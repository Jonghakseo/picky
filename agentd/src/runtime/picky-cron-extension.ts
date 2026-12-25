import { defineTool, type ExtensionContext, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CRON_CLI_HELP_TEXT, parseCronToolCommand } from "../features/cron-jobs/cron-cli.js";
import { CronCommands, type CronCaller, type CronCommandResult, type CronNoticeLanguage } from "../features/cron-jobs/cron-commands.js";
import { cronDirectory } from "../features/cron-jobs/cron-store.js";
import { hostTextLanguage } from "../host/app-language.js";
import { defaultPickyAppSupportDir } from "../platform/app-support-dir.js";
import { hostRunsScheduledJobs } from "../platform/job-scheduler.js";

/**
 * The `cron` tool and command where Picky schedules the jobs itself (`platform/job-scheduler.ts`), in place of the Cron extension, which
 * `replaced-extensions.ts` leaves out there. The Host runs the jobs (`host/cron-jobs/`).
 */
export const PICKY_CRON_EXTENSION_NAME = "picky-cron";

/** The extension for this system: none where the Cron package's daemon runs the jobs. */
export function cronExtensions(agentDir: string, platform: NodeJS.Platform = process.platform): InlineExtension[] {
  return hostRunsScheduledJobs(platform) ? [createPickyCronExtension(agentDir)] : [];
}

export function createPickyCronExtension(agentDir: string, language: () => CronNoticeLanguage = appLanguage): InlineExtension {
  const commands = new CronCommands(cronDirectory(agentDir));
  return {
    name: PICKY_CRON_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.registerTool(createPickyCronTool(commands));
      pi.registerCommand("cron", {
        description: "Scheduled jobs. Takes the same commands as `cron help`.",
        handler: async (args, ctx) => {
          try {
            const { text } = await runCronCommand(commands, `cron ${args.trim() || "status"}`, ctx);
            ctx.ui.notify(text, "info");
          } catch (error) {
            ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
          }
        },
      });
      pi.on("session_start", async (event, ctx) => {
        if (!ctx.hasUI || event.reason === "reload") return;
        const problems = await commands.problems(callerOf(ctx), language()).catch(() => undefined);
        if (problems) ctx.ui.notify(problems, "warning");
      });
    },
  };
}

/** Read at each notice, so a change in the settings counts for the next session. */
const appLanguage = (): CronNoticeLanguage => hostTextLanguage(process.env.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir());

function createPickyCronTool(commands: CronCommands) {
  return defineTool({
    name: "cron",
    label: "Cron",
    description: "CLI-style scheduler. New jobs default to user scope. Project jobs are isolated by Git identity; session jobs are delivered into the original persisted Pi session.",
    promptSnippet: "Schedule and manage persistent user, project, or session cron jobs via `cron help`.",
    promptGuidelines: [
      "Use `cron help` before composing commands when needed. The tool accepts one CLI-style command string.",
      "New jobs default to user scope. Use `--scope project` for the current Git project. Use `--scope session` only when work must retain this session history and session-scoped memory.",
      "User and project jobs run headlessly and need self-contained promptMarkdown after `--`. Session jobs are delivered to the original session; their archived result means delivery was accepted or queued, not that the task succeeded.",
      "Scope changes are intentionally rejected. Create a new job in the target scope instead.",
      "For frequent schedules, add `--guard '<shell cmd>'` so the model runs only when the check passes (`--guard-mode exit`: exit 0) or prints new output (`--guard-mode changed`). Guard stdout is appended to the run prompt. `--guard \"\"` removes it.",
      "Pin a model for a user/project job with `--model <provider/id[:thinking]>` (not allowed for session scope); `--model \"\"` clears it.",
    ],
    parameters: Type.Object({
      command: Type.String({ description: "CLI-style cron command. Examples: 'cron list --scope project', 'cron upsert --scope session --name follow-up --kind delay --run-at <iso> -- <promptMarkdown>', 'cron upsert --name watch --kind cron --schedule \"*/10 * * * *\" --guard \"./check.sh\" --guard-mode changed -- <promptMarkdown>'." }),
    }),
    execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
      const { text, details } = await runCronCommand(commands, (params as { command: string }).command, ctx);
      return { content: [{ type: "text" as const, text }], details: details ?? {} };
    },
  });
}

/** Throws for a command that is wrong or could not be done: Pi shows a thrown error to the model as a failed call. */
async function runCronCommand(commands: CronCommands, command: string, ctx: ExtensionContext): Promise<CronCommandResult> {
  const parsed = parseCronToolCommand(command);
  if (parsed.type === "help") return { text: CRON_CLI_HELP_TEXT };
  if (parsed.type === "error") throw new Error(`${parsed.message}\n\nTry: cron help`);
  return await commands.run(parsed.params, callerOf(ctx));
}

function callerOf(ctx: ExtensionContext): CronCaller {
  return { cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile() };
}
