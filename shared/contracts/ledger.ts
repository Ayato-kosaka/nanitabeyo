/**
 * #2194 台帳の口（`/v1/business/stores/:storeId/snapshot`・`/changes`・`/mutations`）の入出力。
 *
 * 【設計】操作の意味と判定は shared/domain/ledger が正。ここは «形が合っているか» と «長すぎないか» だけを見る。
 * 上限の値は DB の CHECK に合わせる（越えると 500 ではなく 400 で返したい）。
 */
import { z } from "zod";
import { isEmail } from "../domain/guestBooking";
import type { CalendarDay } from "../domain/ledger/calendar";
import { ACTOR_KINDS, LOCK_KINDS, RESERVATION_SOURCES, type LedgerState, type PatchOp } from "../domain/ledger/types";
import { MAX_ALLERGY_LENGTH, ON_CONFLICT, type LedgerCommand } from "../domain/ledger/commands";
import type { LedgerReason, LedgerWarning } from "../domain/ledger/reasons";
import { RESERVATION_ACTIONS } from "../domain/reservationStatus";
import { addDays, isServiceDate } from "../domain/serviceDate";
import { hasUnstorableText } from "../domain/storableText";

const id = z.string().uuid();
const ms = z.number().int().min(0).max(4_102_444_800_000);
const text = (max: number) => z.string().max(max);
const optionalText = (max: number) => text(max).nullable();
const partySize = z.number().int().min(1).max(1000);
const minutes = z.number().int().min(5).max(1440);
const tableIds = z.array(id).max(50);
const override = text(200).nullable().optional();
const onConflict = z.enum(ON_CONFLICT).optional();
export const serviceDateSchema = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine(isServiceDate, "invalid_date");

/** お客様のメールアドレス。画面の入力欄（isEmailLike）と同じ検査 */
export const guestEmailSchema = z.string().max(254).refine(isEmail, "invalid_email");
const details = z.object({
	guestId: id.nullable(),
	guestName: optionalText(100),
	guestPhoneE164: z
		.string()
		.regex(/^\+[1-9]\d{4,14}$/)
		.nullable(),
	guestEmail: guestEmailSchema.nullable(),
	guestLanguage: text(20),
	guestRequest: optionalText(2000),
	allergies: z.array(text(MAX_ALLERGY_LENGTH)).max(50),
	occasion: optionalText(100),
	staffNote: optionalText(2000),
	tags: z.array(text(50)).max(50),
	answers: z.record(z.unknown()),
	lateMinutes: z.number().int().min(1).max(480).nullable(),
	takenByStaffId: id.nullable(),
	billAmount: z.number().int().min(0).max(1_000_000_000_000).nullable(),
});
const course = z.object({
	courseId: id,
	quantity: z.number().int().min(1).max(1000),
	note: optionalText(500).optional(),
});
const schedule = z.object({
	startMs: ms,
	durationMinutes: minutes,
	partySize,
	childCount: z.number().int().min(0).max(1000),
	seatTypeId: id.nullable(),
	isPrivateHire: z.boolean(),
	courses: z.array(course).max(50),
});
const changes = details.merge(schedule).partial();
const base = z
	.object({ lockNo: z.number().int().min(0), values: changes.extend({ tableIds: tableIds.optional() }).optional() })
	.optional();

/** 配席の確定後に、スタッフが確認した席の移動（#2302） */
const confirmedMoves = z.object({
	tableIds: tableIds.min(1),
	moves: z
		.array(z.object({ reservationId: id, startMs: ms, partySize, from: tableIds.min(1), to: tableIds.min(1) }))
		.min(1)
		.max(20),
});

const reservation = z.object({
	id,
	code: z.string().regex(/^[0-9A-Z-]{3,12}$/),
	source: z.enum(RESERVATION_SOURCES),
	startMs: ms,
	partySize,
	childCount: z.number().int().min(0).max(1000).optional(),
	durationMinutes: minutes.nullable().optional(),
	details: details.partial().optional(),
	seatTypeId: id.nullable().optional(),
	courses: z.array(course).max(50).optional(),
	isPrivateHire: z.boolean().optional(),
	hold: z.boolean().optional(),
	acceptsShortStay: z.boolean().optional(),
	tableIds: tableIds.nullable().optional(),
	onConflict,
	lockTable: z.boolean().optional(),
	confirmedMoves: confirmedMoves.nullable().optional(),
	sourceMedia: optionalText(100).optional(),
	externalId: optionalText(200).optional(),
	sourceDishMediaId: id.nullable().optional(),
	entryLinkId: id.nullable().optional(),
	referredFromStoreId: id.nullable().optional(),
	needsCallback: z.boolean().optional(),
	override,
});

