/** #2194 ほかの台帳の «状態» の言い方を、こちらの予約のステータスへ直す。 */
import type { ReservationStatus } from "../reservationStatus";
import { isBlankWord, nfkc } from "./text";

export type ImportedStatus = Extract<
	ReservationStatus,
	"requested" | "confirmed" | "seated" | "left" | "cancelled" | "no_show"
>;

const BEFORE_VISIT = /未来店|未着席|未入店|来店予定|来店前|来店待ち/;

/** 上から順に見る。«無断キャンセル» を «キャンセル» と、«未来店» を «来店» と読まないため */
const PATTERNS: readonly [RegExp, ImportedStatus | null][] = [
	[/無断|ノーショ[ーウ]|no[-_]?show|来店なし|来店せず|不来店/, "no_show"],
	[BEFORE_VISIT, "confirmed"],
	[/未確定|未承認|未回答/, "requested"],
	// «未予約» «キャンセル不可» «取消なし»。打ち消している言葉を、打ち消す前の意味で読まない
	[/未(?:予約|受付|完了|終了|会計|精算|キャンセル|取消|確認|定)|(?:不可|なし|無し|ない|せず|停止)$/, null],
	[/キャンセル待ち|順番待ち|waitlist/, "requested"],
	[/キャンセル|取消|取り消し|中止|辞退|お断り|cancell?ed|cancell?ation|declined|cxl|不成立/, "cancelled"],
	[/仮予約|仮押|^仮$|返事待ち|返答待ち|確認待ち|承認待ち|リクエスト|pending|requested|tentative/, "requested"],
	[/来店済|会計済|退店|完了|終了|精算済|利用済|visited|completed?|finished|departed|left|^paid$/, "left"],
	[/来店中|着席|入店|食事中|在席|seated|arrived/, "seated"],
	[/^(?:来店|済|済み|来店あり)$/, "left"],
	[/確定|予約済|受付|予約中|予約$|予約あり|変更済|通常|有効|confirmed|booked|reserved|active|^ok$/, "confirmed"],
];

export type StatusResult = {
	status: ImportedStatus | null;
	/** 書いてあるが、読めなかった */
	isUnknown: boolean;
	/** «来る前» と言っている。過ぎた予約なら、来たのか来なかったのか分からない */
	isBeforeVisit: boolean;
};

export function parseStatus(raw: string): StatusResult {
	const text = nfkc(raw).replace(/\s/g, "").toLowerCase();
	if (isBlankWord(text)) return { status: null, isUnknown: false, isBeforeVisit: false };
	const found = PATTERNS.find(([pattern]) => pattern.test(text));
	return {
		status: found?.[1] ?? null,
		isUnknown: !found?.[1],
		isBeforeVisit: BEFORE_VISIT.test(text),
	};
}
