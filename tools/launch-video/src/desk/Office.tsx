import {
	blue,
	center,
	Image,
	ink,
	lemon,
	Paper,
	Piece,
	Pointer,
	pop,
	Rays,
	round,
	shadow,
	slide,
	Voice,
	type Shot,
} from "./paper";

function Envelope({ count, ko }: { count: number; ko: boolean }) {
	return (
		<div
			style={{
				...center,
				gap: 25,
				padding: "26px 48px 26px 30px",
				background: "white",
				border: "2px solid #1c293317",
				borderRadius: 48,
				boxShadow: shadow,
				fontSize: 46,
				fontWeight: 765,
				letterSpacing: "-.045em",
			}}
		>
			<Image file="Mail.svg" w={101} />
			<div>
				<div style={{ color: "#686b73", fontFamily: round, fontSize: 29, fontWeight: 835 }}>
					{ko ? "월요일 오전 9:41" : "Monday, 9:41 AM"}
				</div>
				{ko ? "이번 주 팀 회의 일정" : "Team meeting this week"}
			</div>
			<Piece
				x={20}
				y={18}
				r={-7}
				style={{
					...center,
					borderRadius: 60,
					background: "#ff523e",
					color: "white",
					border: "5px solid white",
					width: 86,
					height: 86,
					fontWeight: 810,
				}}
			>
				{count}
			</Piece>
		</div>
	);
}

// A notification interrupts the holiday and pulls the camera onto the blue office page.
export function Monday({ t, ko }: Shot) {
	const move = slide(t, 0.68, 0.65);
	return (
		<>
			<div
				style={{ position: "absolute", inset: 0, transform: `translateY(${(1 - move) * 114}%) rotate(${(1 - move) * -7}deg)` }}
			>
				<Paper color={blue} />
			</div>
			<Piece x={1572 - 1040 * move} y={126 + 39 * move} s={pop(t, 0, 0.32) * (0.91 + move * 0.23)} r={5 - 8 * move}>
				<Envelope count={3} ko={ko} />
			</Piece>
			<Piece x={1381} y={136} s={pop(t, 1.05)}>
				<Voice t={t} ko={ko} input />
			</Piece>
			<Piece
				x={1381}
				y={364}
				style={{
					fontSize: ko ? 117 : 108,
					lineHeight: 1.08,
					textAlign: "center",
					fontWeight: 855,
					color: "white",
					letterSpacing: "-.062em",
				}}
			>
				<div style={{ opacity: pop(t, 1.12) * (1 - slide(t, 5.85, 0.3)) }}>
					{ko ? (
						<>
							<span style={{ color: lemon }}>이거,</span> 그래서
							<br />난 뭐 하면 돼?
						</>
					) : (
						<>
							What do <span style={{ color: lemon }}>I</span>
							<br />
							need to do?
						</>
					)}
				</div>
				<Piece x={ko ? 328 : 300} y={107} s={pop(t, 6)} style={{ fontSize: ko ? 119 : 110, color: "white" }}>
					{ko ? (
						<>
							그럼 <span style={{ color: lemon }}>답장</span>도<br />
							써줘.
						</>
					) : (
						<>
							Now <span style={{ color: lemon }}>draft</span>
							<br />a reply.
						</>
					)}
				</Piece>
			</Piece>
			<Rays x={1739} y={211} t={t - 2.13} color={lemon} />
			<Thread t={t} ko={ko} />
			<Answer t={t} ko={ko} />
			{t > 0.66 && (
				<Pointer
					t={t}
					at={(v) => {
						const p = slide(v, 0.68, 0.81),
							q = slide(v, 2.17, 0.65),
							r = slide(v, 2.95, 0.62);
						return [
							1755 - 1180 * p - 333 * q + 608 * r + 28 * slide(v, 6, 0.46),
							156 + 339 * p + 231 * q + 83 * r + 45 * slide(v, 6, 0.46),
						];
					}}
					face={t < 1.36 ? "startled" : (t > 3.53 && t < 5.84) || t > 8.12 ? "happy" : "normal"}
				/>
			)}
		</>
	);
}

