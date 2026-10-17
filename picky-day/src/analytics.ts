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
const enabled = Boolean(GTM_ID) && location.hostname === MEASURED_HOST;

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

function loadTagManager(): void {
	if (!enabled) return;
	window.dataLayer ??= [];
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
