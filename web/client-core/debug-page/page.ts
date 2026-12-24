/** Proves the path from the Host to a browser: the dock as a list, one Pickle's messages as text, and a send box. Not a product screen. */
import { PageClient } from "../src/page/client";
import type { DockState, SessionState } from "../src/page/protocol";

const client = new PageClient();
let selected: string | undefined;
let stopSession = (): void => {};

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`the page has no #${id}`);
  return found as T;
}

function connect(): void {
  const socket = new WebSocket(`ws://${location.host}/pages`);
  socket.addEventListener("open", () => client.opened((text) => socket.send(text)));
  socket.addEventListener("message", (event) => client.receive(String(event.data)));
  socket.addEventListener("close", () => {
    client.closed();
    element("connection").textContent = "client-core is gone, trying again";
    setTimeout(connect, 1_000);
  });
}

function drawDock(dock: DockState): void {
  const ids = dock.entries.flatMap((entry) => (entry.kind === "session" ? [entry.id] : entry.group.memberIds));
  element("dock").replaceChildren(...ids.map((id) => {
    const row = dock.rows[id]!;
    const button = document.createElement("button");
    button.dataset.session = id;
    button.textContent = `${row.unread ? "● " : ""}${row.title} (${row.status})`;
    button.setAttribute("aria-current", String(id === selected));
    button.addEventListener("click", () => open(id));
    return button;
  }));
}

function drawSession(state: SessionState): void {
  const session = state.availability === "ready" ? state.session : undefined;
  element("title").textContent = session?.meta.title ?? state.availability;
  element("messages").replaceChildren(...(session?.messages?.items ?? []).map((message) => {
    const item = document.createElement("li");
    item.textContent = `${message.kind}: ${message.text ?? message.errorMessage ?? ""}`;
    return item;
  }));
}

function open(sessionId: string): void {
  selected = sessionId;
  stopSession();
  stopSession = client.subscribe(`session/${sessionId}`, drawSession);
  void client.command("session.markRead", { sessionId });
  const dock = client.state("dock");
  if (dock) drawDock(dock);
}

client.subscribe("connection", (state) => {
  element("connection").textContent = `Host: ${state.status}, sessions: ${state.sessions}`;
});
client.subscribe("dock", drawDock);
element<HTMLFormElement>("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = element<HTMLInputElement>("text");
  if (!selected || !input.value) return;
  void client.command("session.send", { sessionId: selected, kind: "followUp", text: input.value }).then((outcome) => {
    if (outcome.ok) input.value = "";
    element("result").textContent = outcome.ok ? "sent" : `${outcome.error.uncertain ? "unknown outcome" : "refused"}: ${outcome.error.message}`;
  });
});
connect();
