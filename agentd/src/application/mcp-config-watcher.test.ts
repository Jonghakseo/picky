import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { McpConfigWatcher } from "./mcp-config-watcher.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function watched(initial?: string) {
  const dir = await mkdtemp(join(tmpdir(), "picky-mcp-watch-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "mcp.json");
  if (initial !== undefined) await writeFile(configPath, initial);
  const onChange = vi.fn();
  const watcher = new McpConfigWatcher({ configPath: () => configPath, onChange, debounceMs: 20 });
  watcher.start();
  cleanups.push(() => watcher.stop());
  return { dir, configPath, onChange, watcher };
}

// The system delivers file events late on a busy machine; waitFor gives up after 1s by default.
const eventually = (assertion: () => void) => vi.waitFor(assertion, { timeout: 15_000 });
const quietPeriod = () => new Promise((resolve) => setTimeout(resolve, 250));

it("announces a file created after start, an edit, and an atomic save, once each", { timeout: 60_000 }, async () => {
  const { dir, configPath, onChange } = await watched();

  await writeFile(configPath, '{"mcpServers":{}}');
  await eventually(() => expect(onChange).toHaveBeenCalledTimes(1));

  await writeFile(configPath, '{"mcpServers":{"a":{"url":"https://a.example/mcp"}}}');
  await eventually(() => expect(onChange).toHaveBeenCalledTimes(2));

  const temp = join(dir, ".mcp.json.tmp");
  await writeFile(temp, '{"mcpServers":{"b":{"url":"https://b.example/mcp"}}}');
  await rename(temp, configPath);
  await eventually(() => expect(onChange).toHaveBeenCalledTimes(3));

  await quietPeriod();
  expect(onChange).toHaveBeenCalledTimes(3);
});

it("stays silent when the file is rewritten with the same content or a sibling file changes", async () => {
  const content = '{"mcpServers":{}}';
  const { dir, configPath, onChange } = await watched(content);

  await writeFile(configPath, content);
  await writeFile(join(dir, "settings.json"), "{}");
  await quietPeriod();

  expect(onChange).not.toHaveBeenCalled();
});

it("announces its own write at once and does not repeat it when the watcher catches up", async () => {
  const { configPath, onChange, watcher } = await watched('{"mcpServers":{}}');

  await writeFile(configPath, '{"mcpServers":{"a":{"url":"https://a.example/mcp"}}}');
  expect(watcher.check()).toBe(true);
  expect(onChange).toHaveBeenCalledTimes(1);

  await quietPeriod();
  expect(onChange).toHaveBeenCalledTimes(1);
});