const place = z.object({ startMs: ms, tableIds });
const command = <T extends LedgerCommand["type"], S extends z.ZodRawShape>(type: T, shape: S) =>
	z.object({ type: z.literal(type), ...shape });

export const ledgerCommandSchema = z.discriminatedUnion("type", [
	command("reservation.create", reservation.shape),
	command("reservation.update", { id, changes, acceptsShortStay: z.boolean().optional(), base, override }),
	command("reservation.action", {
		id,
		action: z.enum(RESERVATION_ACTIONS),
		base,
		tableIds: tableIds.nullable().optional(),
		onConflict,
		cancelledBy: z.enum(["guest", "store", "media", "system"]).optional(),
		cancelReason: optionalText(500).optional(),
		billAmount: details.shape.billAmount.optional(),
	}),
	command("reservation.mark", { id, mark: z.enum(["arrived", "guest_confirmed"]), isOn: z.boolean(), base }),
	command("reservation.extend", { id, endMs: ms, onConflict, base }),
	command("reservation.move_many", {
		moves: z
			.array(z.object({ id, from: place, to: place }))
			.min(1)
			.max(200),
		override,
	}),
	command("seating.assign", {
		reservationId: id,
		tableIds,
		startMs: ms.optional(),
		onConflict,
		lock: z.boolean().optional(),
		override,
		base,
	}),
	command("seating.swap", { reservationIds: z.tuple([id, id]), onConflict, override }),
	command("seating.unassign", { reservationId: id, base }),
	command("seating.lock", { reservationId: id, lock: z.enum(LOCK_KINDS), base }),
	command("seating.apply_plan", {
		moves: z.array(z.object({ reservationId: id, from: tableIds, to: tableIds })).max(500),
	}),
	command("block.add", {
		blocks: z
			.array(z.object({ id, tableId: id.nullable(), startMs: ms, endMs: ms }))
			.min(1)
			.max(200),
		reason: optionalText(200).optional(),
		seriesId: id.nullable().optional(),
		onConflict,
	}),
	command("block.remove", { ids: z.array(id).min(1).max(200) }),
	command("walk_in.seat", {
		id,
		code: reservation.shape.code,
		partySize,
		childCount: reservation.shape.childCount,
		tableIds: tableIds.nullable().optional(),
		durationMinutes: minutes.nullable().optional(),
		details: details.partial().optional(),
		seatTypeId: id.nullable().optional(),
		onConflict,
		waitlistId: id.nullable().optional(),
		override,
	}),
	command("waitlist.add", {
		entry: z.object({
			id,
			kind: z.enum(["cancellation", "walk_in"]),
			partySize,
			guestName: z.string().min(1).max(100),
			desiredFromMs: ms.nullable().optional(),
			desiredToMs: ms.nullable().optional(),
			guestId: id.nullable().optional(),
			guestPhoneE164: details.shape.guestPhoneE164.optional(),
			guestEmail: details.shape.guestEmail.optional(),
			guestLanguage: text(20).optional(),
			seatTypeId: id.nullable().optional(),
			courseId: id.nullable().optional(),
		}),
	}),
	command("waitlist.notify", {
		id,
		offer: z.object({ reservationId: id, code: reservation.shape.code, startMs: ms }).nullable().optional(),
	}),
	command("waitlist.accept", { id }),
	command("waitlist.book", { id, reservation }),
	command("waitlist.close", { id, status: z.enum(["left", "expired"]) }),
	command("waitlist.reception", { isOn: z.boolean() }),
	command("day.freeze", { override }),
	command("day.await_confirm", {}),
	command("day.unfreeze", {}),
	command("day.close", { leaveSeated: z.boolean().optional(), markNoShow: z.boolean().optional() }),
	command("day.reopen", {}),
	command("day.review", {}),
	command("day.freeze_mode", { mode: z.enum(["auto", "manual_confirm"]) }),
	command("section.set", { id, staffId: id, servicePeriodId: id.nullable(), tableIds: z.array(id).max(500) }),
	command("reception.pause", { untilMs: ms.nullable() }),
	command("inbox.resolve", { id }),
	command("inbox.reopen", { id }),
	command("batch.undo", { batchId: id, partial: z.boolean().optional() }),
]);
// 操作を足した・項目を変えたのに検査へ書き忘れたら、ここで型検査が落ちる
type Parsed = z.output<typeof ledgerCommandSchema>;
const matchesDomain: [Parsed, LedgerCommand["type"]] extends [LedgerCommand, Parsed["type"]] ? true : never = true;
void matchesDomain;

