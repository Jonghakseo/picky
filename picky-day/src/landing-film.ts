// The landing page's first screen: the launch film's wordless loop behind the words, a
// caption that names the scene playing, and a dialog that plays the whole film.
// The loop never has sound. The film opens silent and has a sound button.
// The same dialog plays the feature films from their cards further down the page: every
// button with data-film-open names its film (data-film-src, -poster, -captions, -label).
// Files: public/film/, made by tools/launch-video/studio/web.sh.
//
// Loading: the first screen shows a still picture (CSS, landing.css). The loop is megabytes, so it
// is attached only after the page has loaded, and a slow connection or a narrow screen gets the
// 540p file. The film in the dialog and its poster load when the dialog opens.

type Scene = { verb: string; line: string; said: boolean };

// Seconds each scene of the loop lasts: the cases of tools/launch-video/src/film/Cases.tsx in
// the order of `backdropCases` in Film.tsx, at its backdropRate. Change them together.
const RATE = 0.75;
const LENGTHS = [8, 6, 5, 5.5, 3.5, 5, 3, 4].map((seconds) => seconds / RATE);
const ENDS = LENGTHS.map((_, index) => LENGTHS.slice(0, index + 1).reduce((sum, length) => sum + length, 0));

const hero = document.querySelector<HTMLElement>(".hero");
const backdrop = document.querySelector<HTMLVideoElement>("[data-film-backdrop]");
const caption = document.querySelector<HTMLElement>("[data-film-caption]");
const pause = document.querySelector<HTMLButtonElement>("[data-film-pause]");
const theater = document.querySelector<HTMLDialogElement>("[data-film-theater]");

if (hero && backdrop && caption && pause && theater) {
	const film = theater.querySelector("video")!;
	const sound = theater.querySelector<HTMLButtonElement>("[data-film-sound]")!;
	const scenes = JSON.parse(caption.dataset.scenes ?? "[]") as Scene[];
	const [verb, line] = Array.from(caption.children) as HTMLElement[];
	// People who ask for less motion get the still picture and a play button.
	let wanted = !matchMedia("(prefers-reduced-motion: reduce)").matches;
	let onScreen = true;
	let shown = 0;
	// False until the page's own load is over: the loop must not take bandwidth from it.
	let pageLoaded = document.readyState === "complete";

	// The 1080p loop needs about 1 Mbit/s without a pause. A request that already took long to
	// answer, a connection the browser calls 3g or worse, or Save-Data gets the 540p file.
	const slowConnection = () => {
		const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
		if (connection?.saveData) return true;
		if (connection?.effectiveType && connection.effectiveType !== "4g") return true;
		const page = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
		return page ? page.responseStart - page.requestStart > 450 : false;
	};
	const attach = () => {
		if (backdrop.currentSrc || backdrop.getAttribute("src")) return;
		const small = matchMedia("(max-width: 760px)").matches || slowConnection();
		const source = small ? backdrop.dataset.srcSmall : backdrop.dataset.src;
		if (source) backdrop.src = source;
	};
	const settle = () => {
		if (wanted && onScreen && !theater.open && pageLoaded) {
			attach();
			backdrop.play().catch(() => {});
		} else backdrop.pause();
	};
	const reflect = () => {
		// The button shows what was asked for: while the loop is still on its way it reads as playing.
		hero.dataset.film = wanted ? "playing" : "paused";
		pause.setAttribute("aria-label", (wanted ? pause.dataset.labelPause : pause.dataset.labelPlay) ?? "");
	};
	backdrop.addEventListener("play", reflect);
	backdrop.addEventListener("pause", reflect);

	// The caption changes while one scene whips into the next.
	backdrop.addEventListener("timeupdate", () => {
		const index = Math.max(0, ENDS.findIndex((end) => backdrop.currentTime < end));
		if (index === shown || !scenes[index]) return;
		shown = index;
		caption.toggleAttribute("data-changing", true);
		setTimeout(() => {
			const scene = scenes[shown];
			if (scene && verb && line) {
				verb.textContent = scene.verb;
				line.textContent = scene.line;
				line.dataset.said = String(scene.said);
			}
			caption.toggleAttribute("data-changing", false);
		}, 280);
	});

	pause.addEventListener("click", () => {
		wanted = backdrop.paused;
		// Asked for by hand: no reason to wait for the rest of the page.
		pageLoaded = true;
		settle();
		reflect();
	});
	if (!pageLoaded) {
		addEventListener(
			"load",
			() => {
				// One more beat, so images and scripts that start on load go first.
				setTimeout(() => {
					pageLoaded = true;
					settle();
				}, 300);
			},
			{ once: true },
		);
	}
	// It plays only while the first screen is in view.
	new IntersectionObserver(
		([entry]) => {
			onScreen = (entry?.intersectionRatio ?? 0) >= 0.25;
			settle();
		},
		{ threshold: [0, 0.25, 1] },
	).observe(hero);

	const reflectSound = () => {
		const on = !film.muted && film.volume > 0;
		sound.setAttribute("aria-pressed", String(on));
		const label = sound.querySelector("span");
		if (label) label.textContent = (on ? sound.dataset.labelOff : sound.dataset.labelOn) ?? "";
	};
	// Puts the opener's film in the dialog. Its file, poster, and captions are set only now, so no
	// film costs the page anything until someone asks for it.
	const load = (opener: HTMLElement) => {
		const { filmSrc, filmPoster, filmCaptions, filmCaptionsLabel, filmLabel } = opener.dataset;
		if (!filmSrc) return false;
		if (film.getAttribute("src") !== filmSrc) {
			for (const track of Array.from(film.querySelectorAll("track"))) track.remove();
			film.src = filmSrc;
			if (filmPoster) film.poster = filmPoster;
			else film.removeAttribute("poster");
			if (filmCaptions) {
				// A narrated film opens silent like the others, so its captions are on from the start.
				const track = document.createElement("track");
				track.kind = "captions";
				track.src = filmCaptions;
				track.srclang = document.documentElement.lang || "en";
				track.label = filmCaptionsLabel ?? track.srclang;
				track.default = true;
				film.append(track);
				track.track.mode = "showing";
			}
		}
		if (filmLabel) theater.setAttribute("aria-label", filmLabel);
		return true;
	};
	for (const opener of Array.from(document.querySelectorAll<HTMLElement>("[data-film-open]"))) {
		opener.addEventListener("click", () => {
			if (!load(opener)) return;
			theater.showModal();
			settle();
			film.muted = true;
			film.currentTime = 0;
			reflectSound();
			film.play().catch(() => {});
		});
	}
	sound.addEventListener("click", () => {
		film.muted = !film.muted;
		if (!film.muted && film.volume === 0) film.volume = 1;
	});
	// The player's own volume control changes the same thing.
	film.addEventListener("volumechange", reflectSound);
	theater.querySelector("[data-film-close]")?.addEventListener("click", () => theater.close());
	// A click on the dimmed page around the film closes it.
	theater.addEventListener("click", (event) => {
		if (event.target === theater) theater.close();
	});
	theater.addEventListener("close", () => {
		film.pause();
		settle();
	});

	reflect();
	settle();
}
