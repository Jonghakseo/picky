import type { Copy } from "../lib/design";

// Words on screen. Lines without a note are the approved copy in
// assets/screenshots/copy.json, design/UX_WRITING.md, or the public guides.
// Lines marked NEW were approved with the brief on 2026-11-10.
export const copy = {
	capture: { ko: "캡처하고", en: "Capture." }, // NEW
	paste: { ko: "붙여넣고", en: "Paste." }, // NEW
	explain: { ko: "설명하고", en: "Explain." }, // NEW
	typed: {
		ko: "이 표에서 거래처별 매출 합계를 보고 싶어. 지금 삽입 메뉴를 열어 둔 상태인데, 여기서 뭘 눌러야 하는지 모르겠어. 첨부한 화면을 보면",
		en: "I want the sales total per client in this sheet. The Insert menu is open right now, but I can't tell which item to click. In the attached screenshot",
	},
	dont: { ko: "캡처해서 붙여넣지 마세요.", en: "Skip the screenshot." },
	justAsk: { ko: "그냥 물어보세요.", en: "Just ask." },
	ask: { ko: "물어보세요", en: "Ask." }, // NEW
	haveItDone: { ko: "요청하세요", en: "Have it done." }, // NEW, the Korean changed from 부탁하세요 on 2026-11-10
	handOff: { ko: "맡겨두세요", en: "Hand it off." }, // NEW
	sayAsk: { ko: "거래처별 매출 합계를 보려면 어디 눌러?", en: "Where do I click for sales per client?" },
	factAsk: { ko: "답은 화면 위에 바로", en: "Answers on the screen" },
	sayTranslate: { ko: "이 페이지 한국어로 보여줘", en: "Show this page in English" }, // NEW
	factTranslate: { ko: "원문 자리에 그대로", en: "In place of the original" }, // NEW
	sayApp: { ko: "이 세 가지, 미리 알림에 추가해줘", en: "Add these three to Reminders" }, // NEW
	factApp: { ko: "내 포인터는 그대로", en: "Your pointer stays put" }, // NEW
	sayPickle: { ko: "피클로 견적서 세 개 비교해줘", en: "Have a Pickle compare the three quotes" },
	factPickle: { ko: "조사는 맡겨두고, 문서는 계속 쓰세요", en: "Let the research run. Keep writing." },
	sayFollowUp: { ko: "이 조건도 추가해줘.", en: "Include this condition too." },
	sayCode: { ko: "결제 버튼 안 눌리는 거 고쳐줘", en: "Fix the checkout button that won’t click" }, // NEW
	factCode: { ko: "고친 코드는 diff로 검토", en: "Review the diff in Picky" },
	factMeeting: { ko: "회의방에 봇 없이", en: "No bot in the call" }, // NEW
	saySchedule: { ko: "매일 오전 9시에 어제 매출 요약해줘", en: "Summarize yesterday’s sales every day at 9" },
	factSchedule: { ko: "정한 때에 수신함으로", en: "In your inbox, on time" }, // NEW
	factPhone: { ko: "밖에서도,\n기다리는 질문에 답하세요", en: "Answer a waiting question\nfrom your phone" },
	sayAlarm: { ko: "6시 50분에 퇴근하라고 알려줘", en: "Tell me to leave at 6:15" },
	setup: { ko: "쓰던 ChatGPT·Claude 계정 그대로", en: "With the ChatGPT or Claude account you already have" }, // NEW
	steps: { ko: "AI 연결|Mac 권한|첫 요청", en: "Connect AI|Mac permissions|First request" },
	category: { ko: "보고 있는 화면에서 바로 묻는 Mac 앱", en: "A Mac app for asking about what is on your screen" },
	download: { ko: "macOS용 다운로드", en: "Download for macOS" },
} satisfies Record<string, Copy>;

// The menu bar clock of each case's shots: the day the film follows. Each language was
// shot on its own, so the minutes differ, and so does the alarm's time.
export const clock = {
	ask: { ko: "오전 9:13", en: "9:48 AM" },
	translate: { ko: "오전 9:18", en: "9:49 AM" },
	app: { ko: "오전 11:21", en: "11:52 AM" },
	pickle: { ko: "오후 1:25", en: "1:55 PM" },
	code: { ko: "오후 2:29", en: "2:58 PM" },
	meeting: { ko: "오후 3:33", en: "3:59 PM" },
	schedule: { ko: "오후 4:41", en: "4:05 PM" },
	phone: { ko: "오후 5:30", en: "5:30 PM" },
	alarm: { ko: "오후 6:50", en: "6:15 PM" },
} satisfies Record<string, Copy>;
