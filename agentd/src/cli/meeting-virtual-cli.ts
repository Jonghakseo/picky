import {
  MEETING_PERSONA_DESCRIPTION_MAX_CHARS, MEETING_PERSONA_FEEDBACK_MAX_CHARS, MEETING_PERSONA_NAME_MAX_CHARS,
  type MeetingDetail, type MeetingPersona, type MeetingSummary, type MeetingTalkMode,
} from "../domain/meeting.js";
import { MEETING_MATERIAL_TEXT_MAX_CHARS } from "../domain/meeting-material.js";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";
import { MeetingCliInputError, requireText, type MeetingCliKit, type MeetingCommandResult, type MeetingFrame } from "./meeting-cli.js";

// `picky meeting-virtual-*` and `picky meeting-persona*` (docs/virtual-meeting-implementation.md 6.2): a spoken one-on-one
// conversation with Picky wearing a persona, kept as a meeting. Pausing and ending use the recording commands.

const AGENDA_MAX_CHARS = 300;
const CONTEXT_MAX_CHARS = 4000;
const MATERIALS_MAX = 10;

/** `ptt` (push-to-talk, the default) or `handsfree`. */
export function parseTalkMode(value: string): MeetingTalkMode {
  const text = value.trim().toLowerCase().replace(/[-_\s]/g, "");
  if (text === "ptt" || text === "pushtotalk") return "pushToTalk";
  if (text === "handsfree") return "handsFree";
  throw new MeetingCliInputError(`Invalid --mode "${value}". Use ptt or handsfree`);
}

function parseOpens(value: string): "persona" | "me" {
  const text = value.trim().toLowerCase();
  if (text === "persona" || text === "me") return text;
  throw new MeetingCliInputError(`Invalid --opens "${value}". Use persona (it speaks first) or me`);
}

function limited(value: string, flag: string, max: number): string {
  const text = requireText(value, flag);
  if ([...text].length > max) throw new MeetingCliInputError(`${flag} is at most ${max} characters`);
  return text;
}

export interface VirtualStartOptions {
  persona?: string;
  personaPrompt?: string;
  personaName?: string;
  personaFeedback?: string;
  savePersona?: string;
  context?: string;
  material?: string[];
  mode?: string;
}

/** What `meeting-virtual-start` sends, without the persona id: a named persona is looked up first (`withPersonaId`). */
export interface VirtualStartInput {
  frame: MeetingFrame;
  /** `--persona`: a name or id still to find in the list. */
  personaRef?: string;
}

/** The one-time persona of `--persona-prompt`, named by `--persona-name` or `--save-persona` (without a name the Host calls it Picky). */
function readOneTimePersona(options: VirtualStartOptions): { description: string; name?: string; feedback?: string } | undefined {
  if (options.persona !== undefined && options.personaPrompt !== undefined) throw new MeetingCliInputError("Pass --persona or --persona-prompt, not both");
  if (options.personaPrompt === undefined) {
    if (options.savePersona !== undefined) throw new MeetingCliInputError("--save-persona names the persona of --persona-prompt: pass both");
    if (options.personaName !== undefined) throw new MeetingCliInputError("--persona-name names the persona of --persona-prompt: pass both");
    if (options.personaFeedback !== undefined) throw new MeetingCliInputError("--persona-feedback belongs to the persona of --persona-prompt: pass both (a saved persona has its own, meeting-persona-save --feedback)");
    return undefined;
  }
  if (options.personaName !== undefined && options.savePersona !== undefined) throw new MeetingCliInputError("--save-persona already names the persona: drop --persona-name");
  const named = options.savePersona !== undefined ? { flag: "--save-persona", value: options.savePersona } : options.personaName !== undefined ? { flag: "--persona-name", value: options.personaName } : undefined;
  return {
    description: limited(options.personaPrompt, "--persona-prompt", MEETING_PERSONA_DESCRIPTION_MAX_CHARS),
    ...(named ? { name: limited(named.value, named.flag, MEETING_PERSONA_NAME_MAX_CHARS) } : {}),
    ...(options.personaFeedback !== undefined ? { feedback: limited(options.personaFeedback, "--persona-feedback", MEETING_PERSONA_FEEDBACK_MAX_CHARS) } : {}),
  };
}

