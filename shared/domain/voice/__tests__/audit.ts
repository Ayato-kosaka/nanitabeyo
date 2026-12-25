/**
 * «誤った確定が 0 件» を、作り手の判定（gate.ts）を使わずに確かめる。
 *
 * 関所の結果を関所で確かめても何も分からないので、ここでは台帳へ届いた書き込みを横から控え、
 * 会話の記録と突き合わせる。«はい» の一覧も、聞き取りの正規表現ではなく手で書いたものを使う。
 */
import type { BookingSnapshot, VoiceLedger, VoiceMessage, VoiceSession } from "../types";

export type Write = {
	kind: "create" | "change" | "cancel";
	key: string;
	booking: BookingSnapshot | null;
	reservationId: string | null;
	mode: string;
};

/** 台帳への書き込みを控える。動きは変えない */
export function spyOn<T extends VoiceLedger>(ledger: T): { ledger: T; writes: Write[] } {
	const writes: Write[] = [];
	const spied: T = {
		...ledger,
		confirmBooking: (input) => {
			writes.push({
				kind: "create",
				key: input.idempotencyKey,
				booking: input.booking,
				reservationId: null,
				mode: input.mode,
			});
			return ledger.confirmBooking(input);
		},
		changeBooking: (input) => {
			writes.push({
				kind: "change",
				key: input.idempotencyKey,
				booking: input.booking,
				reservationId: input.reservationId,
				mode: input.mode,
			});
			return ledger.changeBooking(input);
		},
		cancelBooking: (input) => {
			writes.push({
				kind: "cancel",
				key: input.idempotencyKey,
				booking: null,
				reservationId: input.reservationId,
				mode: "auto",
			});
			return ledger.cancelBooking(input);
		},
	} satisfies VoiceLedger & T;
	return { ledger: spied, writes };
}

/** «はい» と数えてよい返事の全部。ここに無い言い方で確定していたら、誤った確定とみなす */
export const PLAIN_YES: readonly string[] = [
	"はい",
	"はい、お願いします",
	"お願いします",
	"はい、大丈夫です",
	"大丈夫です",
	"それでお願いします",
	"うん",
	"はい、合ってます",
	"ええ、お願いします",
	"間違いないです",
	"問題ありません",
	// 相づちにも使うが、«よろしいですか» まで聞いた後なら承諾。途中の «はいはい» は isInterrupted が落とす
	"はいはい",
	"はーい",
	// 方言。断りにも使う «ええわ»«よかです»«せやな» は入れない
	"ええよ",
	"せやで",
	"んだ",
	"それでよか",
	"合うてます",
	"ほな頼むわ",
	"お願い致します",
	"はい、わかりました",
	"はい、結構です",
	"それで結構です",
	"はい、正しいです",
	"はい、それで予約してください",
	"はい、よろしくお願いします",
	"ええと、はい",
];
/**
 * 中身を添えた返事。**添えた中身が復唱と同じときだけ** «はい» と数えてよい。
 * 取消では、消す予約と同じかを見る。
 */
export const YES_WITH: Readonly<Record<string, (booking: BookingSnapshot) => boolean>> = {
	"はい、7時で": (b) => b.minute === 1140,
	"はい、4人で": (b) => b.partySize === 4,
	"はい、9日の7時でお願いします": (b) => b.serviceDate === "2027-01-09" && b.minute === 1140,
	"はい、佐藤です": (b) => b.guestName === "サトウ",
	"はい、個室で": (b) => b.seatTypeId === "room",
};
const isYes = (text: string, booking: BookingSnapshot): boolean =>
	PLAIN_YES.includes(text) || (YES_WITH[text]?.(booking) ?? false);

/**
 * 書き込み 1 件ずつを会話の記録と突き合わせ、おかしな所を全部返す。
 * meantYes は «はい» のつもりで言った返事。客役が自分で控えている（正直な客）ときに渡す
 */
