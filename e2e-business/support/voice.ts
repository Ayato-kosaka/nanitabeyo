import type { Page } from "@playwright/test";
import type {
	VoiceCall,
	VoiceCallSummary,
	VoiceSettings,
	VoiceTrialSetup,
	VoiceTurnInput,
	VoiceTurnView,
} from "@shared/contracts/voice";
import { TODAY } from "./test";

/** 電話の AI の見本。氏名・番号は架空で、番号は使われていない帯 */
export const CALL_ID = "0d9f6a1e-6a1f-4a7e-8c55-2f0f6f4f7a01";
/** お客様からの電話。会話の全文は、本人確認をしてから読む */
export const PHONE_CALL_ID = "0d9f6a1e-6a1f-4a7e-8c55-000000000002";
const RESERVATION_ID = "0d9f6a1e-6a1f-4a7e-8c55-2f0f6f4f7a02";
const at = (time: string) => Date.parse(`${TODAY}T${time}:00+09:00`);
const LONG_NAME = "ヴィルヘルミーナ・アレクサンドラ・フォン・シュテルンベルク";

const summaryOf = (
	index: number,
	startedMs: number,
	outcome: VoiceCallSummary["outcome"],
	more: Partial<VoiceCallSummary> = {},
): VoiceCallSummary => ({
	id: index === 0 ? CALL_ID : `0d9f6a1e-6a1f-4a7e-8c55-${String(index).padStart(12, "0")}`,
	channel: "browser",
	isDryRun: false,
	startedMs,
	endedMs: outcome === null ? null : startedMs + 95_000,
	purpose: "create",
	outcome,
	summary: null,
	callerPhoneE164: "+819000001234",
	reservation: null,
	confidence: null,
	doubts: [],
	rating: null,
	isPurged: false,
	...more,
});
const CALLS: readonly VoiceCallSummary[] = [
	summaryOf(0, at("17:42"), "booked", {
		summary: `12月26日（土）19:00 / 3名（うちお子様1名） / 個室 / ${LONG_NAME}様 / アレルギー: えび、かに、落花生 / ご希望: 窓に近い席`,
		reservation: { id: RESERVATION_ID, serviceDate: "2026-12-26", code: "K7M2QX" },
		confidence: "medium",
		doubts: ["name"],
	}),
	summaryOf(1, at("17:20"), null, { summary: "12月27日（日） / 2名" }),
	summaryOf(2, at("16:58"), "requested", {
		channel: "phone",
		summary: "12月28日（月）18:30 / 6名 / サトウ様",
		confidence: "low",
		doubts: ["misread", "corrected"],
	}),
	summaryOf(3, at("16:40"), "cancelled", {
		purpose: "cancel",
		summary: "12月25日（金）19:30 / 2名 / タナカ様",
		confidence: "high",
	}),
	summaryOf(4, at("16:05"), "transferred", { purpose: null, callerPhoneE164: null }),
	summaryOf(5, at("15:31"), "info", { purpose: null, isDryRun: true }),
	summaryOf(6, at("14:02"), "sales", { purpose: null }),
	summaryOf(7, at("13:15"), "error", { summary: "12月26日（土）20:00 / 4名 / スズキ様" }),
	summaryOf(8, at("12:44"), "abandoned", { isPurged: true, callerPhoneE164: null }),
];

const turns = (lines: readonly (readonly ["ai" | "caller", string])[]): VoiceTurnView[] =>
	lines.map(([speaker, text], index) => ({
		seq: index + 1,
		speaker,
		text,
		speech: null,
		isInterrupted: false,
		atMs: index * 6_000,
	}));
const GREETING =
	"お電話ありがとうございます。灯り食堂です。AIが承ります。内容の確認のため、お話を文字で記録しています。ご用件をどうぞ。";
