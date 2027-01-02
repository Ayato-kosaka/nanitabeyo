/**
 * #2282 規則で読み取れなかった項目を、大規模言語モデルなどで補うときの受け渡し。
 *
 * 【設計】
 * - 補うのは «読み取れなかった» 項目だけ。規則で読めた値は書き換えない。補った値は必ず «要確認» にする。
 * - 氏名・電話番号・アレルギーなど健康に関する記載は補わず、文からも取り除いて渡す。受け付けた担当者の名前も渡さない。氏名と電話番号を読み取れていない文には、
 *   どこに氏名が書かれているか分からないので、渡さない（お客様の情報を外部のサービスへ出さない）。
 * - 相手の答えは型も範囲も信用しない。使えない値は捨てる。
 */
import { addDays } from "../serviceDate";
import { cutText } from "../storableText";
import { isAboutHealth } from "./memoFood";
import { HONORIFIC, splitMemo } from "./memoText";
import type { BookingMemo, MemoKey, MemoRead } from "./types";

export const COMPLETABLE = ["date", "minute", "party", "course", "request"] as const satisfies readonly MemoKey[];
export type CompletableKey = (typeof COMPLETABLE)[number];

/** 補完の相手に渡すもの。これ以外は渡さない */
export type CompletionRequest = {
	/** 氏名と電話番号を伏せた文 */
	text: string;
	today: string;
	wanted: readonly CompletableKey[];
	courses: readonly { id: string; name: string }[];
};
export type CompletionResult = {
	date?: string | null;
	/** 営業日の 0:00 からの分 */
	minute?: number | null;
	partySize?: number | null;
	childCount?: number | null;
	courseId?: string | null;
	request?: string | null;
};

/** この 3 つがそろっていれば、補完を呼ばない */
const NEEDED = ["date", "minute", "party"] as const;
const NAME_MARK = "（氏名）";

/** 渡してよい文が作れないとき・補う項目が無いときは null */
export function completionRequestOf(
	input: string,
	memo: BookingMemo,
	{ today, courses }: Pick<CompletionRequest, "today" | "courses">,
): CompletionRequest | null {
	if (!NEEDED.some((key) => memo[key].state === "missing") || memo.name.state === "missing") return null;
	// 推測した氏名・始まりを決めきれない氏名は、取り違えていると本当の氏名が文に残る
	if (memo.name.state === "check" && (memo.name.why === "guessed_name" || memo.name.why === "unclear_name"))
		return null;
	// すでにある予約の変更・キャンセルは、新規の登録として補わない
	if (memo.purpose.state !== "missing") return null;
	const names = memo.name.state === "check" ? memo.name.options : [memo.name.value];
	const text = splitMemo(input)
		.map(({ pieces }) =>
			pieces
				.filter(({ label }) => label !== "name" && label !== "phone" && label !== "allergy" && label !== "staff")
				.map((piece) => names.reduce((rest, name) => rest.split(name).join(NAME_MARK), piece.text))
				.filter((piece) => !isAboutHealth(piece))
				.map((piece) => piece.replace(new RegExp(`${NAME_MARK}${HONORIFIC}?`, "g"), NAME_MARK))
				.join("、"),
		)
		.filter((line) => line !== "")
		.join("\n");
	// 書き方の崩れた番号が残っているかもしれない文は渡さない
	if (text === "" || /\d(?:[^\d\n]?\d){5,}/.test(text)) return null;
	return { text, today, wanted: COMPLETABLE.filter((key) => memo[key].state === "missing"), courses };
}

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && addDays(value, 0) === value;
const isWhole = (value: unknown, min: number, max: number): value is number =>
	Number.isInteger(value) && min <= (value as number) && (value as number) <= max;
const filled = <T>(value: T): MemoRead<T> => ({ state: "check", value, options: [value], why: "completed" });

/** 読み取れなかった項目だけを埋める */
export function completeMemo(
	memo: BookingMemo,
	result: CompletionResult,
	{ today, courses }: Pick<CompletionRequest, "today" | "courses">,
): BookingMemo {
	const next = { ...memo };
	const { date, minute, partySize, childCount, courseId, request } = result;
	if (memo.date.state === "missing" && typeof date === "string" && isDate(date) && date >= today)
		next.date = filled(date);
	if (memo.minute.state === "missing" && isWhole(minute, 0, 30 * 60)) next.minute = filled(minute);
	if (memo.party.state === "missing" && isWhole(partySize, 1, 99)) {
		next.party = filled({ partySize, childCount: isWhole(childCount, 0, partySize) ? childCount : 0 });
	}
	if (memo.course.state === "missing" && courses.some(({ id }) => id === courseId)) next.course = filled(courseId!);
	if (memo.request.state === "missing" && typeof request === "string" && request.trim() !== "") {
		next.request = filled(cutText(request.trim(), 200));
	}
	return next;
}
