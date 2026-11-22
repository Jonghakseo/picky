import { randomUUID } from "node:crypto";
import type { MeetingPersona, MeetingPersonaInput } from "../domain/meeting.js";
import { MeetingError } from "./meeting-error.js";
import type { MeetingStore } from "./meeting-store.js";

/** The `host_meta` key that says the app's starting personas were taken (`seedMeetingPersonas`). */
const SEED_STEP_KEY = "meeting-personas-seeded-v1";

export interface MeetingPersonasOptions {
  store: MeetingStore;
  now: () => number;
  idFactory?: (() => string) | undefined;
}

/**
 * The personas a virtual meeting can be started with (docs/virtual-meeting-implementation.md 6.1). The list is the user's: the app's
 * starting six are taken once, the first time they are sent, and every persona after that is the user's to change or delete. A meeting
 * copies its persona when it starts, so nothing here changes a meeting already held. Called inside the meeting service's line of changes.
 */
export class MeetingPersonas {
  private readonly idFactory: () => string;

  constructor(private readonly options: MeetingPersonasOptions) {
    this.idFactory = options.idFactory ?? (() => `p_${randomUUID().replace(/-/g, "").slice(0, 10)}`);
  }

  list(): MeetingPersona[] {
    return this.options.store.personas();
  }

  get(id: string): MeetingPersona {
    const persona = this.options.store.getPersona(id);
    if (!persona) throw new MeetingError("meetingPersonaNotFound", `Persona not found: ${id}`);
    return persona;
  }

  /** Adds a persona, or with `id` changes that one. Returns the saved persona. */
  save(input: MeetingPersonaInput, id?: string): MeetingPersona {
    const existing = id !== undefined ? this.get(id) : undefined;
    const now = this.options.now();
    const saved = {
      id: existing?.id ?? this.newId(),
      name: input.name.replace(/\s+/g, " ").trim(),
      description: input.description.trim(),
      opens: input.opens,
      feedback: input.feedback.trim(),
      createdAt: existing ? Date.parse(existing.createdAt) : now,
      updatedAt: now,
    };
    if (saved.name === "" || saved.description === "") throw new MeetingError("meetingInvalid", "A persona needs a name and a description.");
    this.options.store.savePersona(saved);
    return this.get(saved.id);
  }

  /** Changes the persona `id` names, or adds one when no persona has that id. */
  saveOrAdd(input: MeetingPersonaInput, id: string | undefined): MeetingPersona {
    return this.save(input, id !== undefined && this.options.store.getPersona(id) ? id : undefined);
  }

  /** Deleting one that is already gone changes nothing. */
  delete(id: string): boolean {
    return this.options.store.deletePersona(id);
  }

  /** Takes the app's starting personas the first time only. Returns whether the list changed. */
  seed(personas: readonly MeetingPersonaInput[]): boolean {
    const store = this.options.store;
    if (store.hasHostStep(SEED_STEP_KEY)) return false;
    store.transaction(() => {
      for (const persona of personas) this.save(persona);
      store.recordHostStep(SEED_STEP_KEY);
    });
    return true;
  }

  private newId(): string {
    for (;;) {
      const id = this.idFactory();
      if (!this.options.store.getPersona(id)) return id;
    }
  }
}