function Thread({ t, ko }: Shot) {
	const messages = ko
		? [
				["김민지 팀장", "회의는 목요일 오후 2시예요.\n실적표는 수요일까지 주세요."],
				["박지훈", "목요일엔 전사 교육이 있어요.\n금요일은 어떠세요?"],
				["김민지 팀장", "그럼 금요일 오전 10시에 뵐게요.", "실적표는 목요일 오후 3시까지요.", "회의실은 제가 잡을게요."],
			]
		: [
				["Minji Kim", "Let’s meet Thursday at 2 PM.\nSales reports by Wednesday, please."],
				["Jihoon Park", "We have training on Thursday.\nHow about Friday?"],
				["Minji Kim", "Friday at 10 AM works.", "Sales reports by Thursday at 3 PM.", "I’ll book the room."],
			];
	return (
		<>
			{messages.map(([from, body, due, extra], i) => {
				const arrival = 1.16 + i * 0.42;
				const enter = slide(t, arrival, 0.37);
				if (!enter) return null;
				const highlight = slide(t, 2.91, 0.57);
				return (
					<Piece
						key={from! + i}
						x={511 - 890 * (1 - enter) + 13 * (i - 1)}
						y={371 + i * 230 + (due ? 33 : 0)}
						r={i === 1 ? 0.7 : -1.15}
						style={{
							width: 800,
							height: due ? 285 : 207,
							padding: "23px 48px",
							borderRadius: 36,
							background: "#fffefa",
							boxShadow: shadow,
							fontWeight: 570,
							letterSpacing: "-.033em",
							fontSize: ko ? 43 : 41,
						}}
					>
						<div
							style={{ ...center, justifyContent: "space-between", marginBottom: 16, color: blue, fontSize: 33, fontWeight: 770 }}
						>
							{from}
							<span style={{ color: "#6c7180", fontWeight: 515, fontSize: 29 }}>{["09:10", "09:24", "09:41"][i]}</span>
						</div>
						<div
							style={{
								whiteSpace: "pre-line",
								lineHeight: 1.33,
								color: i === 0 && t > 3.4 ? "#747785" : ink,
								textDecoration: i === 0 && t > 2.47 ? "line-through #f66d46 5px" : "none",
							}}
						>
							{body}
						</div>
						{due && (
							<>
								<span
									style={{
										background: `linear-gradient(90deg,${lemon} ${highlight * 100}%,transparent 0)`,
										lineHeight: 1.47,
										fontWeight: 730,
									}}
								>
									{due}
								</span>
								<div>{extra}</div>
							</>
						)}
					</Piece>
				);
			})}
		</>
	);
}

function Answer({ t, ko }: Shot) {
	const second = t >= 6;
	const display = second ? pop(t, 6.68) : pop(t, 3.51) * (1 - slide(t, 5.81, 0.19));
	const reply = ko
		? "네, 팀장님. 목요일 오후 3시까지\n실적표 보내드리겠습니다.\n금요일 오전 10시에 뵙겠습니다."
		: "Hi Minji, I’ll send my sales report\nby 3 PM Thursday. See you Friday\nat 10 AM.";
	return (
		<Piece
			x={1415}
			y={735}
			s={display}
			style={{
				width: 817,
				background: ink,
				borderRadius: 59,
				boxShadow: shadow,
				padding: "51px 55px 57px",
				transformOrigin: "5% 55%",
				color: "white",
				fontSize: 56,
				lineHeight: 1.25,
				letterSpacing: "-.045em",
				fontWeight: 710,
			}}
		>
			<div
				style={{
					...center,
					justifyContent: "flex-start",
					fontSize: 34,
					letterSpacing: "-.02em",
					marginBottom: 29,
					gap: 19,
					color: "#a7c6ff",
				}}
			>
				Picky{" "}
				<span
					style={{ fontWeight: 700, borderRadius: 15, padding: "7px 15px", color: "white", background: "#383b46", fontSize: 30 }}
				>
					{second ? (ko ? "답장 초안" : "Draft") : ko ? "내 할 일" : "My to-do"}
				</span>
			</div>
			{second ? (
				<div
					style={{
						fontSize: ko ? 51 : 49,
						fontWeight: 570,
						letterSpacing: "-.032em",
						whiteSpace: "pre",
						height: 210,
						lineHeight: 1.43,
					}}
				>
					{reply.slice(0, Math.round(reply.length * slide(t, 6.83, 1.47)))}
					<span style={{ color: lemon, opacity: t < 8.3 || Math.floor(t * 3) % 2 ? 1 : 0 }}>|</span>
				</div>
			) : (
				<>
					<span style={{ color: lemon, fontSize: ko ? 62 : 66 }}>{ko ? "목요일 오후 3시까지" : "By Thursday, 3 PM"}</span>
					<br />
					{ko ? "실적표 보내기" : "Send your sales report"}
					<div style={{ marginTop: 21, fontSize: 38, fontWeight: 520, color: "#d6d9e2" }}>
						{ko ? "받는 사람: 김민지 팀장님" : "To: Minji Kim"}
					</div>
				</>
			)}
		</Piece>
	);
}
