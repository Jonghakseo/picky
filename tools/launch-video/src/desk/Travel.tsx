import {
	blue,
	center,
	Image,
	ink,
	lemon,
	linear,
	Pen,
	Photo,
	Piece,
	Pointer,
	pop,
	Rays,
	Ring,
	round,
	shadow,
	slide,
	Tape,
	Ticket,
	Voice,
	type Shot,
} from "./paper";

export function Where({ t, ko }: Shot) {
	const press = slide(t, 0, 0.35);
	const answer = pop(t, 1.85);
	return (
		<>
			<Piece x={493} y={520} r={-9 + 2 * press} s={1.02 + 0.008 * t}>
				<Photo />
			</Piece>
			<Piece x={-10} y={1112} r={12} s={0.83}>
				<Ticket />
			</Piece>
			<Piece x={1842} y={37} r={14} s={0.48}>
				<Note ko={ko} />
			</Piece>
			<Piece x={1350} y={195} s={0.95}>
				<Voice t={t} ko={ko} />
			</Piece>
			<Piece
				x={1350}
				y={432}
				style={{ fontSize: ko ? 168 : 152, lineHeight: 1.02, fontWeight: 875, textAlign: "center", letterSpacing: "-0.071em" }}
			>
				{ko ? (
					<>
						<span style={{ color: blue }}>이거,</span>
						<br />
						어디야?
					</>
				) : (
					<>
						Where is
						<br />
						<span style={{ color: blue }}>this?</span>
					</>
				)}
			</Piece>
			<Rays x={ko ? 1540 : 1660} y={260} t={t - 0.18} />
			<Ring
				t={t}
				start={0.42}
				cx={504}
				cy={570}
				rx={282}
				ry={118}
				color={lemon}
				duration={0.9}
				end={[804, 701]}
				face={t > 3.3 && t < 3.6 ? "wink" : "happy"}
			/>
			<Piece
				x={1355}
				y={809}
				s={answer}
				style={{
					transformOrigin: "12% 32%",
					width: 815,
					background: ink,
					color: "white",
					borderRadius: 53,
					padding: "40px 54px 47px",
					boxShadow: shadow,
				}}
			>
				<div
					style={{
						...center,
						justifyContent: "flex-start",
						gap: 17,
						fontSize: 37,
						fontWeight: 750,
						color: "#a9c9ff",
						marginBottom: 17,
					}}
				>
					Picky
				</div>
				<div style={{ fontWeight: 760, fontSize: ko ? 67 : 65, letterSpacing: "-.045em" }}>
					{ko ? "일본 후지산이에요." : "That’s Mount Fuji, Japan."}
				</div>
			</Piece>
			<Piece
				x={332}
				y={778}
				r={-11}
				s={pop(t, 2.55)}
				style={{
					boxShadow: shadow,
					border: "5px solid white",
					borderRadius: 90,
					background: blue,
					color: "white",
					fontFamily: round,
					fontWeight: 900,
					fontSize: 46,
					...center,
					gap: 9,
					padding: "12px 36px",
				}}
			>
				<svg width="40" height="50" viewBox="0 0 24 24">
					<path d="M20 10q0 5-8 12-8-7-8-12a8 8 0 1 1 16 0Z" fill="white" />
					<circle cx="12" cy="10" r="3.4" fill={blue} />
				</svg>
				{ko ? "일본 · 후지산" : "Mt. Fuji, Japan"}
			</Piece>
		</>
	);
}

