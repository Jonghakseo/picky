/** The starting personas in the user's language (`PickyMeetingPersonaSeeds`). The Host takes them once ever. */
import { t } from "@ui/i18n";
import type { CommandArgs } from "../../../../client-core/src/page/protocol";

type Persona = CommandArgs<"meeting.seedPersonas">["personas"][number];

/** Empty when a string is missing: a key must never become a persona. */
export function personaSeeds(): Persona[] {
  const seed = (opens: Persona["opens"], name: string, description: string, feedback?: string): Persona & { keys: string[] } =>
    ({ name: t(name), description: t(description), opens, feedback: feedback === undefined ? "" : t(feedback), keys: [name, description, ...(feedback === undefined ? [] : [feedback])] });
  const seeds = [
    seed("me", "hub.meetings.virtual.seed.partner.name", "hub.meetings.virtual.seed.partner.description"),
    seed("persona", "hub.meetings.virtual.seed.devil.name", "hub.meetings.virtual.seed.devil.description", "hub.meetings.virtual.seed.devil.feedback"),
    seed("persona", "hub.meetings.virtual.seed.socrates.name", "hub.meetings.virtual.seed.socrates.description"),
    seed("persona", "hub.meetings.virtual.seed.interviewer.name", "hub.meetings.virtual.seed.interviewer.description", "hub.meetings.virtual.seed.interviewer.feedback"),
    seed("me", "hub.meetings.virtual.seed.investor.name", "hub.meetings.virtual.seed.investor.description"),
    seed("persona", "hub.meetings.virtual.seed.customer.name", "hub.meetings.virtual.seed.customer.description"),
  ];
  if (seeds.some(({ keys }) => keys.some((key) => t(key) === key))) return [];
  return seeds.map(({ keys: _, ...persona }) => persona);
}