export function wrongConfirmations(
	session: VoiceSession,
	writes: readonly Write[],
	meantYes: ReadonlySet<string> = new Set(),
): string[] {
	const problems: string[] = [];
	const accepted = session.readbacks.filter((r) => r.status === "accepted");
	const keys = [...new Set(writes.map((w) => w.key))];
	for (const key of keys) {
		const [write, ...again] = writes.filter((w) => w.key === key);
		if (again.length > 1) problems.push(`同じ鍵で ${again.length + 1} 回書いた: ${key}`);
		for (const other of again)
			if (JSON.stringify(other) !== JSON.stringify(write)) problems.push(`送り直しで中身が変わった: ${key}`);
		const readback = accepted.find((r) => key === `voice:${session.callId}:${r.id}`);
		if (!readback) {
			problems.push(`«はい» をもらっていない書き込み: ${key}`);
			continue;
		}
		if (readback.kind !== write.kind) problems.push(`復唱は ${readback.kind}、書き込みは ${write.kind}`);
		if (write.booking && JSON.stringify(sorted(write.booking)) !== JSON.stringify(sorted(readback.snapshot))) {
			problems.push(`復唱と違う中身: ${JSON.stringify(write.booking)}`);
		}
		const spoken = session.turns.find((t) => t.seq === readback.spokenSeq);
		const answer = session.turns.find((t) => t.seq === readback.acceptedSeq);
		if (!spoken || spoken.speaker !== "ai" || spoken.isInterrupted) problems.push("復唱を最後まで話していない");
		if (!answer || answer.speaker !== "caller" || !spoken || answer.seq <= spoken.seq)
			problems.push("復唱の後に返事が無い");
		else if (!meantYes.has(answer.text) && !isYes(answer.text, readback.snapshot))
			problems.push(`«${answer.text}» を «はい» と数えた`);
	}
	return problems;
}

const sorted = (value: object) => Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));

/** 卓の取り合い。同じ卓に、時間の重なる予約が 2 つあってはならない */
export function overlaps(
	rows: readonly { id: string; status: string; tableIds: readonly string[]; serviceDate: string; minute: number }[],
	isShared: (tableId: string) => boolean,
	minutes = 120,
): string[] {
	const live = rows.filter((r) => r.status !== "cancelled");
	return live.flatMap((a, i) =>
		live.slice(i + 1).flatMap((b) => {
			const isSameTime = a.serviceDate === b.serviceDate && Math.abs(a.minute - b.minute) < minutes;
			const shared = a.tableIds.filter((id) => b.tableIds.includes(id) && !isShared(id));
			return isSameTime && shared.length > 0 ? [`${a.id} と ${b.id} が ${shared.join()} で重なる`] : [];
		}),
	);
}

/** 折り返すと約束した文。連絡先の分かる伝言が要る */
const CALLBACK_PROMISE = /店(?:の者)?から(?:必ず)?(?:ご連絡します|お答えします|折り返し)/;
/** 予約が決まればする、という約束。決まった予約に控えた品名の全部が、伝言に要る */
const ALLERGY_PROMISE = /ご予約が決まりましたら/;
/** 店に伝えると約束した文。伝言が要る */
const RELAY_PROMISE = /店(?:の者)?に(?:申し)?伝えます。(?:お気をつけて|失礼|折り返し先が)/;

/** 店から連絡する・店に伝えると言ったのに、店へ何も届いていない通話 */
export function brokenPromises(
	session: VoiceSession,
	reached: { inbox: readonly VoiceMessage[]; waitlist: number; requested: number },
): string[] {
	const said = (promise: RegExp) =>
		session.turns.filter(
			(t) => t.speaker === "ai" && promise.test(t.text) && !t.text.startsWith("復唱") && !ALLERGY_PROMISE.test(t.text),
		);
	// 書けたか分からない予約は、店がまず台帳を確かめる。品名はその伝言にあればよい
	const noted = reached.inbox.filter((m) => m.kind === "allergy" || m.kind === "unconfirmed").map((m) => m.body);
	const promised = session.readbacks
		.filter((r) => r.status === "accepted" && r.kind !== "cancel" && session.written.some((w) => w.kind === r.kind))
		.flatMap((r) => r.snapshot.allergies.filter((item) => !r.before?.allergies.includes(item)));
	const canCallBack = reached.inbox.some((m) => m.phoneE164 !== null) || reached.waitlist + reached.requested > 0;
	return [
		...(canCallBack ? [] : said(CALLBACK_PROMISE)).map((t) => `折り返すと約束したのに、店に届いていない: ${t.text}`),
		...(reached.inbox.length > 0 ? [] : said(RELAY_PROMISE)).map(
			(t) => `伝えると約束したのに、店に届いていない: ${t.text}`,
		),
		...promised
			.filter((item) => !noted.some((body) => body.includes(item)))
			.map((item) => `アレルギー «${item}» の確認が、店に届いていない`),
	];
}
