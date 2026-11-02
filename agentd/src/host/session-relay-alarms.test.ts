/**
 * Alarms moved from the primary to the Host: the relay answers alarm commands itself with the frames the primary sent, and sends
 * every client that registers the list at once and after each change. No daemon sees an alarm command.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, type FakeDaemon } from "./__tests__/session-testkit.js";
import { AlarmService } from "../features/alarms/alarm-service.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import { SqliteAlarmStorage } from "./alarm-storage.js";
import { PickyDatabase } from "./picky-db.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let root: string;
let database: PickyDatabase;
let alarms: AlarmService;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-relay-alarms-"));
  database = new PickyDatabase(path.join(root, "Host", "picky.db"));
  alarms = new AlarmService(new SqliteAlarmStorage(database));
  await alarms.ready;
  const topology = new FakeTopology();
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), alarms, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(async () => {
  alarms.close();
  database.close();
  await rm(root, { recursive: true, force: true });
});

function connect(): { client: FakeClient; send: (frame: object) => void } {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  return { client, send: (frame) => connection.receive(JSON.stringify(frame)) };
}

const command = (id: string, type: string, fields: object = {}) => ({ id, protocolVersion: PROTOCOL_VERSION, type, ...fields });
const register = (id: string) => command(id, "registerAppCapabilities", { capabilities: ["sessionProjectionV2"], profile: "desktop" });
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

describe("alarms on the Host", () => {
  it("sends a registered client the list at once and after a change another client made, and keeps the daemons out", async () => {
    const app = connect();
    app.send(register("r1"));
    await network.quiesce();
    expect(app.client.framesOfType("alarmsUpdated")).toMatchObject([{ alarms: [] }]);

    const cli = connect();
    cli.send(command("a1", "addAlarm", { fireAt: inAnHour(), message: "스트레칭", label: "stretch" }));
    await expect.poll(() => cli.client.framesOfType("ack").length).toBe(1);

    expect(cli.client.frames.map((frame) => frame.type).filter((type) => type === "alarmCommandResult" || type === "ack")).toEqual(["alarmCommandResult", "ack"]);
    expect(cli.client.framesOfType("alarmCommandResult")[0]).toMatchObject({ commandId: "a1", alarm: { message: "스트레칭", label: "stretch", state: "scheduled" }, alarms: [{ message: "스트레칭" }] });
    expect(app.client.framesOfType("alarmsUpdated").at(-1)).toMatchObject({ alarms: [{ message: "스트레칭" }] });
    expect(primary.current.frames.filter((frame) => frame.type === "addAlarm")).toEqual([]);
  });

  it("answers a removal of an unknown alarm with an error the CLI prints", async () => {
    const cli = connect();
    cli.send(command("x1", "removeAlarm", { alarmId: "alarm-missing" }));
    await expect.poll(() => cli.client.framesOfType("error").length).toBe(1);

    expect(cli.client.framesOfType("error")[0]).toMatchObject({ commandId: "x1", message: "Alarm not found: alarm-missing" });
  });
});
