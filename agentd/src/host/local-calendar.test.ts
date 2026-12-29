/**
 * Calendar events kept in Picky, through the Host's session endpoint and a real `picky.db`: what a client adds, changes, and removes is
 * what the next Host reads from the file, no daemon ever sees a command, and the messages match `contracts/local-calendar/`, which
 * the Swift side reads too (`PickyLocalCalendarProtocolContractTests`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { LocalCalendarEvent } from "../domain/local-calendar.js";
import { LocalCalendarChangedEventSchema, LocalCalendarCommandResultEventSchema, LocalCalendarCommandSchema } from "./local-calendar-protocol.js";
import { LocalCalendarService } from "./local-calendar-service.js";
import { LocalCalendarStore } from "./local-calendar-store.js";
import { PickyDatabase, pickyDatabasePath } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let root: string;
let database: PickyDatabase;
let primary: FakeDaemon;
let network: FakeNetwork;
let endpoint: SessionEndpoint;

function startHost(): void {
  database = new PickyDatabase(pickyDatabasePath(root));
  const topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({
    topology, connector: network.connector, directory: new SessionDirectory("host-test"),
    localCalendar: new LocalCalendarService({ store: new LocalCalendarStore(database) }), timing: { backoff: { initialMs: 1, maxMs: 4 } },
  });
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-local-calendar-"));
  startHost();
});
afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

let nextId = 0;
function connect(): { client: FakeClient; request(type: string, fields?: object): Record<string, unknown> } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return {
    client,
    /** Sends one command and returns its answer: the result (followed by its ack), or the error. */
    request(type, fields = {}) {
      const id = `c${++nextId}`;
      connection.receive(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields }));
      const answers = client.frames.filter((frame) => frame.commandId === id);
      if (answers[0]?.type === "localCalendarCommandResult") expect(answers[1]?.type).toBe("ack");
      return answers[0]!;
    },
  };
}

const timed = (start: string, end: string) => ({ allDay: false, start, end });
/** 4 to 10 January 2027 on a Mac in Korea. */
const WEEK = { from: "2027-01-03T15:00:00Z", to: "2027-01-10T15:00:00Z", firstDay: "2027-01-04", lastDay: "2027-01-10" };
const titles = (answer: Record<string, unknown>): string[] => (answer.events as LocalCalendarEvent[]).map((event) => event.title);

