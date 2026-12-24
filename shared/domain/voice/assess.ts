import { hearName, nameSpan } from "./hearContact";
import { JA } from "./say.ja";
import { isSameSurname } from "./surnames";
import { readSpeech } from "./text";
import type { ReadbackKind, Spoken, VoiceSession } from "./types";

/**
 * #2194 通話の確度。店の人が、どの通話を確かめればよいかを決めるための目安。
 *
 * 【設計】音声モデルに自分の自信を答えさせない（外れているときほど自信を持って答える）。
 * 会話の記録と、台帳に書けたものを突き合わせて、食い違いの数で決める。
 */
export const CALL_DOUBTS = [
	/** 台帳に書けていないのに、AI が «お取りしました» と話した */
	"claimed",
	/** 書けたか分からないまま終わった */
	"uncertain",
	/** 控えた名前を、客の言葉の文字起こしから読み取れない */
	"name",
	/** 復唱の数字や名前を、AI が言い間違えた */
	"misread",
	/** 復唱に «違います» が 2 回以上あった */
	"corrected",
] as const;
export type CallDoubt = (typeof CALL_DOUBTS)[number];
export type CallConfidence = "high" | "medium" | "low";
export type CallAssessment = {
	/** 予約の書き込みが無い通話は null */
	confidence: CallConfidence | null;
	doubts: readonly CallDoubt[];
};

const CLAIMS: readonly [ReadbackKind, RegExp][] = [
	["create", /お取り(?:いた)?しました|予約(?:を|が|は)?、?(?:お?取れ|確定|完了|登録|お?受け|承り)[^。]{0,6}ました/],
	["change", /予約[^。]{0,40}変更(?:いた)?(?:し|され|が完了し)ました/],
	["cancel", /(?:予約[^。]{0,20}|^)(?:取り?消し?|キャンセル)(?:を|が)?(?:いた)?(?:し|され|完了し|承り)ました/],
];
const CORRECTIONS: Record<ReadbackKind, Spoken> = {
	create: JA.notBookedYet,
	change: JA.notChangedYet,
	cancel: JA.notCancelledYet,
};

/** AI がこの文で «済んだ» と言った手続きのうち、台帳に書けていないもの */
function falseClaim(text: string, { written }: VoiceSession): ReadbackKind | null {
	const plain = text.normalize("NFKC").replace(/\s/g, "");
	const claim = CLAIMS.find(([, words]) => words.test(plain))?.[0];
	// 店の返事を待っているものは、まだ «お取りした» ではない
	return claim && !written.some(({ kind, isRequest }) => kind === claim && !isRequest) ? claim : null;
}

/** いま AI が事実と違うことを言い終えたところなら、すぐに訂正する文 */
export function correctionOf(session: VoiceSession): Spoken | null {
	const last = session.turns[session.turns.length - 1];
	if (last?.speaker !== "ai") return null;
	const claim = falseClaim(last.text, session);
	return claim && CORRECTIONS[claim];
}

function isNameHeard({ turns }: VoiceSession, name: string): boolean {
	return turns.some(({ speaker, text }) => {
		if (speaker !== "caller") return false;
		const speech = readSpeech(text);
		const heard = hearName(speech, { isAsked: true });
		return (heard !== null && isSameSurname(heard.name, name)) || nameSpan(speech.plain, name) !== null;
	});
}

export function assessCall(session: VoiceSession): CallAssessment {
	const { readbacks, written, turns } = session;
	const accepted = readbacks.filter(({ status }) => status === "accepted");
	const isClaimed = turns.some(({ speaker, text }) => speaker === "ai" && falseClaim(text, session) !== null);
	const found: Record<CallDoubt, boolean> = {
		claimed: isClaimed,
		uncertain: session.isUncertain,
		name: accepted.some(
			({ kind, snapshot }) =>
				kind === "create" && snapshot.guestName !== null && !isNameHeard(session, snapshot.guestName),
		),
		misread: written.length > 0 && readbacks.some(({ misreadCount }) => misreadCount > 0),
		corrected: written.length > 0 && readbacks.filter(({ status }) => status === "rejected").length >= 2,
	};
	const doubts = CALL_DOUBTS.filter((doubt) => found[doubt]);
	const isLow = found.claimed || found.uncertain || doubts.length >= 2;
	if (written.length === 0 && !isLow) return { confidence: null, doubts: [] };
	return { confidence: isLow ? "low" : doubts.length === 1 ? "medium" : "high", doubts };
}
