import { expect, it } from "vitest";
import { permissionPort, type PermissionSystem } from "./permissions";

it("asks for the microphone alone, follows the switch of Windows, and opens its page", async () => {
  const opened: string[] = [];
  let status: ReturnType<PermissionSystem["microphone"]> = "denied";
  const port = permissionPort({ microphone: () => status, open: async (url) => void opened.push(url) });
  expect(await port.permissions()).toEqual([{ id: "microphone", isGranted: false }]);
  await port.requestPermission("microphone");
  expect(opened).toEqual(["ms-settings:privacy-microphone"]);
  for (status of ["granted", "not-determined", "unknown"] as const) expect(await port.permissions()).toEqual([{ id: "microphone", isGranted: true }]);
  await expect(port.requestPermission("screenRecording")).rejects.toThrow("no permission");
  expect(opened).toHaveLength(1);
});