const tasks = (ko: boolean) => (ko ? ["환전하기", "eSIM 사기", "짐 싸기"] : ["Exchange cash", "Get an eSIM", "Pack"]);
export function Note({ ko }: { ko: boolean }) {
	return (
		<div
			style={{
				width: 660,
				height: 635,
				background: "linear-gradient(113deg,#fff4a3,#ffe16c)",
				padding: "101px 67px 50px",
				boxShadow: shadow,
				fontFamily: round,
				fontWeight: 880,
				letterSpacing: "-0.04em",
				borderBottomRightRadius: 37,
			}}
		>
			<Piece x={326} y={-2} r={12}>
				<Tape />
			</Piece>
			<div style={{ position: "relative", fontSize: 67, marginBottom: 54 }}>
				{ko ? "여행 전 할 일" : "Before the trip"}
				<svg viewBox="0 0 500 38" width={ko ? 400 : 486} style={{ position: "absolute", left: 0, bottom: -23 }}>
					<path d="M5 27Q165 -4 489 16Q382 15 227 31" fill="none" stroke="#f45b34" strokeWidth="10" strokeLinecap="round" />
				</svg>
			</div>
			{tasks(ko).map((task) => (
				<div key={task} style={{ ...center, justifyContent: "flex-start", gap: 25, fontSize: 54, lineHeight: 1.8 }}>
					<div style={{ width: 38, height: 38, border: `4px solid ${ink}`, borderRadius: 5 }} />
					{task}
				</div>
			))}
			<svg
				width={76}
				height={76}
				style={{ position: "absolute", bottom: 38, right: 45, transform: "rotate(13deg)" }}
				viewBox="0 0 64 64"
				fill="none"
				stroke="#ed6330"
				strokeWidth="4"
				strokeLinecap="round"
			>
				<circle cx="32" cy="32" r="27" />
				<path d="M18 36q13 24 28 -1M23 21v5m16 -5v5" />
			</svg>
		</div>
	);
}

// 0 is the start of the second shot (4.5 s). Each paper strip arrives on another eighth note.
export function Remind({ t, ko }: Shot) {
	const reveal = slide(t, 1.58, 0.42);
	return (
		<>
			<Piece x={-27} y={-84} r={-14} s={0.59}>
				<Photo />
			</Piece>
			<Piece x={464} y={554} r={-6} s={1.01}>
				<Note ko={ko} />
			</Piece>
			<Piece x={1258} y={155 - 60 * reveal} s={0.95 - 0.12 * reveal}>
				<Voice t={t} ko={ko} />
			</Piece>
			<Piece
				x={1270}
				y={407 - 156 * reveal}
				s={1 - reveal * 0.23}
				style={{ fontSize: ko ? 112 : 111, fontWeight: 860, lineHeight: 1.12, textAlign: "center", letterSpacing: "-.065em" }}
			>
				{ko ? (
					<>
						<span style={{ color: blue }}>이거 세 개,</span>
						<br />
						미리 알림에 넣어줘.
					</>
				) : (
					<>
						Add <span style={{ color: blue }}>these three</span>
						<br />
						to Reminders.
					</>
				)}
			</Piece>
			<Piece
				x={1303}
				y={676}
				s={pop(t, 1.74)}
				style={{
					width: 854,
					height: 530,
					borderRadius: 50,
					background: "white",
					boxShadow: shadow,
					border: "2px solid #1416200c",
					padding: "47px 59px",
				}}
			>
				<div
					style={{
						...center,
						justifyContent: "flex-start",
						gap: 21,
						fontSize: 54,
						fontWeight: 805,
						letterSpacing: "-.05em",
						marginBottom: 20,
						color: blue,
					}}
				>
					<Image file="Reminders.svg" w={68} />
					{ko ? "미리 알림 · 여행" : "Reminders · Trip"}
					<span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
						{tasks(ko).filter((_, i) => t >= 2.52 + i * 0.5).length}
					</span>
				</div>
				{tasks(ko).map((task, i) => (
					<div
						key={task}
						style={{
							...center,
							justifyContent: "flex-start",
							gap: 23,
							height: 110,
							borderBottom: "2px solid #e6e7ec",
							fontSize: 51,
							fontWeight: 610,
							letterSpacing: "-.04em",
						}}
					>
						<div style={{ width: 43, height: 43, border: "4px solid #aab0bd", borderRadius: 99 }} />
						<span style={{ opacity: t >= 2.52 + i * 0.5 ? 1 : 0 }}>{task}</span>
					</div>
				))}
			</Piece>
			{tasks(ko).map((task, i) => {
				const u = slide(t, 2.09 + 0.5 * i, 0.43);
				if (u === 0 || u === 1) return null;
				const arc = Math.sin(u * Math.PI);
				return (
					<Piece
						key={task}
						x={415 + i * 10 + (805 - i * 10) * u}
						y={535 + 97 * i + (66 + i * 13) * u - 140 * arc}
						r={-6 + 6 * u + 10 * arc}
						s={1 + 0.15 * arc}
						style={{
							padding: "16px 64px",
							fontSize: 54,
							fontWeight: 820,
							background: "#ffe778",
							fontFamily: round,
							boxShadow: shadow,
						}}
					>
						{task}
					</Piece>
				);
			})}
			<Pen
				color={blue}
				width={12}
				points={Array.from({ length: 45 }, (_, i) => [
					179 + 28 * Math.min(i / 44, linear((t - 0.5) / 0.73)),
					455 + 298 * Math.min(i / 44, linear((t - 0.5) / 0.73)),
				])}
			/>
			<Pointer
				t={t}
				face={t > 3.55 ? "happy" : "normal"}
				at={(v) => {
					const p = linear((v - 0.5) / 0.73),
						q = slide(v, 1.29, 0.5),
						s = slide(v, 3.6, 0.5);
					return [
						179 + 28 * p + 463 * q + 766 * s + 257 * (1 - slide(v, 0, 0.45)),
						455 + 298 * p + 66 * q - 44 * s + 280 * (1 - slide(v, 0, 0.45)),
					];
				}}
			/>
			<Piece
				x={1600}
				y={907}
				s={pop(t, 3.8)}
				r={-7}
				style={{
					...center,
					background: blue,
					color: "white",
					borderRadius: 80,
					boxShadow: shadow,
					border: "6px solid white",
					padding: "14px 37px",
					fontSize: 49,
					fontWeight: 825,
					letterSpacing: "-.04em",
				}}
			>
				{ko ? "3개 추가했어요" : "3 added"}
			</Piece>
			<Rays x={1796} y={820} t={t - 3.88} />
		</>
	);
}

