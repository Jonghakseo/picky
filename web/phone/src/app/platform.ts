/**
 * Browser facts the shell branches on: iOS (push and installation differ),
 * Home Screen mode, secure context, and the name this device suggests when
 * pairing.
 */
export interface PlatformFacts {
  ios: boolean;
  /** Android, where Chrome may hide a notification as possible spam (the settings screen says how to show it). */
  android: boolean;
  standalone: boolean;
  /**
   * Safari or the Home Screen app on iOS, whose lookups iCloud Private Relay and Limit IP Address Tracking can send past
   * Tailscale's MagicDNS (tailscale/tailscale#19147). Chrome, Firefox and Edge on iOS name themselves and are not.
   */
  iosSafari: boolean;
  /** The page came from a Tailscale address (`*.ts.net`): the phone needs Tailscale on to reach the Mac. */
  tailnet: boolean;
  secureContext: boolean;
  deviceName: string;
}

interface PlatformInput {
  userAgent: string;
  /** iPadOS 13+ reports a Mac user agent; a touch-capable "Mac" is an iPad. */
  maxTouchPoints: number;
  standaloneDisplay: boolean;
  /** Safari's non-standard flag, the only signal in older iOS versions. */
  navigatorStandalone?: boolean;
  secureContext: boolean;
  /** `location.hostname`. */
  hostname?: string;
}

export function readPlatform(input: PlatformInput): PlatformFacts {
  const agent = input.userAgent;
  const iPadDesktopMode = /Macintosh/.test(agent) && input.maxTouchPoints > 1;
  const ios = /iPhone|iPad|iPod/.test(agent) || iPadDesktopMode;
  const standalone = input.standaloneDisplay || input.navigatorStandalone === true;
  return {
    ios,
    android: !ios && /Android/.test(agent),
    standalone,
    // The Home Screen app's agent has no `Safari/` token; another browser on iOS adds its own name.
    iosSafari: ios && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(agent) && (standalone || /Safari\//.test(agent)),
    tailnet: isTailnetHost(input.hostname ?? ""),
    secureContext: input.secureContext,
    deviceName: suggestDeviceName(agent, iPadDesktopMode),
  };
}

/**
 * The viewport meta's content for this device. iOS zooms the page into a field under 16px when it takes focus, and the
 * composer is 14px (styles/phone.css). `maximum-scale=1` stops that zoom, while Safari since iOS 10 still lets a pinch
 * zoom past it. Elsewhere the same setting would stop the pinch too, so other devices keep the page's own content.
 */
export function viewportContent(content: string, ios: boolean): string {
  if (!ios) return content;
  const parts = content
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !/^maximum-scale\s*=/i.test(part));
  return [...parts, "maximum-scale=1"].join(", ");
}

export function isTailnetHost(hostname: string): boolean {
  return /\.ts\.net\.?$/i.test(hostname);
}

/** Prefilled in the pairing form; the user can overwrite it. */
export function suggestDeviceName(userAgent: string, iPadDesktopMode = false): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent) || iPadDesktopMode) return "iPad";
  if (/Android/.test(userAgent)) return "Android";
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return "Browser";
}

export function currentPlatform(): PlatformFacts {
  const media = globalThis.matchMedia?.("(display-mode: standalone)");
  return readPlatform({
    userAgent: globalThis.navigator?.userAgent ?? "",
    maxTouchPoints: globalThis.navigator?.maxTouchPoints ?? 0,
    standaloneDisplay: media?.matches ?? false,
    navigatorStandalone: (globalThis.navigator as { standalone?: boolean } | undefined)?.standalone,
    secureContext: globalThis.isSecureContext ?? false,
    hostname: globalThis.location?.hostname ?? "",
  });
}
