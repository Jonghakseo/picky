/** The few words the shell shows by itself, in those of the app's catalog (a test compares them). */
export type Language = "ko" | "en";

export const WORDS = {
  open: { key: "hub.menu.open", en: "Open Picky", ko: "Picky 열기" },
  hideDock: { key: "footer.dock.hide", en: "Hide Dock", ko: "도크 숨기기" },
  showDock: { key: "footer.dock.show", en: "Show Dock", ko: "도크 표시" },
  appearance: { key: "hub.menu.appearance", en: "Appearance", ko: "화면 모양" },
  light: { key: "hub.appearance.light", en: "Light appearance", ko: "라이트 모드" },
  dark: { key: "hub.appearance.dark", en: "Dark appearance", ko: "다크 모드" },
  quit: { key: "common.quit", en: "Quit", ko: "종료" },
} as const;

export const words = (language: Language) => (word: keyof typeof WORDS): string => WORDS[word][language];