export function Folder({ city, count, open }: { city: string; count?: string; open: number }) {
	return (
		<div style={{ width: 430, height: 308, borderRadius: 26, background: "#3d9fee", boxShadow: shadow }}>
			<div
				style={{
					position: "absolute",
					height: 59,
					width: 188,
					background: "#3d9fee",
					borderRadius: "25px 35px 0 0",
					left: 0,
					top: -25,
				}}
			/>
			<div style={{ position: "absolute", left: 4, right: 4, top: 13, height: 125, borderRadius: 17, background: "white" }} />
			{open > 0 && (
				<Piece x={215} y={118 - 83 * open} r={-6 * open} style={{ boxShadow: shadow, background: "white", padding: 11 }}>
					<Image file={`${city}.webp`} w={322} style={{ height: 196, objectFit: "cover" }} />
				</Piece>
			)}
			<div
				style={{
					position: "absolute",
					bottom: 0,
					left: 0,
					right: 0,
					height: 281,
					borderRadius: 26,
					background: "linear-gradient(175deg,#97deff 3%,#40a5f3 93%)",
					boxShadow: "inset 0 3px 4px #efefff99,inset 0 -4px 4px #026add44",
					...center,
				}}
			>
				{count ? (
					<div style={{ fontFamily: round, fontSize: 125, fontWeight: 1000, color: "#135d99", letterSpacing: "-.055em" }}>
						{count}
					</div>
				) : (
					<Image file="picky-cursor-normal.svg" w={184} style={{ filter: "brightness(.56)", opacity: 0.37 }} />
				)}
			</div>
		</div>
	);
}

