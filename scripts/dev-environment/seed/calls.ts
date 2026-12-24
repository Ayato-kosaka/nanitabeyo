/** #2194 電話 AI の通話の見本。会話は台本（shared/domain/voice/scenarios）を、本物の判断に流して作る */
import { addDays, toInstant } from "@shared/domain/serviceDate";
import { play } from "@shared/domain/voice/__tests__/runScenario";
import { SCENARIOS } from "@shared/domain/voice/scenarios";
import type { Prisma } from "../../../shared/prisma/client";
import type { Tx } from "../../../api/src/core/business";
import { TIME_ZONE } from "./days";
import { MEMBERS, seedId } from "./ids";
import type { Shop } from "./shops";

const HOUR = 3_600_000;
/** 台本の題 → 要約・用件・通話の時刻 */
const CALLS: readonly {
	title: string;
	purpose: string | null;
	summary: string;
	/** 何日前の何時何分か。会話の内容（「今夜 7 時」など）と合う時刻にする */
	at: readonly [daysAgo: number, hour: number, minute: number];
	rating?: "good" | "bad";
}[] = [
	{
		title: "«20 分遅れます» は至急で店へ",
		purpose: null,
		summary: "今夜 7 時の佐藤様。20 分ほど遅れるとのこと",
		at: [1, 18, 42],
	},
	{
		title: "日時と人数をまとめて言う",
		purpose: "create",
		summary: "1 月 9 日（土）19:00 に 4 名で予約",
		at: [1, 16, 20],
		rating: "good",
	},
	{
		title: "本人の番号から «8 時に変えて»",
		purpose: "change",
		summary: "1 月 9 日（土）の予約を 19:00 から 20:00 へ変更",
		at: [1, 15, 5],
	},
	{
		title: "駐車場は登録の文で答え、登録の無いことは «店の者から»",
		purpose: null,
		summary: "駐車場の場所を案内。もう 1 つの質問は折り返しが必要",
		at: [2, 17, 31],
	},
	{
		title: "その日がぜんぶ満席なら、別の日を挙げる。合わなければキャンセル待ち",
		purpose: "waitlist",
		summary: "1 月 9 日（土）4 名。満席のためキャンセル待ちに登録",
		at: [2, 14, 10],
	},
	{
		title: "取消は、復唱 → はい → 受付箱",
		purpose: "cancel",
		summary: "1 月 9 日（土）19:00 の 4 名を取り消し",
		at: [3, 13, 2],
	},
	{
		title: "営業電話はつながず、伝言だけ受ける",
		purpose: null,
		summary: "営業の電話。伝言だけ預かり",
		at: [3, 11, 25],
	},
	{
		title: "承認制の店では «お取りしました» と言わない",
		purpose: "create",
		summary: "予約の希望。お店の返事待ち",
		at: [4, 19, 48],
	},
	{
		title: "3 回続けて聞き取れなければ、店へ伝言する",
		purpose: null,
		summary: "聞き取れなかったため、折り返しのお願いとして預かり",
		at: [5, 20, 15],
		rating: "bad",
	},
];

/** 台本の題名を照合する。かっこの種類と空白の違いは無視する */
const plain = (title: string) => title.replace(/[«»「」\s]/g, "");

export async function writeCalls(
	tx: Tx,
	shop: Shop,
	{ nowMs, today }: { nowMs: number; today: string },
): Promise<void> {
	const settings = {
		is_enabled: shop.key === "izakaya",
		confirm_mode: "test",
		greeting_name: shop.name,
		max_party: 8,
		facts: [
			{
				topic: "駐車場",
				keywords: ["駐車場", "車", "パーキング"],
				answer: "専用の駐車場はございません。近くの見本パーキングをお使いください。",
			},
			{ topic: "行き方", keywords: ["行き方", "場所", "駅"], answer: shop.accessNote },
		],
		updated_at: new Date(nowMs),
	} satisfies Partial<Prisma.voice_settingsUncheckedCreateInput>;
	await tx.voice_settings.upsert({
		where: { store_id: shop.storeId },
		create: { ...settings, store_id: shop.storeId },
		update: settings,
		select: { store_id: true },
	});
	if (shop.key !== "izakaya") return;

	const calls: Prisma.callsCreateManyInput[] = [];
	const turns: Prisma.turnsCreateManyInput[] = [];
	const readbacks: Prisma.readbacksCreateManyInput[] = [];
	for (const { title, purpose, summary, at, rating } of CALLS) {
		const scenario = SCENARIOS.find((item) => plain(item.title) === plain(title));
		if (!scenario) throw new Error(`台本がありません: ${title}`);
		const { session } = await play({
			...scenario,
			store: { ...scenario.store, name: shop.name, nameReading: "ミホンサカバ" },
		});
		const id = seedId(`call:${scenario.id}`);
		const [daysAgo, hour, minute] = at;
		const startedMs = toInstant(addDays(today, -daysAgo), hour * 60 + minute, TIME_ZONE).getTime();
		const lastMs = Math.max(...session.turns.map((turn) => turn.atMs)) - session.startedMs;
		const endedAt = new Date(startedMs + lastMs + 6_000);
		calls.push({
			id,
			store_id: shop.storeId,
			channel: "browser",
			mode: "rule",
			ledger: "mock",
			caller_e164: "+818000009999",
			purpose,
			outcome: session.outcome ?? "abandoned",
			ended_reason: "completed",
			summary,
			session: JSON.parse(JSON.stringify(session)) as Prisma.InputJsonObject,
			rating: rating ?? null,
			rating_note: rating === "bad" ? "雑音のある場所からの電話だった" : null,
			started_by: MEMBERS[0].userId,
			started_at: new Date(startedMs),
			ended_at: endedAt,
			purge_after: new Date(startedMs + 90 * 24 * HOUR),
		});
		for (const turn of session.turns) {
			const ms = turn.atMs - session.startedMs;
			turns.push({
				id: seedId(`call:${scenario.id}:${turn.seq}`),
				call_id: id,
				seq: turn.seq,
				speaker: turn.speaker,
				text: turn.text,
				is_interrupted: turn.isInterrupted,
				started_ms: ms,
				ended_ms: ms + Math.min(9_000, 400 + turn.text.length * 90),
			});
		}
		for (const [index, readback] of session.readbacks.entries()) {
			if (readback.status === "prepared") continue;
			readbacks.push({
				id: seedId(`call:${scenario.id}:readback:${index}`),
				call_id: id,
				kind: readback.kind,
				snapshot: JSON.parse(JSON.stringify(readback.snapshot)) as Prisma.InputJsonObject,
				text: readback.text,
				status: readback.status,
				accepted_turn_id: readback.acceptedSeq === null ? null : seedId(`call:${scenario.id}:${readback.acceptedSeq}`),
				created_at: new Date(startedMs + lastMs),
			});
		}
	}
	await tx.calls.createMany({ data: calls });
	await tx.turns.createMany({ data: turns });
	await tx.readbacks.createMany({ data: readbacks });
}
