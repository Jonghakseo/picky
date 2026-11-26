import type { ThinkingLevel } from "../protocol-base.js";
import type { EventEnvelope, PickyMainAgentModelOption } from "../protocol.js";
import type { PickleWorktree } from "../application/pickle-worktree.js";
import { isFinalSessionStatus } from "../domain/session-status.js";
import { normalizePickleRenameTitle } from "../domain/session-rename-policy.js";
import { matchPickleSessionUpdated, type CliDeps } from "./cli-deps.js";
import { matchExternalEntryAck, type ExternalEntryAck } from "./external-entry.js";
import { applySessionRuntimeChoice, fetchMainAgentModels, fetchSessionRuntimeOptions, ModelChoiceError, resolveModelName, resolveSessionModel, resolveThinkingLevel } from "./model-cli.js";
import {
  createWorktreeForCli,
  EMPTY_PICKLE_PLACEHOLDERS,
  noteKeptWorktree,
  PickyCliExitError,
  rollBackWorktree,
  withWorktree,
  worktreeLines,
  type NotificationChoice,
  type PickleCreateOptions,
} from "./pickle-create-cli.js";

/**
 * `picky pickle-create --model/--thinking`. The daemon cannot start a Pickle on a chosen model, so the CLI does what a user does in
 * the dock: it creates the Pickle empty (as `--empty` does, without desktop context), names it, sets the model and thinking level,
 * and sends the instructions as its first message. Naming comes first so a Pickle a later step leaves behind has its title in the
 * dock.
 */

/** Each step after creation acts on the new Pickle's runtime, which may still be starting. */
const STEP_TIMEOUT_MS = 60_000;

function fail(message: string, code: number): never {
  throw new PickyCliExitError(message, code);
}

/** POSIX single quotes, so the title in a printed command can be pasted into a shell as one argument. */
function shellQuote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

/** A step after the Pickle exists failed: name it, the Pickle, and whether the instructions went out. */
class CreationStepError extends Error {}

export async function createPickleWithRuntimeChoice(
  deps: CliDeps,
  rawTitle: string | undefined,
  options: PickleCreateOptions,
  setup: { group: string | undefined; worktreeRepo: string | undefined; notifications: NotificationChoice },
): Promise<void> {
  if (!rawTitle) fail("Missing required <title>. Use `picky pickle-create --help` for usage.", 64);
  const instructions = options.instructions?.trim();
  if (!instructions) fail("Missing required --instructions. Use `picky pickle-create --help` for usage.", 64);
  let title: string;
  try {
    title = normalizePickleRenameTitle(rawTitle);
  } catch (error) {
    fail(`<title>: ${(error as Error).message}`, 64);
  }
  const { model, thinkingLevel } = await resolveRuntimeChoice(deps, options);

  const worktree = setup.worktreeRepo ? await createWorktreeForCli(setup.worktreeRepo, title, options) : undefined;
  const cwd = worktree?.path ?? options.cwd;
  let ack: ExternalEntryAck;
  try {
    ack = await deps.send({
      ...EMPTY_PICKLE_PLACEHOLDERS,
      captureContext: false,
      ...(cwd ? { cwd } : {}),
      ...(setup.group ? { group: setup.group } : {}),
      ...setup.notifications,
    }, matchExternalEntryAck("createPickle"));
  } catch (error) {
    if (worktree) await rollBackWorktree(worktree, error);
    throw error;
  }
  const sessionId = ack.sessionId;
  if (!sessionId) fail("The daemon did not say which Pickle it created; the instructions were not sent. Check pickle-list.", 1);
  try {
    await runSteps(deps, sessionId, title, instructions, { model, thinkingLevel }, options, worktree, ack);
  } catch (error) {
    if (worktree) noteKeptWorktree(worktree, error, "The Pickle was created");
    if (error instanceof CreationStepError) fail(error.message, 1);
    throw error;
  }
}

async function resolveRuntimeChoice(deps: CliDeps, options: PickleCreateOptions): Promise<{ model?: PickyMainAgentModelOption; thinkingLevel?: ThinkingLevel }> {
  try {
    const thinkingLevel = options.thinking !== undefined ? resolveThinkingLevel(options.thinking) : undefined;
    const model = options.model !== undefined ? resolveModelName(options.model, await fetchMainAgentModels(deps)) : undefined;
    return { ...(model ? { model } : {}), ...(thinkingLevel ? { thinkingLevel } : {}) };
  } catch (error) {
    if (error instanceof ModelChoiceError) fail(error.message, 64);
    throw error;
  }
}

