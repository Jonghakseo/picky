// Words and authored markup of the home page desk (`/` and `/ko/`), shared by
// HomeDesk.astro (server) and home.js (browser). Every HTML string here is
// written by us; nothing a visitor types goes through it.
import { ic, smile } from "./icons.js";

export type Lang = "ko" | "en";

/** One object on the desk. `art` and `detail` are authored HTML. */
export interface DeskItem {
	name: "photo" | "memo" | "ticket" | "folder";
	label: string;
	ask: string;
	result: string;
	note: string;
	keepsake: string;
	art: string;
	detail: string;
}

const doodle = (view: string, d: string, cls: string) =>
	`<svg aria-hidden="true" class="draw ${cls}" viewBox="0 0 ${view}" preserveAspectRatio="${cls === 'circle' ? 'none' : 'xMidYMid meet'}" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="${d}"/></svg>`;

export const doodles = {
	circle: doodle("240 148", "M199 22C161 5 80 6 41 28C-14 60 7 115 72 131C138 148 220 119 231 77C243 27 158 -3 68 23", "circle"),
	star: doodle("68 68", "M34 4Q36 31 64 33Q37 32 32 64Q32 39 5 34Q30 33 34 4Z", "star"),
	arrow: doodle("118 88", "M112 77C66 84 21 53 58 39C96 29 61 87 9 10M9 10 10 30M9 10 29 14", "curve"),
	rays: doodle("80 72", "M9 35Q11 26 18 7M29 45Q47 25 58 17M43 63Q58 56 72 55", "rays"),
	underline: doodle("267 30", "M5 21Q115 -3 260 11Q152 10 100 25", "underline"),
	tag: '<span class="cursor-tag" aria-hidden="true"><img src="/desk/mac-arrow.svg" alt=""><img src="/desk/picky-cursor-normal.svg" alt=""></span>',
};

export const app = (name: 'Reminders' | 'Mail') => `<img class="app-icon" src="/desk/${name}.svg" alt="">`;
export const dotBar = '<span class="traffic" aria-hidden="true"><i></i><i></i><i></i></span>';

const { underline } = doodles;

// The inline answer and the cursor card show the same unsent message.
export const draft = {
	ko: '네, 팀장님. 목요일 오후 3시까지 실적표 보내드리겠습니다. 금요일 오전 10시에 뵙겠습니다.',
	en: 'Hi Minji, I’ll send my sales report by 3 PM Thursday. See you Friday at 10 AM.',
};

