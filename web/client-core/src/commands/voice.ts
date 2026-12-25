/** What pages do to the voice, and Quick Input, which works without it too. */
import { z } from "zod";
import { PickyReplyReferenceSchema } from "@src/protocol-reply-reference";
import type { CommandArgs, CommandName, CommandValue } from "../page/protocol";
import type { VoiceRuntime } from "../voice/turn-runtime";
import { CommandRefusal, Id, MAX_TEXT_CHARS, Nothing, requireSetup, sendMessage, sessionOrRefuse, unlessCancelled, type CommandContext, type Row, type Rows } from "./context";

export const DisplayId = z.string().min(1).max(500);

type VoiceCommand = Extract<CommandName, `voice.${string}` | `quickInput.${string}`>;

/** `sendMain` is the plain message to the main agent, which another table owns. */
export function voiceRows(sendMain: (message: { text: string; replyTo?: CommandArgs<"main.send">["replyTo"] }, context: CommandContext) => Promise<unknown>): Rows<VoiceCommand> {
  return {
    "quickInput.opened": {
      args: Nothing,
      run: async (_args, context) => {
        const target = context.ui.state().armedTarget;
        if (context.voice.running) context.voice.running.quickInputOpened();
        else if (target) context.warm(target.sessionId);
        return null;
      },
    },
    "quickInput.submit": {
      args: z.object({ text: z.string().min(1).max(MAX_TEXT_CHARS), sessionId: Id.nullable().optional(), replyTo: PickyReplyReferenceSchema.optional() }),
      run: async (args, context) => {
        const sent = await submit(args, context, sendMain);
        context.hubRecords.activity.record("quickInput");
        return sent;
      },
    },
    "voice.checkKey": {
      args: z.object({ provider: z.enum(["groq", "openai"]), model: z.string().max(500), baseUrl: z.string().max(2_000) }),
      run: ({ provider, model, baseUrl }, context, signal) => unlessCancelled(context.voice.checkKey(provider, model, baseUrl, signal), signal),
    },
    "voice.stopTurn": onRuntime((voice) => voice.stopTurn()),
    "voice.dismissReply": onRuntime((voice) => voice.dismissReply()),
    "voice.dismissDrawings": onRuntime((voice) => voice.dismissDrawings()),
    "voice.guideDone": onRuntime((voice) => voice.confirmGuideStep()),
    "voice.guideStop": onRuntime((voice) => voice.stopGuide()),
    "voice.pointerParked": onPointer((voice, id) => voice.pointerParked(id)),
    "voice.pointerReturned": onPointer((voice, id) => voice.pointerReturned(id)),
    "voice.pauseKeys": {
      args: z.object({ paused: z.boolean() }),
      run: async ({ paused }, context) => {
        context.voice.pauseKeys(paused);
        return null;
      },
    },
    "voice.chooseDisplay": {
      args: z.object({ display: DisplayId, choice: z.enum(["included", "excluded"]).nullable() }),
      run: async ({ display, choice }, context) => {
        context.voice.chooseDisplay(display, choice);
        return null;
      },
    },
    "voice.dictate": {
      args: z.object({ action: z.enum(["start", "stop", "cancel"]), draftId: Id.optional() }),
      run: async ({ action, draftId }, context) => {
        if (action !== "start") {
          context.voice.endDictation(action);
          return null;
        }
        runtimeOf(context);
        requireSetup(context);
        if (draftId === undefined) throw new CommandRefusal("invalid", "Name the draft the words are for.");
        if (!context.voice.startDictation(draftId)) throw new CommandRefusal("busy", "The microphone is in use.");
        return null;
      },
    },
  };
}

function runtimeOf({ voice }: CommandContext): VoiceRuntime {
  if (!voice.running) throw new CommandRefusal("voiceOff", "The voice is off: its helper is not running.");
  return voice.running;
}

function onRuntime<N extends "voice.stopTurn" | "voice.dismissReply" | "voice.dismissDrawings" | "voice.guideDone" | "voice.guideStop">(run: (voice: VoiceRuntime) => void): Row<N> {
  return {
    args: Nothing,
    run: async (_args, context) => {
      run(runtimeOf(context));
      return null;
    },
  };
}

function onPointer<N extends "voice.pointerParked" | "voice.pointerReturned">(run: (voice: VoiceRuntime, pointerId: string) => void): Row<N> {
  return {
    args: z.object({ pointerId: Id }),
    run: async ({ pointerId }, context) => {
      run(runtimeOf(context), pointerId);
      return null;
    },
  };
}

/** Without `sessionId` it goes to the Pickle that is armed now; null means the main agent whatever is armed. */
async function submit({ text, sessionId, replyTo }: CommandArgs<"quickInput.submit">, context: CommandContext, sendMain: Parameters<typeof voiceRows>[0]): Promise<CommandValue<"quickInput.submit">> {
  requireSetup(context);
  const armed = context.ui.state().armedTarget;
  const target = sessionId === undefined ? armed?.sessionId : sessionId ?? undefined;
  if (target !== undefined) sessionOrRefuse(context, target);
  const outcome = await context.voice.submit(text, { isQuickInput: true, ...(target ? { sessionId: target } : {}), ...(replyTo ? { replyTo } : {}) });
  if (outcome) {
    if (!outcome.isDelivered) throw new CommandRefusal("notDelivered", outcome.message ?? "The request was not sent.");
    return { withScreens: true };
  }
  // No helper, so nothing of the screen goes along.
  if (target === undefined) await sendMain({ text, ...(replyTo ? { replyTo } : {}) }, context);
  else {
    await sendMessage(context, { type: context.settings.values.armedPickleDispatchMode, sessionId: target, text });
    if (armed?.sessionId === target) {
      context.ui.consumeArmed(armed.revision);
      context.touch("ui");
    }
  }
  return { withScreens: false };
}
