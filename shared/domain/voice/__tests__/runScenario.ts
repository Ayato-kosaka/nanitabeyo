/**
 * 台本を規則の会話へ流し、台帳の最後の状態と突き合わせる。
 */
import { assessCall } from "../assess";
import { converse, transcript, type ConverseResult, type VoiceEvent } from "../dialogue";
import { createVoiceSession } from "../desk";
import { createMockLedger, type MockLedger } from "../mockLedger";
import { SAMPLE_STORE, SAMPLE_TABLES } from "../sampleStore";
import { CALLER, SCENARIO_NOW, type Scenario, type ScenarioBooking, type ScenarioStep } from "../scenarios";
import type { VoiceEnv, VoiceSession, VoiceStore } from "../types";
import { toInstant } from "../../serviceDate";
import { brokenPromises, spyOn, wrongConfirmations, type Write } from "./audit";

/** 台本の合否に使う台帳の最後の状態。模擬の台帳でも、Postgres の台帳から読んだものでもよい */
export type LedgerView = Pick<MockLedger, "reservations" | "inbox" | "waitlist" | "changeRequests">;
export type Played = {
	session: VoiceSession;
	writes: readonly Write[];
	ledger: LedgerView;
	store: VoiceStore;
	replies: string[];
	nowMs: number;
};

export type PlayHooks = {
	/** 1 言ごとに状態を見る */
	onStep?: (played: Played, step: ScenarioStep) => void;
};

export function setUp(
	scenario: Pick<
		Scenario,
		| "now"
		| "caller"
		| "store"
		| "bookings"
		| "blocks"
		| "holdMinutes"
		| "leadMinutes"
		| "canTransfer"
		| "staffAnswers"
		| "faults"
	>,
) {
	const store: VoiceStore = { ...SAMPLE_STORE, ...scenario.store };
	const { date, minute } = scenario.now ?? SCENARIO_NOW;
	const clock = { nowMs: toInstant(date, minute, store.timeZone).getTime() };
	const { ledger, writes } = spyOn(
		createMockLedger({
			store,
			now: () => clock.nowMs,
			tables: SAMPLE_TABLES,
			bookings: (scenario.bookings ?? []).map((b, i) => ({
				childCount: 0,
				seatTypeId: null,
				courseId: null,
				guestName: "サトウ",
				guestPhoneE164: CALLER,
				allergies: [],
				...b,
				request: b.request ?? null,
				code: b.code ?? `A${100 + i}`,
				lockNo: 1,
			})),
			blocks: scenario.blocks,
			holdMinutes: scenario.holdMinutes,
			leadMinutes: scenario.leadMinutes,
			staffAnswers: scenario.staffAnswers,
			faults: scenario.faults,
		}),
	);
	let ids = 0;
	const env = (): VoiceEnv => ({
		store,
		ledger,
		nowMs: clock.nowMs,
		newId: () => `readback-${++ids}`,
		canTransfer: scenario.canTransfer ?? false,
	});
	const session = createVoiceSession({
		callId: "call-1",
		callerPhoneE164: scenario.caller === undefined ? CALLER : scenario.caller,
		nowMs: clock.nowMs,
	});
	return { store, ledger, writes, clock, env, session };
}

export const promisesOf = (session: VoiceSession, ledger: LedgerView): string[] =>
	brokenPromises(session, {
		inbox: ledger.inbox(),
		waitlist: ledger.waitlist().length,
		requested: ledger.reservations().filter((r) => r.status === "requested").length + ledger.changeRequests().length,
	});