const ko = {
	home: "Picky 맨 위로",
	menu: "메뉴",
	nav: { try: "직접 체험", mail: "업무 메일", stories: "활용 사례", faq: "궁금한 점", guides: "가이드" },
	switchLang: { code: "en", href: "/", label: "English" },
	navGet: "다운로드",
	get: "Mac용 다운로드",
	watch: "30초 영상 보기",
	hero: {
		lead: "이제 Mac에선",
		word: "이거",
		wordLabel: "이거",
		tail: "가 통해요.",
		body: "화면에서 콕 짚고, 말이나 글로 부탁하세요.<br>커서 옆 Picky가 그 자리에서 답해요.",
		desktopTip: "사진에 동그라미를 그리거나 눌러보세요",
		touchTip: "사진이나 메모를 눌러보세요",
	},
	objectLabel: (label: string, ask: string) => `${label} 데모: ${ask}`,
	items: [
		{
			name: "photo",
			label: "사진",
			ask: "이거 어디서 찍은 거야?",
			result: "후지산이 보이네요.",
			note: "벚꽃 너머로 이런 풍경을 보려면 가와구치호 북쪽 산책로를 추천해요.",
			keepsake: `<span class="pin-label">${ic("pin")}일본 · 후지산</span>`,
			art: '<span class="print"><img src="/desk/fuji.webp" alt="벚꽃과 후지산"><span>Japan, in spring <b>♡</b></span></span>',
			detail: `<div class="place">${ic("pin")} 일본 · 후지산</div>`,
		},
		{
			name: "memo",
			label: "메모",
			ask: "이거 세 개, 미리 알림에 넣어줘.",
			result: "여행 목록에 3개를 추가했어요.",
			note: "",
			keepsake: `<span class="list-label">${app("Reminders")}미리 알림 <b>3</b></span>`,
			art: `<span class="post"><strong>여행 전 할 일${underline}</strong><span>환전하기</span><span>eSIM 사기</span><span>짐 싸기</span><i>☺</i></span>`,
			detail: `<div class="tasks"><b>${app("Reminders")} 미리 알림</b><span>환전하기</span><span>eSIM 사기</span><span>짐 싸기</span></div>`,
		},
		{
			name: "ticket",
			label: "항공권",
			ask: "이거 캘린더에 추가해줘.",
			result: "도쿄행 비행 일정을 추가했어요.",
			note: "",
			keepsake: '<span class="calendar-label"><small>4월</small>12</span>',
			art: boardingPass(),
			detail: '<div class="event"><div>4월 <b>12</b></div><span>인천 → 도쿄 하네다<small>08:20 탑승 · PA 208 · 18A</small></span></div>',
		},
		{
			name: "folder",
			label: "폴더",
			ask: "이거 도시별로 정리해줘.",
			result: "사진 24장을 도시별로 나눴어요.",
			note: "",
			keepsake: '<span class="sorted-label"><b>도쿄</b><b>교토</b><b>후지카와구치코</b></span>',
			art: folder("교토의 골목", "도쿄 시내", "일본 여행"),
			detail: '<div class="files"><b>도쿄 <span>12장</span></b><b>교토 <span>8장</span></b><b>후지카와구치코 <span>4장</span></b></div>',
		},
	] as DeskItem[],
	demo: { label: "화면을 가리켜 부탁하기", example: "Picky 체험", again: "다시 보기", close: "닫기" },
	mail: {
		hand: "휴가 다녀온 월요일 아침",
		title: "“이거, 그래서<br>난 뭐 하면 돼?”",
		body: "회의는 미뤄졌는데, 자료 마감도 바뀐 걸까요?<br>오간 메일을 화면에 띄워두고 물어보세요.",
		promptsLabel: "업무 메일 예시로 체험하기",
		threadLabel: "예시 메일",
		inbox: "받은 편지함",
		subject: "이번 주 팀 회의 일정",
		messages: [
			["김민지 팀장", "09:10", '이번 주 회의는 <mark class="old">목요일 오후 2시</mark>예요. 실적표는 <mark class="old">수요일</mark>까지 보내주세요.'],
			["박지훈", "09:24", "목요일은 전사 교육이 있어서요. 금요일은 어떠세요?"],
			["김민지 팀장", "09:41", '그럼 <mark class="meeting">금요일 오전 10시</mark>에 뵐게요. <mark class="due">실적표는 목요일 오후 3시까지</mark> 각자 제게 보내주세요. 회의실은 제가 잡을게요.'],
		],
		examples: [
			{
				label: "내 할 일",
				key: "todo",
				answer: "<strong>목요일 오후 3시까지 실적표 보내기</strong><p>김민지 팀장님께 보내세요. 회의실은 팀장님이 예약해요.</p>",
			},
			{
				label: "바뀐 일정",
				key: "schedule",
				answer: `<div class="change"><b>회의</b><s>목요일 오후 2시</s>${ic("arrow")}금요일 오전 10시</div><div class="change"><b>실적표</b><s>수요일</s>${ic("arrow")}목요일 오후 3시</div>`,
			},
			{
				label: "답장 초안",
				key: "draft",
				answer: `<p>${draft.ko}</p>`,
			},
		],
	},
	stories: {
		title: `다음엔 <span>이거${underline}</span> 해줘.`,
		bill: "견적서",
		reviewAlt: "Picky 코드 리뷰 창",
		length: "0:50",
		films: [
			{ id: "a", category: "서류 발급", title: "재직증명서 하나만 떼줘.", body: "Chrome에서 신청서를 채우고 PDF를 내려받아요." },
			{ id: "b", category: "견적 비교", title: "그래서 어디가 더 싸?", body: "견적서를 비교하고, 확인이 필요하면 폰으로 물어봐요." },
			{ id: "c", category: "회의 기록", title: "우리 뭐 하기로 했지?", body: "회의방에 봇 없이 기록하고, 할 일을 골라 맡겨요." },
			{ id: "d", category: "코드 리뷰", title: "리뷰 들어오면 반영해줘.", body: "PR에 새 리뷰가 달리거나 CI가 실패하면 피클이 이어서 처리해요." },
		],
	},
	away: {
		hand: "Mac을 두고 나왔어도,",
		title: "“아, 이거 하나만 더.”",
		body: "견적 비교를 맡겼는데 중요한 조건이 생각났나요? 연결한 폰에서 같은 피클에 한마디만 덧붙이세요.",
		link: "폰으로 이어가는 방법",
		phoneAlt: "피클에 전달한 견적 비교 조건",
		scribble: "수정 2회 기준으로",
	},
	faqTitle: "잠깐, 이것도<br>궁금해요.",
	faqs: [
		["Picky는 무료인가요?", "네, 무료예요. 내려받아 바로 쓸 수 있어요. AI 사용 요금과 한도는 연결한 ChatGPT나 Claude 구독을 따라요.", "download/", "다운로드"],
		["Picky가 내 데이터를 수집하나요?", "아니요. Picky 앱은 사용 기록이나 분석 데이터를 보내지 않고, 대화 기록은 내 Mac에 저장돼요. 요청과 함께 포함한 화면은 연결한 AI 서비스로 전송돼요. 보낼 화면은 파란 테두리로 확인하고, 원치 않는 화면은 뺄 수 있어요.", "privacy/", "개인정보 처리 안내"],
		["어떤 Mac에서 쓸 수 있나요?", "macOS 14.2 이상이 설치된 Apple silicon Mac이 필요해요. Picky를 응용 프로그램 폴더에 넣고 실행한 뒤 AI 계정을 연결하고 Mac 권한을 설정하세요.", "docs/getting-started/", "처음 시작하기"],
		["사용하던 AI 계정을 연결할 수 있나요?", "네. ChatGPT Plus·Pro 또는 Claude Pro·Max 계정을 연결해서 써요. Picky 계정을 따로 만들 필요는 없어요. AI 서비스의 요금과 사용 한도는 해당 구독을 따라요.", "docs/getting-started/", "계정 연결 방법"],
		["맡겨둔 일을 바꾸거나 멈출 수 있나요?", "도크에서 해당 피클을 열고 진행 상황을 확인하세요. 중간에 지시를 추가하거나 작업을 중지할 수 있어요.", "guides/beginner/follow-up-steer/", "작업 중 지시하기"],
		["폰에서 이어가려면 어떻게 하나요?", "Mac에서 원격 접속을 설정하고 폰을 연결하세요. 폰에서 작업을 확인하는 동안 Mac이 깨어 있고 Picky가 실행 중이어야 해요.", "guides/advanced/phone-access/", "폰 연결하기"],
	],
	end: { highFive: "Picky와 하이파이브", title: `첫 <span>‘이거’${doodles.circle}</span>는<br>무엇이 될까요?` },
	spec: "Apple silicon · macOS 14.2 이상",
	footer: { docs: "시작하기", guides: "가이드", blog: "블로그", updates: "업데이트", privacy: "개인정보 처리 안내" },
};

