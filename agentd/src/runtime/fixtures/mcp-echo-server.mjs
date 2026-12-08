// Minimal stdio MCP server for tests: one `echo` tool that returns its server name.
// Optional arguments after the name: the instructions it sends on connecting, and milliseconds to wait before
// it answers `initialize` (a server that is slow to connect), or a file path: wait until that file exists.
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";

const serverName = process.argv[2] ?? "echo";
const instructions = process.argv[3] || undefined;
const connectAfter = process.argv[4] ?? "0";
const connectDelayMs = Number(connectAfter);
// A path instead of milliseconds: answer `initialize` only once that file exists (a test decides when it connects).
const connectGate = Number.isNaN(connectDelayMs) ? connectAfter : undefined;
function whenConnectAllowed(answer) {
  if (connectGate === undefined) { setTimeout(answer, connectDelayMs); return; }
  if (existsSync(connectGate)) { answer(); return; }
  const poll = setInterval(() => {
    if (!existsSync(connectGate)) return;
    clearInterval(poll);
    answer();
  }, 20);
  // stdin keeps the server alive; once its client closes stdin the server exits instead of polling forever.
  poll.unref();
}
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request.id === undefined) return;
  switch (request.method) {
    case "initialize":
      whenConnectAllowed(() => send({ id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: serverName, version: "1.0.0" }, ...(instructions ? { instructions } : {}) } }));
      return;
    case "tools/list":
      send({ id: request.id, result: { tools: [{ name: "echo", description: "Echo the server name", inputSchema: { type: "object", properties: {} } }] } });
      return;
    case "tools/call":
      send({ id: request.id, result: { content: [{ type: "text", text: `echo from ${serverName}` }] } });
      return;
    case "ping":
      send({ id: request.id, result: {} });
      return;
    default:
      send({ id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  }
});