export async function play(scenario: Scenario, hooks: PlayHooks = {}): Promise<Played & { ledger: MockLedger }> {
	const { store, ledger, writes, clock, env, session: first } = setUp(scenario);
	let session = first;
	const replies: string[] = [];
	const send = async (event: VoiceEvent): Promise<ConverseResult> => {
		// 途中の状態は JSON で保存できなければならない
		const result = await converse(JSON.parse(JSON.stringify(session)) as VoiceSession, event, env());
		session = result.session;
		return result;
	};
	await send({ type: "start" });
	for (const [index, step] of scenario.steps.entries()) {
		clock.nowMs += (step.wait ?? 0) * 60_000 + 5_000;
		if (scenario.downFrom === index + 1) ledger.setDown(true);
		if (step.other) {
			const isTaken = ledger.bookByOther({
				childCount: 0,
				seatTypeId: null,
				courseId: null,
				serviceDate: "",
				minute: 0,
				partySize: 2,
				...step.other.slot,
			});
			if (isTaken !== step.other.isTaken) throw new Error(`ほかの客の予約が ${isTaken ? "取れた" : "取れなかった"}`);
		}
		const event: VoiceEvent = step.hangup
			? { type: "hangup" }
			: step.silence
				? { type: "silence" }
				: { type: "heard", text: step.say!, alternatives: step.alternatives, cutIn: step.cutIn ?? false };
		const result = await send(event);
		replies.push(result.lines.map((line) => line.text).join(""));
		hooks.onStep?.({ session, writes, ledger, store, replies, nowMs: clock.nowMs }, step);
	}
	return { session, writes, ledger, store, replies, nowMs: clock.nowMs };
}

const WRITES_BY_OUTCOME: ReadonlySet<string | null> = new Set(["booked", "requested", "changed", "cancelled"]);

const KEYS = [
	"serviceDate",
	"minute",
	"partySize",
	"childCount",
	"seatTypeId",
	"courseId",
	"guestName",
	"guestPhoneE164",
	"status",
] as const;

/** 台本と違った所を全部。空なら合格 */
export function differences(scenario: Scenario, played: Played): string[] {
	const { session, ledger, replies } = played;
	const problems = [...wrongConfirmations(session, played.writes), ...promisesOf(session, ledger)];
	if (assessCall(session).doubts.includes("claimed")) problems.push("書けていない予約を «お取りしました» と言った");
	scenario.steps.forEach((step, i) => {
		for (const word of step.ai ?? [])
			if (!replies[i].includes(word)) problems.push(`${i + 1} 番目の返事に «${word}» が無い: ${replies[i]}`);
		for (const word of step.notAi ?? [])
			if (replies[i].includes(word)) problems.push(`${i + 1} 番目の返事に «${word}» がある: ${replies[i]}`);
	});

	const live = ledger.reservations().filter((r) => r.status !== "cancelled" && !r.id.startsWith("other-"));
	const matches = (want: ScenarioBooking, got: (typeof live)[number]) =>
		KEYS.every((key) => want[key] === undefined || want[key] === got[key]) &&
		(want.allergies === undefined || want.allergies.join() === got.allergies.join()) &&
		(want.request === undefined ? got.request === null : (got.request ?? "").includes(want.request));
	const left = [...live];
	for (const want of scenario.expect.bookings) {
		const at = left.findIndex((got) => matches(want, got));
		if (at < 0) problems.push(`予約が無い: ${JSON.stringify(want)}`);
		else left.splice(at, 1);
	}
	for (const extra of left) problems.push(`余計な予約: ${JSON.stringify(extra)}`);

	if (scenario.expect.waitlist !== undefined && ledger.waitlist().length !== scenario.expect.waitlist) {
		problems.push(`キャンセル待ちが ${ledger.waitlist().length} 件`);
	}
	if (scenario.expect.inbox) {
		const inbox = [...ledger.inbox()];
		for (const want of scenario.expect.inbox) {
			const at = inbox.findIndex(
				(m) =>
					m.kind === want.kind &&
					(want.isUrgent === undefined || m.isUrgent === want.isUrgent) &&
					m.body.includes(want.body ?? ""),
			);
			if (at < 0) problems.push(`伝言が無い: ${JSON.stringify(want)}`);
			else inbox.splice(at, 1);
		}
		for (const extra of inbox) problems.push(`余計な伝言: ${extra.kind} ${extra.body}`);
	}
	const written = new Set(played.writes.map((w) => w.key)).size;
	if (written !== (scenario.expect.writes ?? (WRITES_BY_OUTCOME.has(scenario.expect.outcome) ? 1 : 0)))
		problems.push(`台帳へ ${written} 件書いた`);
	if (session.outcome !== scenario.expect.outcome)
		problems.push(`結果が ${session.outcome}（${scenario.expect.outcome} のはず）`);
	if (scenario.expect.isEnded !== undefined && session.isEnded !== scenario.expect.isEnded)
		problems.push(`終わり方が違う: isEnded=${session.isEnded}`);
	return problems;
}

export const show = (played: Played): string => transcript(played.session);