type DeskCopy = typeof ko;

const en: DeskCopy = {
	home: "Back to top of Picky",
	menu: "Menu",
	nav: { try: "Try it", mail: "Work email", stories: "In action", faq: "FAQ", guides: "Guides" },
	switchLang: { code: "ko", href: "/ko/", label: "한국어" },
	navGet: "Download",
	get: "Download for Mac",
	watch: "Watch the 30s film",
	hero: {
		lead: "Your Mac gets",
		word: "“this”",
		wordLabel: "this",
		tail: " now.",
		body: "Point at anything on screen, then ask by voice or text.<br>Picky answers right there, next to your cursor.",
		desktopTip: "Circle the photo or click it",
		touchTip: "Tap the photo or the note",
	},
	objectLabel: (label, ask) => `${label} demo: ${ask}`,
	items: [
		{
			name: "photo",
			label: "Photo",
			ask: "Where was this taken?",
			result: "That’s Mount Fuji.",
			note: "For this view through the cherry blossoms, try the walking path on the north shore of Lake Kawaguchi.",
			keepsake: `<span class="pin-label">${ic("pin")}Mt. Fuji, Japan</span>`,
			art: '<span class="print"><img src="/desk/fuji.webp" alt="Cherry blossoms and Mount Fuji"><span>Japan, in spring <b>♡</b></span></span>',
			detail: `<div class="place">${ic("pin")} Mt. Fuji, Japan</div>`,
		},
		{
			name: "memo",
			label: "Note",
			ask: "Add these three to Reminders.",
			result: "Added 3 items to your Trip list.",
			note: "",
			keepsake: `<span class="list-label">${app("Reminders")}Reminders <b>3</b></span>`,
			art: `<span class="post"><strong>Before the trip${underline}</strong><span>Exchange cash</span><span>Get an eSIM</span><span>Pack</span><i>☺</i></span>`,
			detail: `<div class="tasks"><b>${app("Reminders")} Reminders</b><span>Exchange cash</span><span>Get an eSIM</span><span>Pack</span></div>`,
		},
		{
			name: "ticket",
			label: "Boarding pass",
			ask: "Add this to my calendar.",
			result: "Added your flight to Tokyo.",
			note: "",
			keepsake: '<span class="calendar-label"><small>APR</small>12</span>',
			art: boardingPass(),
			detail: '<div class="event"><div>APR <b>12</b></div><span>Incheon → Tokyo Haneda<small>Boarding 08:20 · PA 208 · 18A</small></span></div>',
		},
		{
			name: "folder",
			label: "Folder",
			ask: "Sort these by city.",
			result: "Sorted 24 photos by city.",
			note: "",
			keepsake: '<span class="sorted-label"><b>Tokyo</b><b>Kyoto</b><b>Fujikawaguchiko</b></span>',
			art: folder("A side street in Kyoto", "Downtown Tokyo", "Japan trip"),
			detail: '<div class="files"><b>Tokyo <span>12 photos</span></b><b>Kyoto <span>8 photos</span></b><b>Fujikawaguchiko <span>4 photos</span></b></div>',
		},
	],
	demo: { label: "Point and ask", example: "Try Picky", again: "Play again", close: "Close" },
	mail: {
		hand: "Monday morning, back from vacation",
		title: "“So what does<br>this mean for me?”",
		body: "The meeting moved. Did the deadline move too?<br>Open the thread on screen and ask.",
		promptsLabel: "Try it with a sample work email",
		threadLabel: "Sample email",
		inbox: "Inbox",
		subject: "Team meeting this week",
		messages: [
			["Minji Kim", "09:10", 'This week’s meeting is <mark class="old">Thursday at 2 PM</mark>. Please send your sales reports by <mark class="old">Wednesday</mark>.'],
			["Jihoon Park", "09:24", "We have company-wide training on Thursday. Could we do Friday?"],
			["Minji Kim", "09:41", 'Then let’s meet <mark class="meeting">Friday at 10 AM</mark>. <mark class="due">Send me your sales reports by Thursday at 3 PM</mark>. I’ll book the room.'],
		],
		examples: [
			{
				label: "My to-dos",
				key: "todo",
				answer: "<strong>Send your sales report by Thursday, 3 PM</strong><p>It goes to Minji Kim. She’ll book the meeting room.</p>",
			},
			{
				label: "What changed",
				key: "schedule",
				answer: `<div class="change"><b>Meeting</b><s>Thu 2 PM</s>${ic("arrow")}Fri 10 AM</div><div class="change"><b>Report</b><s>Wednesday</s>${ic("arrow")}Thu 3 PM</div>`,
			},
			{
				label: "Draft a reply",
				key: "draft",
				answer: `<p>${draft.en}</p>`,
			},
		],
	},
	stories: {
		title: `Next time, handle <span>this${underline}</span>.`,
		bill: "Quote",
		reviewAlt: "Picky code review window",
		length: "0:50",
		films: [
			{ id: "a", category: "Paperwork", title: "Get me a proof of employment.", body: "Fills in the form in Chrome and downloads the PDF." },
			{ id: "b", category: "Quotes", title: "So which one is cheaper?", body: "Compares the quotes and checks with you on your phone when needed." },
			{ id: "c", category: "Meeting notes", title: "What did we agree on?", body: "Records the meeting with no bot in the call, then hands off the to-dos you pick." },
			{ id: "d", category: "Code review", title: "Handle the review when it lands.", body: "When a PR gets a new review or CI fails, the Pickle picks it up from there." },
		],
	},
	away: {
		hand: "Away from your Mac?",
		title: "“Oh, and this too.”",
		body: "Handed off a quote comparison, then remembered a key condition? Add one line to the same Pickle from your paired phone.",
		link: "How to continue on your phone",
		phoneAlt: "A condition added to the quote comparison Pickle",
		scribble: "Compare with two revisions",
	},
	faqTitle: "Before you<br>ask.",
	faqs: [
		["Is Picky free?", "Yes. Picky is free to download and use. AI usage and limits follow the ChatGPT or Claude subscription you connect.", "download/", "Download"],
		["Does Picky collect my data?", "No. The Picky app sends no usage data or analytics, and your conversations are saved on your Mac. Screens you include with a request go to the AI service you connected. A blue outline shows what will be sent, and you can leave out any screen you don’t want to share.", "privacy/", "Privacy"],
		["Which Macs does it run on?", "An Apple silicon Mac with macOS 14.2 or later. Move Picky to your Applications folder, open it, connect your AI account, and set up Mac permissions.", "docs/getting-started/", "Getting started"],
		["Can I use the AI account I already have?", "Yes. Connect a ChatGPT Plus or Pro account, or a Claude Pro or Max account. You don’t need a separate Picky account. Pricing and usage limits follow your AI subscription.", "docs/getting-started/", "Connect your account"],
		["Can I change or stop work I handed off?", "Open the Pickle from the Dock to see its progress. You can add instructions or stop it partway.", "guides/beginner/follow-up-steer/", "Steer work in progress"],
		["How do I continue from my phone?", "Set up remote access on your Mac and pair your phone. Keep your Mac awake with Picky running while you check in from your phone.", "guides/advanced/phone-access/", "Connect your phone"],
	],
	end: { highFive: "High-five Picky", title: `What will your first<br><span>“this”${doodles.circle}</span> be?` },
	spec: "Apple silicon · macOS 14.2 or later",
	footer: { docs: "Get started", guides: "Guides", blog: "Blog", updates: "Updates", privacy: "Privacy" },
};

function boardingPass() {
	return `<span class="pass"><span class="airline">${ic("plane")} Pacific Air <small>BOARDING PASS</small></span><span class="pass-info"><span class="route"><b>ICN</b>${ic("plane")}<b>HND</b></span><span class="ticket-details"><span>DATE<b>12 APR</b></span><span>FLIGHT<b>PA 208</b></span><span>BOARDING<b>08:20</b></span><span>SEAT<b>18A</b></span></span></span><span class="barcode"></span></span>`;
}

function folder(kyoto: string, tokyo: string, name: string) {
	return `<span class="folder-back"><img src="/desk/kyoto.webp" alt="${kyoto}"><img src="/desk/tokyo.webp" alt="${tokyo}"><span>${smile}</span></span><span class="foldername">${name}</span>`;
}

export const deskCopy = (lang: Lang): DeskCopy => (lang === "ko" ? ko : en);
