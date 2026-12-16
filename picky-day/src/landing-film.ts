import { pageLang } from './language.ts';

// Keep the desk usable without loading a single video, poster or subtitle file.
const theater = document.querySelector<HTMLDialogElement>('[data-film-theater]')!;
const inside = theater.querySelector<HTMLElement>('.inside')!;
const close = inside.querySelector('button')!;
const lang = pageLang();
const ko = lang === 'ko';
const title = theater.getAttribute('aria-label')!;

for (const opener of document.querySelectorAll<HTMLButtonElement>('button[data-film]')) {
	opener.addEventListener('click', () => {
		const main = opener.dataset.film === 'main';
		const base = `/film/${main ? 'film' : `feature-${opener.dataset.film}`}-${lang}`;
		const name = opener.querySelector('h3')?.textContent || title;
		const film = document.createElement('video');
		film.controls = true;
		film.playsInline = true;
		film.setAttribute('aria-label', name);
		film.addEventListener('error', () => {
			const link = document.createElement('a');
			link.href = `${base}.mp4`;
			link.textContent = ko ? '영상 파일 열기' : 'Open video file';
			film.replaceWith(link);
		});
		film.poster = `${base}.${main ? 'jpg' : 'webp'}`;
		const track = document.createElement('track');
		track.kind = 'captions';
		track.label = ko ? '한국어' : 'English';
		track.srclang = lang;
		track.src = `${base}.vtt`;
		// Only the four narrated films need captions on by default. The desk film is kinetic type.
		track.default = !main;
		film.append(track);
		film.src = `${base}.mp4`;
		inside.append(film);
		theater.setAttribute('aria-label', name);
		theater.showModal();
		film.play().catch(() => { /* Native controls remain available if playback is blocked. */ });
	});
}
close.addEventListener('click', () => theater.close());
theater.addEventListener('click', (event) => {
	if (event.target === theater) theater.close();
});
theater.addEventListener('close', () => {
	inside.querySelector('video')?.pause();
	inside.replaceChildren(close);
});
