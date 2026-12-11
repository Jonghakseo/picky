import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { GATEWAY_FAMILY_ATTEMPT_TIMEOUT_MS, applyGatewayNetworkDefaults } from "./network-defaults.js";

describe("the gateway's connection attempt timeout", () => {
  const original = net.getDefaultAutoSelectFamilyAttemptTimeout();
  afterEach(() => net.setDefaultAutoSelectFamilyAttemptTimeout(original));

  it.each([
    ["no flags", [], undefined, true],
    ["autoselection only turned on", ["--network-family-autoselection"], undefined, true],
    ["a timeout on the command line", ["--network-family-autoselection-attempt-timeout=700"], undefined, false],
    ["a timeout in NODE_OPTIONS", [], "--network-family-autoselection-attempt-timeout=700", false],
    ["a timeout written with underscores", [], "--network_family_autoselection_attempt_timeout=700", false],
    ["autoselection turned off", ["--no-network-family-autoselection"], undefined, false],
  ] as const)("%s", (_label, execArgv, nodeOptions, applied) => {
    net.setDefaultAutoSelectFamilyAttemptTimeout(250);
    const result = applyGatewayNetworkDefaults(execArgv, nodeOptions);
    expect(result.applied).toBe(applied);
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(applied ? GATEWAY_FAMILY_ATTEMPT_TIMEOUT_MS : 250);
  });
});