export const MUTATION_VERSION = 1;
export const mutationSchema = z.object({
	/** 1 回だけ効かせるための鍵。まとめて元に戻すときの batchId も同じ */
	mutationId: id,
	deviceSeq: z.number().int().min(0),
	v: z.literal(MUTATION_VERSION),
	serviceDate: serviceDateSchema,
	command: ledgerCommandSchema,
	/** 押した時刻（サーバーの時計に直した値） */
	occurredMs: ms,
	/** 端末が覚えている «押した人»。共用端末で、切れている間に交代した人を履歴に残すためだけに使う */
	actor: z.object({ kind: z.enum(ACTOR_KINDS), id: z.string().max(100).nullable(), name: optionalText(200) }),
});
export type Mutation = z.output<typeof mutationSchema>;
/** 読み取れなかった 1 件。version は端末のほうが新しい（サーバーを前の版へ戻した）とき */
export type UnreadableMutation = {
	mutationId: string;
	unreadable: "unsupported_version" | "invalid_input";
	/** 記録に残す «どこが違ったか»。値は入れない */
	paths: readonly string[];
};
/**
 * `POST .../mutations`。送った順に 1 件ずつ取り込む。
 *
 * 【設計】形の合わない 1 件があっても、束ごと断らない。端末は先頭から順に送るので、束を 400 で返すと、
 * 後ろに並んだ電話予約が永久に届かない。その 1 件だけを «送れなかった操作» として返す。
 * 操作の形を変えるときは v を上げ、古い v をここで新しい形へ直してから渡す（古い版も 30 日は受ける）。
 */
export const mutationsInput = z.object({
	mutations: z
		.array(
			z
				.object({ mutationId: id })
				.passthrough()
				.transform((raw): Mutation | UnreadableMutation => {
					const parsed = mutationSchema.safeParse(raw);
					if (parsed.success) {
						// 保存できない文字は DB の書き込みで失敗し、束ごと 500 になる。1 件だけを返す
						if (!hasUnstorableText(parsed.data)) return parsed.data;
						return { mutationId: raw.mutationId, unreadable: "invalid_input", paths: ["unstorable_text"] };
					}
					const isNewer = typeof raw.v === "number" && raw.v > MUTATION_VERSION;
					return {
						mutationId: raw.mutationId,
						unreadable: isNewer ? "unsupported_version" : "invalid_input",
						paths: parsed.error.issues.slice(0, 5).map((issue) => issue.path.join(".")),
					};
				}),
		)
		.min(1)
		.max(50),
});

/**
 * - applied: そのまま入った
 * - merged: 別の人の変更と両方が入った
 * - conflict: 入ったが、人が確かめることが受付箱に 1 件できた
 * - rejected: 入らなかった
 */
export type MutationOutcome = {
	mutationId: string;
	outcome: "applied" | "merged" | "conflict" | "rejected";
	/** ok / unassigned / fields_merged / forbidden / id_reused / unsupported_version、または台帳の断る理由 */
	code: string;
	reason: LedgerReason | null;
	warnings: readonly LedgerWarning[];
	/** この操作を取り込んだ後の番号。断ったときは null */
	seq: number | null;
};
export type MutationsResult = { results: readonly MutationOutcome[] };

/** `GET .../snapshot?date=` */
export const snapshotInput = z.object({ date: serviceDateSchema });
export type Snapshot = { state: LedgerState; serverTimeMs: number };

/** `GET .../changes?since=`。reset のときは snapshot から取り直す */
export const changesInput = z.object({ since: z.coerce.number().int().min(0) });
export type LedgerChange = { seq: number; patch: readonly PatchOp[] };
export type ChangesPage =
	| { reset: true }
	| { reset: false; seq: number; hasMore: boolean; changes: readonly LedgerChange[]; serverTimeMs: number };

/**
 * «台帳が変わった» の合図を聞く先（Supabase Realtime の private チャンネル。event は changed、中身は { seq } だけ）。
 * 入ってよいかは DB の booking.can_hear_ledger が見る（20261224T0500）。端末の ID は共用端末のときだけ付ける
 */
export const LEDGER_SIGNAL_EVENT = "changed";
export const ledgerSignalTopic = (storeId: string, deviceId: string | null): string =>
	deviceId ? `ledger:${storeId}:${deviceId}` : `ledger:${storeId}`;

/** `GET .../calendar?from=&to=`。日ごとの組数と空き。月をまたいで見ても 1 回で済む長さまで */
export const CALENDAR_MAX_DAYS = 62;
export const calendarInput = z
	.object({ from: serviceDateSchema, to: serviceDateSchema })
	.refine(({ from, to }) => from <= to && to < addDays(from, CALENDAR_MAX_DAYS), {
		message: "date_range",
		path: ["to"],
	});
export type LedgerCalendar = { days: readonly CalendarDay[] };
