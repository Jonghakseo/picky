import "./analytics.ts";

// Shows the current stable version next to the download button. latest.json is
// written by scripts/publish-r2-release.sh on every stable release; the button
// still works without it.
type Latest = { version?: string; dmg?: string };

const label = document.querySelector<HTMLElement>("[data-version]");

fetch("https://dl.picky.day/latest.json", { cache: "no-store" })
	.then((response) => (response.ok ? (response.json() as Promise<Latest>) : null))
	.then((latest) => {
		if (!latest?.version || !label) return;
		label.textContent = `Version ${latest.version} · `;
	})
	.catch(() => {});
