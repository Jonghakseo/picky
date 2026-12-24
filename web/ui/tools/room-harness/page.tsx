/**
 * One conversation room on made-up data, for the checks beside this file. `harness.show` draws other messages or other fields of the view
 * model; `harness.read` holds the reading positions the room reported.
 */
import { render } from "preact";
import "../../src/styles/tokens.css";
import "../../src/styles/desktop-tokens.css";
import "../../src/styles/desktop-fonts.css";
import "../../src/styles/base.css";
import "../../src/room/styles/room.css";
import "./page.css";
import type { PickyAgentSession } from "@src/protocol";
import type { RoomActions, RoomViewModel } from "../../src/room/contract";
import { RoomView } from "../../src/room/RoomView";

const query = new URLSearchParams(location.search);
document.documentElement.style.setProperty("--hud-font-scale", query.get("scale") ?? "1");
const at = "2026-12-20T03:00:00.000Z";
const session = (texts: readonly string[]): PickyAgentSession => ({
  id: "one", title: "Room", status: "completed", createdAt: at, updatedAt: at, logs: [], tools: [], artifacts: [], changedFiles: [],
  messages: texts.map((text, index) => ({ id: `m${index}`, kind: index % 2 === 0 ? "user_text" : "agent_text", text, createdAt: at, originatedBy: "user" })),
}) as unknown as PickyAgentSession;
let vm: RoomViewModel = {
  room: { id: "one", kind: "pickle", title: "Room", status: "completed", unread: false, pinned: false, archived: false, groupIds: [], pendingQuestion: false, backgroundTasks: 0 },
  session: session(["hi", "hello"]), loading: false, macConnected: true, online: true, dictation: { available: false, reason: "macUnavailable" }, locale: "en", layout: "wide",
  ...(query.get("markdown") === "mac" ? { markdown: "mac" as const } : {}),
};
const read: string[] = [];
const refused = async () => ({ ok: false as const, error: { code: "invalid" as const, message: "" } });
const actions = {
  command: refused, query: refused, upload: async () => { throw new Error("no uploads"); }, uploadUrl: String, dictate: async () => { throw new Error("no voice"); }, fileMeta: async () => { throw new Error("no files"); },
  fileUrl: String, openFile() {}, openExternal() {}, back() {}, openRoom() {}, loadDraft: () => "", saveDraft() {}, loadReadPosition: () => read.at(-1), saveReadPosition: (id: string) => void read.push(id),
} as unknown as RoomActions;
const draw = (): void => render(<RoomView vm={vm} actions={actions} />, document.getElementById("root")!);
Object.assign(globalThis, {
  harness: {
    read,
    show({ texts, ...more }: Partial<RoomViewModel> & { texts?: string[] }) {
      vm = { ...vm, ...more, ...(texts ? { session: session(texts) } : {}), room: { ...vm.room, ...more.room } };
      if (more.session) vm.session = { ...session(["hi", "hello"]), ...more.session };
      draw();
    },
  },
});
draw();
document.documentElement.dataset.ready = "yes";
