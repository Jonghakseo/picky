// The landing page's first screen: the launch film's wordless loop behind the words, a
// caption that names the scene playing, and a dialog that plays the whole film.
// The loop never has sound. The film opens silent and has a sound button.
// Files: public/film/, made by tools/launch-video/studio/web.sh.

type Scene = { number: string; verb: string; line: string; said: boolean };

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
	const [number, , verb, line] = Array.from(caption.children) as HTMLElement[];
	// People who ask for less motion get the still picture and a play button.
	let wanted = !matchMedia("(prefers-reduced-motion: reduce)").matches;
	let onScreen = true;
	let shown = 0;

	const settle = () => {
		if (wanted && onScreen && !theater.open) backdrop.play().catch(() => {});
		else backdrop.pause();
	};
	const reflect = () => {
		hero.dataset.film = backdrop.paused ? "paused" : "playing";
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
			if (scene && number && verb && line) {
				number.textContent = scene.number;
				verb.textContent = scene.verb;
				line.textContent = scene.line;
				line.dataset.said = String(scene.said);
			}
			caption.toggleAttribute("data-changing", false);
		}, 280);
	});

	pause.addEventListener("click", () => {
		wanted = backdrop.paused;
		settle();
		reflect();
	});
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
	document.querySelector("[data-film-open]")?.addEventListener("click", () => {
		theater.showModal();
		settle();
		film.muted = true;
		film.currentTime = 0;
		reflectSound();
		film.play().catch(() => {});
	});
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
