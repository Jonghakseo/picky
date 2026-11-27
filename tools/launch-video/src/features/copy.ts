import type { Copy } from "../lib/design";
import { copy as launch } from "../film/copy";
import type { FilmId } from "./timing";

// Words on screen that script.json does not hold. Each is in the tables of
// docs/feature-films.md (sections 4 to 8), approved with the third draft on 2026-11-27.
// English waits for the Korean to be approved, so it repeats the Korean for now.

/** The end card's one small line: what has to be set up, said once (section 3). */
export const endNote: Record<FilmId, Copy> = {
	a: {
		ko: "인증 정보에 로그인을 넣고, Chrome의 원격 디버깅을 한 번 켜 두면 돼요",
		en: "인증 정보에 로그인을 넣고, Chrome의 원격 디버깅을 한 번 켜 두면 돼요",
	},
	b: {
		ko: "폰은 Hub의 웹 접속에서 연결해요. Mac이 깨어 있고 Picky가 실행 중이어야 해요",
		en: "폰은 Hub의 웹 접속에서 연결해요. Mac이 깨어 있고 Picky가 실행 중이어야 해요",
	},
	c: { ko: "캘린더는 Hub의 통합에서 연결해요", en: "캘린더는 Hub의 통합에서 연결해요" },
	d: { ko: "GitHub는 Hub의 통합에서 연결해요", en: "GitHub는 Hub의 통합에서 연결해요" },
};

/** The small words under what the user presses in bars 6 to 8 (D only, section 7). */
export const pressNote: Partial<Record<FilmId, Copy>> = {
	d: { ko: "PR마다 켜요", en: "PR마다 켜요" },
};

export const download = launch.download;