/** Checks every flag before anything is sent. */
export function readVirtualStart(agenda: string, options: VirtualStartOptions, callerContext?: PickyCliCallerContext): VirtualStartInput {
  const persona = readOneTimePersona(options);
  const materials = (options.material ?? []).map((material) => limited(material, "--material", MEETING_MATERIAL_TEXT_MAX_CHARS));
  if (materials.length > MATERIALS_MAX) throw new MeetingCliInputError(`At most ${MATERIALS_MAX} --material`);
  return {
    frame: {
      type: "startVirtualMeeting",
      title: limited(agenda, "<agenda>", AGENDA_MAX_CHARS),
      ...(persona ? { persona } : {}),
      ...(options.savePersona !== undefined ? { savePersona: true } : {}),
      ...(options.context !== undefined ? { contextText: limited(options.context, "--context", CONTEXT_MAX_CHARS) } : {}),
      ...(materials.length > 0 ? { materials } : {}),
      mode: options.mode !== undefined ? parseTalkMode(options.mode) : "pushToTalk",
      ...(callerContext ? { callerContext } : {}),
    },
    ...(options.persona !== undefined ? { personaRef: requireText(options.persona, "--persona") } : {}),
  };
}

/** The persona `ref` names: its id, or else its name (case and spacing aside). Throws, listing the names, when none or several match. */
export function findPersona(personas: readonly MeetingPersona[], ref: string): MeetingPersona {
  const byId = personas.find((persona) => persona.id === ref.trim());
  if (byId) return byId;
  const key = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  const named = personas.filter((persona) => key(persona.name) === key(ref));
  if (named.length === 1) return named[0] as MeetingPersona;
  if (named.length > 1) throw new Error(`More than one persona is named "${ref}": use its id (${named.map((persona) => persona.id).join(", ")})`);
  const names = personas.map((persona) => persona.name).join(", ");
  throw new Error(`No persona is named "${ref}". ${names ? `Personas: ${names}` : "There are no personas yet"} (picky meeting-personas)`);
}

export interface PersonaSaveOptions {
  description?: string;
  opens?: string;
  feedback?: string;
  id?: string;
}

/** The persona fields `meeting-persona-save` was given, checked before anything is sent. */
export interface PersonaFields {
  name: string;
  description?: string;
  opens?: "persona" | "me";
  feedback?: string;
}

export function readPersonaFields(name: string, options: PersonaSaveOptions): PersonaFields {
  const feedback = options.feedback?.trim();
  if (feedback !== undefined && [...feedback].length > MEETING_PERSONA_FEEDBACK_MAX_CHARS) throw new MeetingCliInputError(`--feedback is at most ${MEETING_PERSONA_FEEDBACK_MAX_CHARS} characters`);
  const fields: PersonaFields = {
    name: limited(name, "<name>", MEETING_PERSONA_NAME_MAX_CHARS),
    ...(options.description !== undefined ? { description: limited(options.description, "--description", MEETING_PERSONA_DESCRIPTION_MAX_CHARS) } : {}),
    ...(options.opens !== undefined ? { opens: parseOpens(options.opens) } : {}),
    ...(feedback !== undefined ? { feedback } : {}),
  };
  if (options.id === undefined && fields.description === undefined) throw new MeetingCliInputError("A new persona needs --description: who it is, how it talks, what it presses on");
  return fields;
}

/** What `meeting-persona-save` sends. Changing one (`existing`) keeps what was not given. */
export function buildPersonaSaveCommand(fields: PersonaFields, existing?: MeetingPersona): MeetingFrame {
  return {
    type: "saveMeetingPersona",
    ...(existing ? { personaId: existing.id } : {}),
    persona: {
      name: fields.name,
      description: fields.description ?? existing?.description ?? "",
      opens: fields.opens ?? existing?.opens ?? "persona",
      feedback: fields.feedback ?? existing?.feedback ?? "",
    },
  };
}

