import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { McpConfigWatcher, type McpConfigWatcherOptions } from "./mcp-config-watcher.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function watched(initial?: string, options: Partial<McpConfigWatcherOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "picky-mcp-watch-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, "mcp.json");
  if (initial !== undefined) await writeFile(configPath, initial);
  const onChange = vi.fn();
  const watcher = new McpConfigWatcher({ configPath: () => configPath, onChange, debounceMs: 20, recheckMs: 50, ...options });
  watcher.start();
  cleanups.push(() => watcher.stop());
  return { dir, configPath, onChange, watcher };
}

const quietPeriod = () => new Promise((resolve) => setTimeout(resolve, 250));

it("announces a file created after start, an edit, and an atomic save, once each", async () => {
  const { dir, configPath, onChange } = await watched();

  await writeFile(configPath, '{"mcpServers":{}}');
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

  await writeFile(configPath, '{"mcpServers":{"a":{"url":"https://a.example/mcp"}}}');
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));

  const temp = join(dir, ".mcp.json.tmp");
  await writeFile(temp, '{"mcpServers":{"b":{"url":"https://b.example/mcp"}}}');
  await rename(temp, configPath);
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));

  await quietPeriod();
  expect(onChange).toHaveBeenCalledTimes(3);
});

it("announces a change the directory watcher never reported, once", async () => {
  const { configPath, onChange } = await watched('{"mcpServers":{}}', { watchDirectory: () => () => {} });

  await writeFile(configPath, '{"mcpServers":{"a":{"url":"https://a.example/mcp"}}}');
  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));

  await quietPeriod();
  expect(onChange).toHaveBeenCalledTimes(1);
});

it("hears a change from the directory watcher without waiting for the next reread", async () => {
  const { configPath, onChange } = await watched('{"mcpServers":{}}', { recheckMs: 60_000 });

  // A change made before the watcher runs is lost, so keep changing the file until one is heard.
  let edit = 0;
  await vi.waitFor(async () => {
    if (onChange.mock.calls.length === 0) await writeFile(configPath, JSON.stringify({ mcpServers: {}, edit: ++edit }));
    expect(onChange).toHaveBeenCalled();
  }, { timeout: 4_000, interval: 100 });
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