describe("calendar events kept in Picky", () => {
  it("are still there after the Host starts again, with every field, as they were last changed", () => {
    const app = connect();
    const dentist = app.request("addLocalCalendarEvent", { draft: { title: " 치과 ", time: timed("2027-01-05T14:00:00+09:00", "2027-01-05T15:00:00+09:00"), location: "3층", notes: "신분증" } }).event as LocalCalendarEvent;
    expect(dentist.id).toMatch(/^picky:\S+$/);
    expect(dentist).toMatchObject({ title: "치과", time: timed("2027-01-05T05:00:00.000Z", "2027-01-05T06:00:00.000Z"), location: "3층", notes: "신분증" });
    const gym = app.request("addLocalCalendarEvent", { draft: { title: "운동", time: timed("2027-01-04T03:00:00Z", "2027-01-04T04:00:00Z") } }).event as LocalCalendarEvent;
    app.request("updateLocalCalendarEvent", { eventId: dentist.id, changes: { time: timed("2027-01-06T05:00:00Z", "2027-01-06T06:00:00Z"), location: "" } });
    app.request("removeLocalCalendarEvent", { eventId: gym.id });

    database.close();
    startHost();

    const events = connect().request("listLocalCalendarEvents", WEEK).events as LocalCalendarEvent[];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: dentist.id, title: "치과", time: timed("2027-01-06T05:00:00.000Z", "2027-01-06T06:00:00.000Z"), notes: "신분증", createdAt: dentist.createdAt });
    expect(events[0]).not.toHaveProperty("location");
    expect(primary.current?.frames.filter((frame) => String(frame.type).includes("LocalCalendar")) ?? []).toEqual([]);
  });

  it("are listed on every range they reach into, and all-day ones by their dates whatever the time zone", () => {
    const app = connect();
    app.request("addLocalCalendarEvent", { draft: { title: "심야 버스", time: timed("2027-01-10T13:30:00Z", "2027-01-10T18:00:00Z") } });
    app.request("addLocalCalendarEvent", { draft: { title: "연차", time: { allDay: true, firstDay: "2027-01-10", lastDay: "2027-01-11" } } });
    app.request("addLocalCalendarEvent", { draft: { title: "끝난 일정", time: timed("2027-01-03T14:00:00Z", "2027-01-03T15:00:00Z") } });

    expect(titles(app.request("listLocalCalendarEvents", WEEK))).toEqual(["연차", "심야 버스"]);
    // The bus arrives after midnight, so the next week has it too.
    expect(titles(app.request("listLocalCalendarEvents", { from: "2027-01-10T15:00:00Z", to: "2027-01-17T15:00:00Z", firstDay: "2027-01-11", lastDay: "2027-01-17" }))).toEqual(["연차", "심야 버스"]);
    // The same days on a Mac that moved to New York: other instants, the same dates.
    const newYork = app.request("listLocalCalendarEvents", { from: "2027-01-11T05:00:00Z", to: "2027-01-12T05:00:00Z", firstDay: "2027-01-11", lastDay: "2027-01-11" });
    expect(newYork.events).toMatchObject([{ title: "연차", time: { allDay: true, firstDay: "2027-01-10", lastDay: "2027-01-11" } }]);
    expect(titles(app.request("listLocalCalendarEvents", { from: "2027-01-12T05:00:00Z", to: "2027-01-13T05:00:00Z", firstDay: "2027-01-12", lastDay: "2027-01-12" }))).toEqual([]);
  });

  it("refuse an end that is not after the start, a day that does not exist, and an empty title, and keep what was there", () => {
    const app = connect();
    const valid = timed("2027-01-05T05:00:00Z", "2027-01-05T06:00:00Z");
    const { id } = app.request("addLocalCalendarEvent", { draft: { title: "치과", time: valid } }).event as LocalCalendarEvent;
    for (const time of [
      timed("2027-01-05T06:00:00Z", "2027-01-05T05:00:00Z"), timed("2027-01-05T05:00:00Z", "2027-01-05T14:00:00+09:00"),
      { allDay: true, firstDay: "2027-01-08", lastDay: "2027-01-07" }, { allDay: true, firstDay: "2027-02-30", lastDay: "2027-02-30" },
    ]) {
      expect(app.request("addLocalCalendarEvent", { draft: { title: "x", time } }), JSON.stringify(time)).toMatchObject({ type: "error", code: "localCalendarInvalid" });
      expect(app.request("updateLocalCalendarEvent", { eventId: id, changes: { time } })).toMatchObject({ type: "error", code: "localCalendarInvalid" });
    }
    expect(app.request("addLocalCalendarEvent", { draft: { title: "  ", time: valid } })).toMatchObject({ type: "error", code: "localCalendarInvalid" });
    expect(app.request("removeLocalCalendarEvent", { eventId: "picky:gone" })).toMatchObject({ type: "error", code: "localCalendarNotFound" });
    expect(app.request("removeLocalCalendarEvent", { eventId: "google:abc" })).toMatchObject({ type: "error", code: "localCalendarInvalid" });
    expect(app.request("listLocalCalendarEvents", WEEK).events).toMatchObject([{ id, title: "치과", time: timed("2027-01-05T05:00:00.000Z", "2027-01-05T06:00:00.000Z") }]);
  });

  it("stay one event when an add is sent again under the same id, with what was sent last", () => {
    const app = connect();
    const draft = { title: "치과", time: timed("2027-01-05T05:00:00Z", "2027-01-05T06:00:00Z"), location: "3층" };
    const first = app.request("addLocalCalendarEvent", { eventId: "picky:mine", draft }).event as LocalCalendarEvent;
    app.request("addLocalCalendarEvent", { eventId: "picky:mine", draft: { ...draft, title: "치과 검진", location: "" } });
    const events = app.request("listLocalCalendarEvents", WEEK).events as LocalCalendarEvent[];
    expect(events).toMatchObject([{ id: "picky:mine", title: "치과 검진", createdAt: first.createdAt }]);
    expect(events[0]).not.toHaveProperty("location");
    expect(app.request("addLocalCalendarEvent", { eventId: "google:abc", draft })).toMatchObject({ type: "error", code: "localCalendarInvalid" });
  });

  it("tell a client that registered localCalendar about every change made by another one", async () => {
    const app = new FakeClient();
    endpoint.connect(app).receive(JSON.stringify({ id: "r1", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "localCalendar"], profile: "desktop" }));
    await network.quiesce();
    expect(app.framesOfType("localCalendarChanged")).toHaveLength(1);
    expect(primary.current.frames.find((frame) => frame.type === "registerAppCapabilities")?.capabilities).not.toContain("localCalendar");

    const cli = connect();
    const { id } = cli.request("addLocalCalendarEvent", { draft: { title: "치과", time: timed("2027-01-05T05:00:00Z", "2027-01-05T06:00:00Z") } }).event as LocalCalendarEvent;
    cli.request("updateLocalCalendarEvent", { eventId: id, changes: { title: "치과 검진" } });
    cli.request("removeLocalCalendarEvent", { eventId: id });
    expect(app.framesOfType("localCalendarChanged")).toHaveLength(4);
    expect(cli.client.framesOfType("localCalendarChanged")).toEqual([]);
  });
});

describe("a picky.db from before these events", () => {
  it("gets their table and keeps what it had", () => {
    database.db.exec("INSERT INTO meeting_excluded_series (ref, title, excluded_at) VALUES ('google:weekly', '주간 회의', 1); DROP TABLE local_calendar_events; DELETE FROM schema_migrations WHERE version >= 35;");
    expect(database.version()).toBe(34);
    database.close();
    startHost();
    expect(database.version()).toBe(35);
    expect(database.db.prepare("SELECT title FROM meeting_excluded_series").get()).toEqual({ title: "주간 회의" });
    const app = connect();
    app.request("addLocalCalendarEvent", { draft: { title: "치과", time: timed("2027-01-05T05:00:00Z", "2027-01-05T06:00:00Z") } });
    expect(titles(app.request("listLocalCalendarEvents", WEEK))).toEqual(["치과"]);
  });
});

describe("contracts/local-calendar", () => {
  it("parses as the Host's commands and events, with no field the schema does not know", () => {
    const folder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../contracts/local-calendar");
    const names = readdirSync(folder).filter((name) => name.endsWith(".json"));
    expect(names).toHaveLength(9);
    for (const name of names) {
      const data = JSON.parse(readFileSync(path.join(folder, name), "utf8")) as { type: string };
      const schema = name.endsWith(".command.json") ? LocalCalendarCommandSchema : data.type === "localCalendarChanged" ? LocalCalendarChangedEventSchema : LocalCalendarCommandResultEventSchema;
      expect(JSON.parse(JSON.stringify(schema.parse(data))), name).toEqual(data);
    }
  });
});