function personasOf(result: MeetingCommandResult): MeetingPersona[] {
  return result.personas ?? [];
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------------------------------------------

function describeMode(mode: MeetingTalkMode): string {
  return mode === "handsFree" ? "hands-free" : "push-to-talk";
}

/** What a list line of a virtual meeting adds: `  [virtual with 면접관, push-to-talk]`, and why it paused by itself. */
export function describeVirtualMeeting(meeting: MeetingSummary): string {
  if (!meeting.virtual) return "";
  const silence = meeting.virtual.pausedBySilence ? "  [paused: nobody spoke for a while]" : "";
  return `  [virtual with ${meeting.virtual.personaName}, ${describeMode(meeting.virtual.mode)}]${silence}`;
}

/** The persona a virtual meeting talked with, as the meeting copied it. */
export function describeVirtualPersona(meeting: MeetingDetail): string[] {
  if (!meeting.virtual) return [];
  const persona = meeting.persona;
  const lines = [`talking with: ${meeting.virtual.personaName}${persona?.id ? ` (persona ${persona.id})` : ""}, ${describeMode(meeting.virtual.mode)}, ${persona?.opens === "me" ? "the user opens" : "it opens"}`];
  if (persona?.description) lines.push("role:", ...indent(persona.description));
  if (persona?.feedback) lines.push("feedback instructions:", ...indent(persona.feedback));
  return lines;
}

/** The feedback the notes of a virtual meeting carry. */
export function describeVirtualFeedback(meeting: MeetingDetail): string[] {
  const feedback = meeting.notes?.feedback?.trim();
  return feedback ? ["", "feedback:", feedback] : [];
}

function indent(text: string): string[] {
  return text.trim().split("\n").map((line) => `    ${line}`);
}

export function describePersona(persona: MeetingPersona): string {
  const head = `${persona.id}  ${persona.name}  (${persona.opens === "me" ? "the user opens" : "it opens"})`;
  return [head, ...indent(persona.description), ...(persona.feedback ? [`    feedback: ${persona.feedback.replace(/\s+/g, " ").trim()}`] : [])].join("\n");
}

function describePersonas(personas: readonly MeetingPersona[]): string {
  return personas.length === 0 ? "No personas" : personas.map(describePersona).join("\n\n");
}

function meetingRef(result: MeetingCommandResult, fallback?: string): string {
  return result.meeting?.id ?? fallback ?? "?";
}

/** `meeting-virtual-start`: what happened, with whom, and how to pause or end it. */
export function describeVirtualStart(result: MeetingCommandResult): string {
  const virtual = result.meeting?.virtual;
  const who = virtual ? ` with ${virtual.personaName}, ${describeMode(virtual.mode)}` : "";
  return `Virtual meeting started (${meetingRef(result)})${who}. The talk runs in the Picky app; pause or end it with meeting-record-pause or meeting-record-stop`;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------------------------------------------

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerVirtualMeetingCommands({ program, exec, steps, caller }: MeetingCliKit): void {
  program
    .command("meeting-virtual-start <agenda>")
    .description("Start a virtual meeting now: a spoken one-on-one conversation in the Picky app with a persona (or Picky as itself) about <agenda>. The conversation runs in a session of its own that sees nothing of the one starting it, so write what it needs to know into --context. Refused when it was asked for from the phone, without the Picky app, and while another meeting records. Pause, resume, and end it with meeting-record-pause, meeting-record-resume, and meeting-record-stop; the notes follow the end, with feedback when the persona says what to look at.")
    .option("--persona <name>", "Talk with this saved persona (a name or id from meeting-personas). Without it and --persona-prompt, Picky talks as itself")
    .option("--persona-prompt <text>", "A persona for this meeting only: who it is, how it talks, what it presses on")
    .option("--persona-name <name>", "What the --persona-prompt persona is called in the app and the transcript (without it, Picky). Give one: \"Strict CFO\", not \"Picky\"")
    .option("--persona-feedback <text>", "What the feedback in the notes looks at, for the --persona-prompt persona (\"how specific and well-founded each answer was\"). Without it the notes carry no feedback")
    .option("--save-persona <name>", "Also keep the --persona-prompt persona in the list under this name")
    .option("--context <text>", "What the conversation should know beforehand: the situation, who is who, what the user wants out of it (at most 4000 characters). A link in it is read as a material")
    .option("--material <link or text>", "A material to read before and during the talk: a link Picky reads, or a text kept as written. Repeat for several", collect, [] as string[])
    .option("--mode <mode>", "ptt (push-to-talk, hold the voice shortcut to speak; the default) or handsfree (just speak; needs macOS 26)")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .addHelpText("after", `
Examples:
  $ picky meeting-virtual-start "Pricing hypothesis for the Pro plan" --persona "Devil's advocate" --context "We plan to raise Pro from 10 to 15 dollars because..."
  $ picky meeting-virtual-start "Mock interview: backend engineer" --persona-prompt "A strict hiring manager who asks follow-up questions" --persona-name "Hiring manager" --material https://example.com/job
`)
    .action(async (agenda: string, options: VirtualStartOptions & { json?: boolean }) => {
      await steps(options.json, () => readVirtualStart(agenda, options, caller().callerContext), async (start, ask) => {
        if (start.personaRef === undefined) return await ask(start.frame);
        const persona = findPersona(personasOf(await ask({ type: "listMeetingPersonas" })), start.personaRef);
        return await ask({ ...start.frame, personaId: persona.id });
      }, describeVirtualStart);
    });

  program
    .command("meeting-virtual-continue <meeting>")
    .description("Open a finished virtual meeting again and go on talking from where it ended; ending it again writes new notes. Refused like meeting-virtual-start.")
    .option("--mode <mode>", "ptt or handsfree (default: the mode it had)")
    .option("--json", "Emit { schemaVersion: 1, meeting } to stdout")
    .action(async (meetingId: string, options: { mode?: string; json?: boolean }) => {
      await exec(options.json, () => ({
        type: "continueVirtualMeeting",
        meetingId: requireText(meetingId, "<meeting>"),
        ...(options.mode !== undefined ? { mode: parseTalkMode(options.mode) } : {}),
        ...caller(),
      }), (result) => `Virtual meeting continued (${meetingRef(result, meetingId)})`);
    });

  program
    .command("meeting-personas")
    .description("List the personas a virtual meeting can be started with: id, name, who speaks first, the role, and what its feedback looks at.")
    .option("--json", "Emit { schemaVersion: 1, personas } to stdout")
    .action(async (options: { json?: boolean }) => {
      await exec(options.json, () => ({ type: "listMeetingPersonas" }), (result) => describePersonas(personasOf(result)));
    });

  program
    .command("meeting-persona-save <name>")
    .description("Add a persona, or change one with --id. Meetings already held keep the persona they had.")
    .option("--description <text>", "Who it is, how it talks, what it presses on (required for a new persona)")
    .option("--opens <who>", "persona (it hears the agenda and speaks first; the default) or me")
    .option("--feedback <text>", "What the feedback in the notes looks at. Without it (or with an empty text) the notes of its meetings carry no feedback")
    .option("--id <persona>", "Change this persona (id or name) instead of adding one; what is not given stays")
    .option("--json", "Emit { schemaVersion: 1, personas } to stdout")
    .action(async (name: string, options: PersonaSaveOptions & { json?: boolean }) => {
      await steps(options.json, () => readPersonaFields(name, options), async (fields, ask) => {
        if (options.id === undefined) return await ask(buildPersonaSaveCommand(fields));
        const existing = findPersona(personasOf(await ask({ type: "listMeetingPersonas" })), options.id);
        return await ask(buildPersonaSaveCommand(fields, existing));
      }, (result) => `Persona saved\n${describePersonas(personasOf(result))}`);
    });

  program
    .command("meeting-persona-remove <persona>")
    .description("Remove a persona (id or name) from the list. Meetings held with it keep it; the starting personas do not come back.")
    .option("--json", "Emit { schemaVersion: 1, personas } to stdout")
    .action(async (ref: string, options: { json?: boolean }) => {
      await steps(options.json, () => requireText(ref, "<persona>"), async (given, ask) => {
        const persona = findPersona(personasOf(await ask({ type: "listMeetingPersonas" })), given);
        return await ask({ type: "deleteMeetingPersona", personaId: persona.id });
      }, (result) => `Persona removed\n${describePersonas(personasOf(result))}`);
    });
}