async function runSteps(
  deps: CliDeps,
  sessionId: string,
  title: string,
  instructions: string,
  choice: { model?: PickyMainAgentModelOption; thinkingLevel?: ThinkingLevel },
  options: PickleCreateOptions,
  worktree: PickleWorktree | undefined,
  createdAck: ExternalEntryAck,
): Promise<void> {
  const step = async <T>(name: string, remedy: string, action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      const reason = (error as Error).message;
      // A reason that ends in a list keeps the remedy on a line of its own.
      throw new CreationStepError(`Created Pickle ${sessionId}, but ${name} failed: ${reason}${reason.includes("\n") ? "\n" : ". "}${remedy}`);
    }
  };
  const sendInstructions = `\`picky pickle-followup ${sessionId} --stdin\``;
  const setChoice = [
    choice.model ? `--model ${choice.model.provider}/${choice.model.modelId}` : undefined,
    choice.thinkingLevel ? `--thinking ${choice.thinkingLevel}` : undefined,
  ].filter(Boolean).join(" ");
  const setModel = `\`picky pickle-model ${sessionId} ${setChoice}\``;
  await step(
    "naming it",
    `The instructions were not sent. Instead of creating it again, name it with \`picky pickle-rename ${sessionId} ${shellQuote(title)}\`, set the model with ${setModel}, then send the instructions with ${sendInstructions}.`,
    () => deps.send({ type: "renamePickle", sessionId, title }, matchPickleSessionUpdated, { timeoutMs: STEP_TIMEOUT_MS }),
  );
  // Which models a Pickle takes is known only to its own session (the model scope of its folder), so it is checked here.
  const model = choice.model;
  if (model) {
    await step(
      "setting the model",
      `The instructions were not sent. Instead of creating it again, choose one of those models with \`picky pickle-model ${sessionId} --model <name>\`, then send the instructions with ${sendInstructions}.`,
      async () => resolveSessionModel(`${model.provider}/${model.modelId}`, await fetchSessionRuntimeOptions(deps, sessionId)),
    );
  }
  await step(
    "setting the model and thinking level",
    `The instructions were not sent. Instead of creating it again, run ${setModel}, then send the instructions with ${sendInstructions}.`,
    () => applySessionRuntimeChoice(deps, sessionId, choice),
  );
  const ack = withWorktree({
    ...createdAck,
    ...(choice.model ? { model: `${choice.model.provider}/${choice.model.modelId}` } : {}),
    ...(choice.thinkingLevel ? { thinkingLevel: choice.thinkingLevel } : {}),
  } as ExternalEntryAck, worktree);
  const runtimeLine = [choice.model ? `Model: ${choice.model.provider}/${choice.model.modelId}` : undefined, choice.thinkingLevel ? `Thinking: ${choice.thinkingLevel}` : undefined].filter(Boolean).join("  ");
  const details = options.json ? [] : [runtimeLine, ...worktreeLines(worktree, options.json)];
  const followUp = { type: "controlPickle", pickleAction: "followUp", sessionId, text: instructions };
  if (!options.wait) {
    await step("sending the instructions", `The instructions may not have been sent; check with \`picky pickle-show ${sessionId} --messages\`.`, () => deps.send(followUp, matchPickleSessionUpdated, { timeoutMs: STEP_TIMEOUT_MS }));
    printCreated(deps, ack, undefined, options.json, details);
    return;
  }
  let followUpAccepted = false;
  const finalReply = (session: { id: string; status: Parameters<typeof isFinalSessionStatus>[0]; finalAnswer?: string; lastSummary?: string }): string | null =>
    session.id === sessionId && isFinalSessionStatus(session.status) ? session.finalAnswer ?? session.lastSummary ?? "" : null;
  try {
    const { replyText } = await deps.sendAndWaitForReply<Extract<EventEnvelope, { type: "pickleSessionUpdated" }>>(followUp, {
      matchAck: (event, commandId) => {
        const matched = matchPickleSessionUpdated(event, commandId);
        if (matched) followUpAccepted = true;
        return matched;
      },
      afterAck: () => ({ type: "awaitPickleSessionTerminal", sessionId }),
      matchReply: (event) => (event.type === "pickleSessionUpdated" ? finalReply(event.session) : null),
      ackTimeoutMs: STEP_TIMEOUT_MS,
    });
    printCreated(deps, ack, replyText, options.json, details);
  } catch (error) {
    if (followUpAccepted) throw error;
    throw new CreationStepError(`Created Pickle ${sessionId}, but sending the instructions failed: ${(error as Error).message}. The instructions may not have been sent; check with \`picky pickle-show ${sessionId} --messages\`.`);
  }
}

/** The output of `pickle-create`: the ack (with the reply after `--wait`) as JSON, or the headline, the details, and the reply. */
function printCreated(deps: Pick<CliDeps, "write">, ack: ExternalEntryAck, replyText: string | undefined, json: boolean | undefined, details: readonly string[]): void {
  if (json) {
    deps.write(`${JSON.stringify(replyText === undefined ? ack : { ack, reply: replyText }, null, 2)}\n`);
    return;
  }
  const lines = [`Created Pickle (session=${ack.sessionId})`, ...details, ...(replyText ? [replyText] : [])];
  deps.write(`${lines.join("\n")}\n`);
}