const callOf = (summary: VoiceCallSummary, more: Partial<VoiceCall> = {}): VoiceCall => ({
	...summary,
	confirmMode: "auto",
	turns: [],
	lockedTurnCount: 0,
	corrections: [],
	draft: null,
	written: [],
	messages: [],
	purgeAfterMs: at("17:42") + 90 * 24 * 3_600_000,
	ratingNote: null,
	...more,
});
const BOOKED = callOf(CALLS[0]!, {
	turns: turns([
		["ai", GREETING],
		["caller", "12月26日の19時に3人で予約したいです"],
		["ai", "12月26日、土曜日、夜の7時、3名様ですね。"],
		["ai", "そのうち、お子さまはいらっしゃいますか。"],
		["caller", "1人います。できれば窓に近い席で、個室だとうれしいです"],
		["ai", "お名前をお願いします。"],
		["caller", LONG_NAME],
		["ai", "アレルギーはございますか。"],
		["caller", "えびとかにと落花生です"],
		[
			"ai",
			`復唱いたします。12月26日、土曜日、夜の7時、3名様、個室、お名前は${LONG_NAME}様、ご連絡先は下4桁、1234。アレルギーは「えび、かに、落花生」と控えました。こちらでお取りしてよろしいですか。`,
		],
		["caller", "はい、お願いします"],
		["ai", "お取りしました。12月26日、土曜日、夜の7時、3名様です。ご予約番号はK、7、M、2、Q、Xです。"],
	]),
	written: [
		{ kind: "create", reservationId: RESERVATION_ID, code: "K7M2QX", isRequest: false, serviceDate: "2026-12-26" },
	],
	messages: [
		{
			kind: "allergy",
			body: `アレルギー「えび、かに、落花生」に対応できるか、お客様へご連絡ください。12月26日（土）19:00 / 3名（うちお子様1名） / ${LONG_NAME}様`,
			isUrgent: true,
		},
	],
	corrections: [
		{
			reservationId: RESERVATION_ID,
			field: "guestName",
			from: LONG_NAME,
			to: "ヴィルヘルミーネ・アレクサンドラ・フォン・シュテルンベルク",
			byName: "山田 店長",
			atMs: at("17:55"),
		},
		{ reservationId: RESERVATION_ID, field: "partySize", from: 3, to: 4, byName: null, atMs: at("17:56") },
	],
});
const PHONE_CALL = callOf(CALLS[2]!, { lockedTurnCount: 2 });
export const PHONE_TURNS = turns([
	["ai", GREETING],
	["caller", "28日の6時半に6人でお願いします"],
]);

const TRIAL: VoiceTrialSetup = {
	isPractice: true,
	reception: "open",
	voiceName: null,
	speakingRate: "normal",
	confirmMode: "auto",
	live: "not_configured",
	isLiveMock: false,
};
const settingsOf = (kind: string): VoiceSettings => ({
	lockNo: kind === "empty" ? 0 : 3,
	isAnswering: false,
	phone: kind === "many" ? { e164: "+815000001234", isActive: true, hasReceived: true } : null,
	confirmMode: kind === "empty" ? "test" : "auto",
	greetingName: kind === "many" ? "灯り食堂 駅前本店" : null,
	greetingExtra: kind === "many" ? "本日は19時以降のお席が混み合っております。" : null,
	maxParty: kind === "many" ? 6 : null,
	ask: { children: "ask", seat: "skip", course: "skip", allergies: "ask" },
	allowChange: true,
	allowCancel: true,
	transferPhoneE164: kind === "many" ? "+819000005678" : null,
	transferHours: kind === "many" ? [{ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startMinute: 600, endMinute: 1320 }] : [],
	facts:
		kind === "many" ? [{ keywords: ["持ち込み", "ケーキ"], answer: "誕生日のケーキはお持ち込みいただけます。" }] : [],
	transcriptDays: 90,
	voiceName: null,
	speakingRate: "normal",
	storeName: "灯り食堂",
	isPractice: kind !== "empty",
	reception: "open",
	webMaxParty: 8,
	pageFacts:
		kind === "empty"
			? []
			: [
					{ label: "駐車場", answer: "店の前に3台分ございます。" },
					{ label: "お支払い", answer: "現金、クレジットカード、電子マネーがお使いいただけます。" },
				],
});

/** 画面が読む分。台帳の «まだ無い・1 件・多い» に合わせる */
export function voiceData(kind: string, path: string): unknown {
	switch (path) {
		case "/voice/settings":
			return settingsOf(kind);
		case "/voice/trial":
			return kind === "empty" ? { ...TRIAL, isPractice: false, confirmMode: "test" } : TRIAL;
		case "/voice/calls":
			return { items: kind === "empty" ? [] : CALLS.slice(0, kind === "one" ? 1 : undefined), nextCursor: null };
		case `/voice/calls/${CALL_ID}`:
			return kind === "empty" ? undefined : BOOKED;
		case `/voice/calls/${PHONE_CALL_ID}`:
			return PHONE_CALL;
	}
}

