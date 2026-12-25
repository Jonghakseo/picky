/** The few words the shell shows by itself, in those of the app's catalog (a test compares them). */
export type Language = "ko" | "en";

export const WORDS = {
  open: { key: "hub.menu.open", en: "Open Picky", ko: "Picky 열기" },
  hideDock: { key: "footer.dock.hide", en: "Hide Dock", ko: "도크 숨기기" },
  showDock: { key: "footer.dock.show", en: "Show Dock", ko: "도크 표시" },
  appearance: { key: "hub.menu.appearance", en: "Appearance", ko: "화면 모양" },
  light: { key: "hub.appearance.light", en: "Light appearance", ko: "라이트 모드" },
  dark: { key: "hub.appearance.dark", en: "Dark appearance", ko: "다크 모드" },
  folderTitle: { key: "hud.folderPicker.title", en: "Choose a Working Folder", ko: "작업 폴더 선택" },
  newPickle: { key: "hud.folderPicker.start", en: "Start", ko: "시작" },
  continuePickle: { key: "hud.workingFolder.panel.prompt", en: "Continue", ko: "이어가기" },
  importTitle: { key: "hub.meetings.import.panel.title", en: "Import File", ko: "파일 가져오기" },
  importPrompt: { key: "hub.meetings.import.panel.prompt", en: "Import", ko: "가져오기" },
  quit: { key: "common.quit", en: "Quit", ko: "종료" },
  restart: { key: "common.restart", en: "Restart", ko: "재시작" },
} as const;

export const words = (language: Language) => (word: keyof typeof WORDS): string => WORDS[word][language];
