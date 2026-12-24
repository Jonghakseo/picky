import { describe, expect, it } from "vitest";
import { readPlatform, suggestDeviceName, viewportContent } from "./platform";

const iphoneAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const iPadDesktopAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";

describe("readPlatform", () => {
  it("recognizes an iPhone in Safari", () => {
    const facts = readPlatform({ userAgent: iphoneAgent, maxTouchPoints: 5, standaloneDisplay: false, secureContext: true });
    expect(facts).toMatchObject({ ios: true, standalone: false, deviceName: "iPhone" });
  });

  it("recognizes the Home Screen app from either signal", () => {
    const base = { userAgent: iphoneAgent, maxTouchPoints: 5, secureContext: true };
    expect(readPlatform({ ...base, standaloneDisplay: true }).standalone).toBe(true);
    expect(readPlatform({ ...base, standaloneDisplay: false, navigatorStandalone: true }).standalone).toBe(true);
  });

  it("recognizes an iPad that reports a Mac user agent", () => {
    expect(readPlatform({ userAgent: iPadDesktopAgent, maxTouchPoints: 5, standaloneDisplay: false, secureContext: true })).toMatchObject({
      ios: true,
      deviceName: "iPad",
    });
  });

  it("recognizes Android, and only Android", () => {
    const android = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36";
    const base = { maxTouchPoints: 5, standaloneDisplay: false, secureContext: true };
    expect(readPlatform({ ...base, userAgent: android })).toMatchObject({ android: true, ios: false });
    expect(readPlatform({ ...base, userAgent: iphoneAgent }).android).toBe(false);
    expect(readPlatform({ ...base, maxTouchPoints: 0, userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/157.0 Safari/537.36" }).android).toBe(false);
  });

  it("tells Safari and the Home Screen app on iOS from other iOS browsers, and a Tailscale address from others", () => {
    const base = { maxTouchPoints: 5, standaloneDisplay: false, secureContext: true };
    const homeScreen = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    const chromeIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1";
    expect(readPlatform({ ...base, userAgent: iphoneAgent }).iosSafari).toBe(true);
    expect(readPlatform({ ...base, userAgent: homeScreen, standaloneDisplay: true }).iosSafari).toBe(true);
    expect(readPlatform({ ...base, userAgent: chromeIos }).iosSafari).toBe(false);
    expect(readPlatform({ ...base, maxTouchPoints: 0, userAgent: iPadDesktopAgent }).iosSafari).toBe(false);
    expect(readPlatform({ ...base, userAgent: iphoneAgent, hostname: "mac.tail1234.ts.net" }).tailnet).toBe(true);
    expect(readPlatform({ ...base, userAgent: iphoneAgent, hostname: "calm-river.trycloudflare.com" }).tailnet).toBe(false);
  });

  it("does not take a real Mac for an iPad", () => {
    expect(readPlatform({ userAgent: iPadDesktopAgent, maxTouchPoints: 0, standaloneDisplay: false, secureContext: true }).ios).toBe(false);
  });
});

describe("suggestDeviceName", () => {
  it("names the device, then the browser", () => {
    expect(suggestDeviceName(iphoneAgent)).toBe("iPhone");
    expect(suggestDeviceName("Mozilla/5.0 (Linux; Android 15) Chrome/131.0")).toBe("Android");
    expect(suggestDeviceName("Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36")).toBe("Chrome");
    expect(suggestDeviceName("Mozilla/5.0 (X11; Linux) Firefox/133.0")).toBe("Firefox");
    expect(suggestDeviceName("something else")).toBe("Browser");
  });
});

describe("viewportContent", () => {
  const page = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content";

  it("caps the scale on iOS so a focused field does not zoom the page", () => {
    expect(viewportContent(page, true)).toBe(`${page}, maximum-scale=1`);
    expect(viewportContent("width=device-width, maximum-scale=5", true)).toBe("width=device-width, maximum-scale=1");
  });

  it("leaves the page's own viewport elsewhere, where a cap would stop the pinch", () => {
    expect(viewportContent(page, false)).toBe(page);
  });
});
