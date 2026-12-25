import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { hasNetworkLink } from "./network-link.js";

const address = (value: string, internal = false): NetworkInterfaceInfo[] =>
  [{ address: value, family: value.includes(":") ? "IPv6" : "IPv4", internal, netmask: "", mac: "", cidr: null, scopeid: 0 } as NetworkInterfaceInfo];

describe("hasNetworkLink", () => {
  it("counts a Windows adapter in any language, and not the ones that stay up without a link", () => {
    expect(hasNetworkLink({ "이더넷": address("192.168.0.4") }, "win32")).toBe(true);
    expect(hasNetworkLink({ "Wi-Fi": address("169.254.10.1"), "vEthernet (WSL)": address("172.20.0.1"), "Tailscale": address("100.80.1.2"), "Loopback Pseudo-Interface 1": address("127.0.0.1", true) }, "win32")).toBe(false);
    expect(hasNetworkLink({ "Wi-Fi": address("fe80::1") }, "win32")).toBe(false);
  });

  it("keeps the extension's rule on macOS", () => {
    expect(hasNetworkLink({ en0: address("192.168.0.4") }, "darwin")).toBe(true);
    expect(hasNetworkLink({ utun3: address("100.80.1.2") }, "darwin")).toBe(false);
  });
});