// The 24 prints turn into three labelled stacks. They keep the same 12/8/4 split as the desk.
export function Sort({ t, ko }: Shot) {
	const cities = ko ? ["도쿄", "교토", "후지카와구치코"] : ["Tokyo", "Kyoto", "Fujikawaguchiko"];
	const names = ["tokyo", "kyoto", "fuji"];
	const done = slide(t, 3.73, 0.35);
	return (
		<>
			<Piece
				x={960}
				y={174 - 360 * slide(t, 5.48, 0.35)}
				style={{ fontSize: 115, lineHeight: 1.1, fontWeight: 870, letterSpacing: "-.07em" }}
			>
				{ko ? (
					<>
						<span style={{ color: blue }}>이거</span> 도시별로 정리해줘.
					</>
				) : (
					<>
						Sort <span style={{ color: blue }}>these</span> by city.
					</>
				)}
			</Piece>
			<Rays x={ko ? 1522 : 1447} y={107 - 360 * slide(t, 5.48, 0.35)} t={t - 0.36} />
			{names.map((name, i) => {
				const total = [12, 8, 4][i]!;
				const num = Math.round(total * linear((t - 1.87 - i * 0.38) / 1.03));
				return (
					<Piece key={name} x={435 + 525 * i} y={577} s={pop(t, 1.12 + i * 0.12)} r={(-3 + i * 3) * slide(t, 2, 0.7)}>
						<Folder city={name} count={String(num)} open={pop(t, 2.82 + i * 0.38)} />
						<Piece x={215} y={381} r={3 - i * 3} style={{ fontWeight: 815, fontSize: 48, letterSpacing: "-.04em" }}>
							{cities[i]}
						</Piece>
					</Piece>
				);
			})}
			{Array.from({ length: 24 }, (_, i) => {
				const dest = i < 12 ? 0 : i < 20 ? 1 : 2;
				const j = (i * 7) % 24;
				const start = 1.37 + dest * 0.38 + ((i * 5) % 12) / 12;
				const u = slide(t, start, 0.56);
				if (u === 1) return null;
				const x = 172 + (j % 8) * 225 + Math.sin(37 * i) * 70;
				const y = 401 + Math.floor(j / 8) * 211 + Math.cos(i * 32) * 49;
				const s = pop(t, (23 - j) * 0.017, 0.44);
				return (
					<Piece
						key={i}
						x={x + (435 + 525 * dest - x) * u}
						y={y + (577 - y) * u - 180 * Math.sin(Math.PI * u)}
						s={(1 - u) * s}
						r={Math.cos(i * 3) * 14 + 5 - (i % 2 ? 1 : -1) * 39 * u}
						style={{ padding: "12px 12px 39px", background: "white", boxShadow: shadow }}
					>
						<div style={{ overflow: "hidden", width: 244, height: 179 }}>
							<Image
								file={`${names[dest]}.webp`}
								w={244}
								style={{
									height: 179,
									objectFit: "cover",
									transform: `scale(${1 + (i % 5) * 0.36})`,
									transformOrigin: `${(i * 41) % 100}% ${(i * 33) % 100}%`,
								}}
							/>
						</div>
					</Piece>
				);
			})}
			<Piece
				x={1005}
				y={944}
				s={pop(t, 3.75)}
				style={{
					...center,
					gap: 27,
					background: ink,
					color: "white",
					padding: "26px 55px",
					borderRadius: 88,
					fontSize: 52,
					letterSpacing: "-.04em",
					fontWeight: 690,
					boxShadow: shadow,
				}}
			>
				<span style={{ color: lemon }}>{ko ? "24장" : "24 photos"}</span>
				{ko ? "도시별로 정리했어요." : "sorted by city."}
			</Piece>
			<Pointer
				t={t}
				at={(v) => [
					1670 -
						1010 * slide(v, 0.03, 0.93) -
						352 * slide(v, 1.24, 0.6) +
						1063 * slide(v, 1.99, 1.24) -
						864 * slide(v, 3.25, 0.58),
					850 - 378 * slide(v, 0.03, 0.97) + 200 * slide(v, 1.32, 0.56) + 245 * slide(v, 3.25, 0.58),
				]}
				face={done === 1 ? "happy" : "normal"}
			/>
		</>
	);
}
