import { REDIRECT_REFERRER_KEY } from "./language.ts";

// Google Tag Manager for the picky.day website only. The Picky app itself
// sends no telemetry; this script never ships inside Picky.app.
//
// The container ID is public (it appears in the page source), so it lives here
// rather than in a git-ignored .env file that a fresh checkout would lack.
// Leave it empty to disable GTM entirely.
const GTM_ID = "GTM-TKJ46NGF";

// Only the production host is measured. Previews (*.picky.day), `astro dev`,
// and `astro preview` load nothing, so test traffic never reaches GA4.
const MEASURED_HOST = "picky.day";

// Team and test browsers opt out once with https://picky.day/?picky_internal=1
// (undo with ?picky_internal=0). The choice stays in this browser's
// localStorage, so its visits and download clicks never reach GA4.
const INTERNAL_KEY = "picky-day:internal";

function isInternalBrowser(): boolean {
	try {
		const url = new URL(location.href);
		const flag = url.searchParams.get("picky_internal");
		if (flag === "1") localStorage.setItem(INTERNAL_KEY, "1");
		if (flag === "0") localStorage.removeItem(INTERNAL_KEY);
		if (flag !== null) {
			url.searchParams.delete("picky_internal");
			history.replaceState(history.state, "", url);
		}
		return localStorage.getItem(INTERNAL_KEY) === "1";
	} catch {
		return false;
	}
}

const enabled = Boolean(GTM_ID) && location.hostname === MEASURED_HOST && !isInternalBrowser();

type DataLayerEvent = Record<string, unknown>;

declare global {
	interface Window {
		dataLayer?: DataLayerEvent[];
	}
}

export function track(event: string, params: DataLayerEvent = {}): void {
	if (!enabled) return;
	window.dataLayer ??= [];
	window.dataLayer.push({ event, ...params });
}

/**
 * The referrer the visitor had before the landing redirect sent them from `/`
 * to `/ko/`, or null when this page view did not come from that redirect.
 * An empty string means the visit was direct. Read once and removed.
 */
function referrerBeforeRedirect(): string | null {
	try {
		const saved = sessionStorage.getItem(REDIRECT_REFERRER_KEY);
		if (saved === null) return null;
		sessionStorage.removeItem(REDIRECT_REFERRER_KEY);
		const { referrer, at } = JSON.parse(saved) as { referrer: string; at: number };
		const cameFromRedirect = document.referrer === "" || new URL(document.referrer).origin === location.origin;
		return cameFromRedirect && Date.now() - at < 30_000 ? referrer : null;
	} catch {
		return null;
	}
}

// gtag() commands queued in the dataLayer are read by the Google tag that GTM
// loads. It must be a function using `arguments`, as in Google's snippet.
function gtag(..._args: unknown[]): void {
	// biome-ignore lint/style/noArguments: the Google tag expects an Arguments object.
	window.dataLayer?.push(arguments as unknown as DataLayerEvent);
}

function loadTagManager(): void {
	if (!enabled) return;
	window.dataLayer ??= [];
	const original = referrerBeforeRedirect();
	if (original !== null) gtag("set", "page_referrer", original);
	window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
	const script = document.createElement("script");
	script.async = true;
	script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GTM_ID)}`;
	document.head.append(script);
}

// Download links point at dl.picky.day, a different host, so GTM's built-in
// link-click trigger would need outbound-link setup. A named event is simpler
// to wire to a GA4 tag: trigger on Custom Event `download_click`.
function trackDownloadClicks(): void {
	for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-download]")) {
		link.addEventListener("click", () => {
			track("download_click", {
				download_location: link.dataset.download || "unknown",
				link_url: link.href,
			});
		});
	}
}

loadTagManager();
trackDownloadClicks();
