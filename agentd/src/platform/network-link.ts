/**
 * Whether the computer has a network link a model request could use. One that just woke has none until Wi-Fi is back, and a job started
 * then would fail at once. The rule is the Cron extension's for the Mac (`daemon-runtime.mjs`), which looks at Wi-Fi and Ethernet only,
 * because a VPN keeps its address while the link is gone. Windows names an adapter in the user's language, so there the ones that are no
 * link are left out by name instead: Hyper-V, WSL, virtual machines, and VPNs. An unknown VPN counts as a link, and the job starts.
 */
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

const VIRTUAL_ADAPTER = /^vEthernet|VirtualBox|VMware|Hyper-V|WSL|Docker|Tailscale|ZeroTier|WireGuard|OpenVPN|\bVPN\b|\bTAP\b|Loopback|^Bluetooth/i;

export function hasNetworkLink(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "darwin" && platform !== "win32") return true;
  const isLink = (name: string): boolean => (platform === "darwin" ? /^en\d+$/.test(name) : !VIRTUAL_ADAPTER.test(name));
  return Object.entries(interfaces).some(([name, addresses]) => isLink(name) && (addresses ?? []).some(isRoutable));
}

function isRoutable(entry: NetworkInterfaceInfo): boolean {
  if (entry.internal) return false;
  if (entry.family === "IPv4") return !entry.address.startsWith("169.254.");
  return !/^(?:fe[89ab]|f[cd])/i.test(entry.address);
}