/** 会話の相手。店の答えは、送られた順にここから返す */
export async function answerCalls(page: Page, replies: readonly (readonly string[])[]) {
	let call = callOf(summaryOf(0, at("18:00"), null, { purpose: null }), { turns: turns([["ai", GREETING]]) });
	const heard: VoiceTurnInput[] = [];
	const state = { isDown: false };
	await page.route("**/voice/calls{,/*,/*/*}", async (route) => {
		const request = route.request();
		if (request.method() !== "POST") return route.fallback();
		if (state.isDown) return route.fulfill({ status: 503, json: { success: false, data: null, code: "INTERNAL" } });
		const ok = () => route.fulfill({ json: { success: true, data: call } });
		if (request.url().endsWith("/turns")) {
			const input = request.postDataJSON() as VoiceTurnInput;
			const reply = replies[heard.length] ?? [];
			heard.push(input);
			const lines = [
				...(input.event === "heard" ? [["caller", input.text] as const] : []),
				...reply.map((text) => ["ai", text] as const),
			];
			const added = turns(lines).map((turn, index) => ({ ...turn, seq: call.turns.length + index + 1 }));
			call = { ...call, turns: [...call.turns, ...added] };
		} else if (request.url().endsWith("/end")) {
			call = { ...call, endedMs: at("18:02"), outcome: "message", messages: BOOKED.messages };
		}
		return ok();
	});
	return { heard, state };
}

/** 音声認識と読み上げの代わり。言葉を順に «聞いた» ことにし、読み上げは一瞬で終える */
export async function fakeSpeech(page: Page, words: readonly (string | { error: string })[]) {
	await page.addInitScript((script) => {
		const spoken: string[] = [];
		const queue = [...script];
		class Recognizer {
			onresult: ((event: object) => void) | null = null;
			onerror: ((event: object) => void) | null = null;
			onend: (() => void) | null = null;
			private timer = 0;
			start() {
				const next = queue.shift();
				if (next === undefined) return;
				this.timer = window.setTimeout(() => {
					if (typeof next === "string") {
						this.onresult?.({ results: [Object.assign([{ transcript: next }], { isFinal: true })] });
					} else this.onerror?.(next);
					this.onend?.();
				}, 50);
			}
			abort() {
				clearTimeout(this.timer);
				this.onend?.();
			}
		}
		Object.assign(window, { SpeechRecognition: Recognizer, spoken });
		speechSynthesis.speak = (utterance) => {
			spoken.push(utterance.text);
			setTimeout(() => utterance.dispatchEvent(new Event("end")), 5);
		};
	}, words);
	return { spoken: () => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken) };
}

/** 音声モデルとの通話。線の向こうは、合言葉を受け取ったら声を流し、画面が流し終えるまで待つ */
export async function answerLive(page: Page, reply: string) {
	let call = callOf(summaryOf(0, at("18:00"), null, { purpose: null }));
	const line = { tickets: [] as string[], played: 0, micFrames: 0, drop: async () => {} };
	await page.addInitScript(() => {
		navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
	});
	await page.route("**/voice/{trial,live-calls,calls/*}", async (route) => {
		const path = new URL(route.request().url()).pathname;
		const data = path.endsWith("/trial")
			? { ...TRIAL, live: "ready", isLiveMock: true }
			: path.endsWith("/live-calls")
				? { url: `ws://voice.test/v1/voice/line/${CALL_ID}`, ticket: "once" }
				: call;
		await route.fulfill({ json: { success: true, data } });
	});
	await page.routeWebSocket("ws://voice.test/**", (socket) => {
		const advance = (lines: Parameters<typeof turns>[0]) => {
			call = { ...call, turns: turns(lines) };
			socket.send(JSON.stringify({ event: "call:advanced" }));
		};
		line.drop = async () => {
			call = { ...call, endedMs: at("18:02"), outcome: "message", messages: BOOKED.messages };
			await socket.close();
		};
		socket.onMessage((message) => {
			if (typeof message !== "string") return void (line.micFrames += 1);
			const { event, ticket } = JSON.parse(message) as { event: string; ticket?: string };
			if (event === "websocket:connected") {
				line.tickets.push(ticket!);
				advance([["ai", GREETING]]);
				for (let i = 0; i < 10; i += 1) socket.send(Buffer.alloc(960, 1));
				socket.send(JSON.stringify({ action: "notify", payload: { mark: "1" } }));
			} else if (event === "websocket:notify") {
				line.played += 1;
				advance([
					["ai", GREETING],
					["ai", reply],
				]);
			}
		});
	});
	return line;
}
