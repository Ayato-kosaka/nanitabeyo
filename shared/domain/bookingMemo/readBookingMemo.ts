/**
 * #2282 電話のメモ（打った文・録音から変換した文）から、予約の内容を読み取る。
 *
 * 【設計】
 * - 端末の中だけで動く純粋な関数。通信が切断されていても読み取れ、氏名や電話番号が端末の外へ出ない。
 * - 日付・時刻・人数・コース・アレルギーの読み方は、電話の聞き取り（shared/domain/voice の hear）と同じ。
 *   ここで持つのは «メモの書き方» と «どこまで確かか» の判断だけ。
 * - 項目として読めた範囲を文から除き、意味のある言葉が残った文は «別の用件» とみなす（«21 時に電車»）。その中の
 *   日付や人数は、ほかに記載が無いときの候補にとどめ、文は書かれたまま担当者へ示す。読み取れなかった言葉を捨てない。
 * - 結果は入力欄の下書きにしかならない。登録するかどうかは担当者が決める。
 */
import { MAX_ALLERGY_LENGTH } from "../ledger/commands";
import { periodsFor, type ServicePeriod } from "../availability";
import { japaneseHolidayName } from "../holidays";
import { addDays, dayOfWeek } from "../serviceDate";
import { cutText } from "../storableText";
import { hear, type Hearing } from "../voice/hear";
import { voiceClock, type DateWhy } from "../voice/hearDate";
import { checkJapanesePhone, type PhoneWhy } from "../voice/hearContact";
import type { PartyWhy, PartyWords } from "../voice/hearParty";
import { minutesOf, resolveTime } from "../voice/hearTime";
import { ANY, NO_COURSE } from "../voice/hearWishes";
import { spokenCourses, spokenSeatTypes } from "../voice/spokenNames";
import { toHiragana } from "../voice/text";
import type { TimeWords } from "../voice/types";
import { foodRecords, mentionsFood, withoutFood, type FoodRecord } from "./memoFood";
import { memoNames, type MemoName } from "./memoName";
import { COMPANY, HONORIFIC, splitMemo, toSpoken, type MemoLine, type MemoPiece } from "./memoText";
import type { BookingMemo, MemoContext, MemoParty, MemoPurpose, MemoRead, MemoWhy } from "./types";

const missing = <T>(why: MemoWhy | null = null): MemoRead<T> => ({ state: "missing", why });
const sure = <T>(value: T): MemoRead<T> => ({ state: "sure", value });
const check = <T>(value: T, why: MemoWhy, options: readonly T[] = [value]): MemoRead<T> => ({
	state: "check",
	value,
	options,
	why,
});

/** 昼と夜のどちらにも当てはまる時刻は、夜の営業時間とみなす */
const EVENING_FROM = 16 * 60;
const DAY_STARTS = 9 * 60;

export function readBookingMemo(input: string, ctx: MemoContext): BookingMemo {
	const { store, nowMs } = ctx;
	const settings = {
		timeZone: store.timeZone,
		dayEndHour: store.dayEndHour,
		slotMinutes: store.slotMinutes,
		seatTypes: spokenSeatTypes(store.seatTypes),
		courses: spokenCourses(store.courses),
		facts: [],
	};
	const hasHalfRoom = store.seatTypes.some(({ name }) => name.includes("半個室"));
	const hearText = (text: string) =>
		// 登録に «半個室» が無ければ、«個室» の希望と読まない
		hear(hasHalfRoom ? text : text.replace(/半個室/g, "半室"), {
			store: settings,
			nowMs,
			asking: "purpose",
			near: null,
			isWritten: ctx.isSpoken !== true,
		});
	const lines = splitMemo(input);
	const pieces = lines.flatMap((line) => line.pieces);
	const names = memoNames(pieces);
	const foods = foodsOf(pieces, (text) => hearText(text).allergies?.items ?? []);
	const inFoods = new Set(foods.flatMap((record) => record.pieces));
	const partsOf = lines.map((line) =>
		line.pieces
			.filter((piece) => !inFoods.has(piece) && !isWhole(piece))
			.map((piece) => readPart(piece, { names, hearText })),
	);
	const parts = partsOf.flat();
	const join = (isWanted: (part: Part) => boolean, textOf = (part: Part) => part.spoken) =>
		hearText(
			joinChildren(
				partsOf
					.map((line) => line.filter(isWanted).map(textOf).join("、"))
					.filter((line) => line !== "")
					.join("。"),
			),
		);

	const facts = join(
		(part) => part.isFact,
		// 空白で区切った «4名 キャンセル» をつないで、4 名の取り消しと読まない
		(part) =>
			(part.purpose === "cancel" ? part.spoken.replace(CANCEL, "") : part.spoken).replace(COUNT_OF_COURSE, "$1"),
	);
	const inRemarks = [
		...parts.filter((part) => !part.isFact).map((part) => part.spoken),
		...foods.flatMap((record) =>
			record.pieces.map(({ text }) => toSpoken({ label: null, text: withoutFood(withoutNames(text, names)) }).text),
		),
	];
	const remarks = hearText(joinChildren(inRemarks.join("。")));
	const date = orFromRemark(readDate(facts, ctx), () => readDate(remarks, ctx));
	const hasTimeRange = parts.some((part) => part.hasTimeRange);
	const partyInFacts = orElse(partyIn(facts), [() => partyIn(join((part) => part.isFact))]);
	const party = withChildren(
		orFromRemark(partyInFacts, () => partyIn(remarks)),
		pieces,
	);
	const steady = join((part) => part.isFact || !IS_CONDITIONAL.test(part.text));
	const notes = pieces.filter((piece) => isWhole(piece) && piece.label !== "staff").map(({ text }) => text);
	const written = hearText(notes.map((text) => toSpoken({ label: null, text }).text).join("。"));
	/** 備考の «前回は個室» は、今回の希望とは限らない */
	const fromNotes = <T>(read: MemoRead<T>) => (notes.some((text) => IS_CONDITIONAL.test(text)) ? inRemark(read) : read);
	const course = orElse(readCourse(steady, lines, ctx), [
		() => fromNotes(readCourse(written, [], ctx)),
		() => inRemark(readCourse(remarks, [], ctx)),
	]);
	const seatTypeId = orElse(readSeat(steady), [() => fromNotes(readSeat(written)), () => inRemark(readSeat(remarks))]);
	const purpose = readPurpose(parts, party);
	return {
		purpose,
		date,
		minute: orFromRemark(readTime(facts, date, hasTimeRange, ctx), () => readTime(remarks, date, false, ctx)),
		party,
		name: readName(names, ctx),
		phone: readPhone(lines, facts, ctx),
		course,
		seatTypeId,
		allergies: readAllergies(foods),
		...readRemarks(pieces, parts, foods, {
			names,
			hasParty: party.state !== "missing",
			hasTime: facts.time.kind !== "none",
			hasCourse: course.state !== "missing",
			courseWhy: course.state === "missing" ? course.why : null,
		}),
	};
}

/** 書かれたまま扱う文。アレルギー・コース・席のほかは読み取らない */
const isWhole = ({ label }: MemoPiece) =>
	label === "note" || label === "request" || label === "staff" || label === "aside";

/** 予約の内容に見つからない項目を、ほかの用件の中から «要確認» として挙げる */
function orFromRemark<T>(read: MemoRead<T>, find: () => MemoRead<T>): MemoRead<T> {
	return read.state === "missing" && read.why === null ? inRemark(find()) : read;
}
const inRemark = <T>(read: MemoRead<T>): MemoRead<T> => {
	if (read.state === "missing") return missing();
	return check(read.value, "in_remark", read.state === "check" ? read.options : [read.value]);
};
const orElse = <T>(first: MemoRead<T>, others: readonly (() => MemoRead<T>)[]): MemoRead<T> =>
	others.reduce((read, next) => (read.state === "missing" && read.why === null ? next() : read), first);

// ---- 1 つの文が、予約の内容か、別の用件か ------------------------------------------------

type Part = {
	piece: MemoPiece;
	/** 氏名を除いた文 */
	text: string;
	spoken: string;
	hearing: Hearing;
	hasTimeRange: boolean;
	/** 予約の内容だけを書いた文か。違えば «別の用件» として、書かれたまま示す */
	isFact: boolean;
	/** 項目として読めた範囲を除いて、意味のある言葉が残ったか */
	hasMore: boolean;
	/** 抜き出した希望。前に別の用件があるか、希望に付いた数が除かれていれば null（元の文のまま示す） */
	wish: string | null;
	purpose: MemoPurpose | null;
	company: string | null;
};

/** 項目に付いて書かれる、それだけでは意味を持たない言葉。plain（ひらがな・算用数字）で比べる */
const FILLERS = [
	"じゃなくて?|ではなくて?|やっぱり?|やはり|うち|内訳|全部で|全員で|みんなで|合わせて|合計で?|計|含めて?|込み",
	"お世話になっ?て?(?:い|お)?り?ます|お世話になります|(?:いつも)?ありがとうございます|すみません(?:が)?|すいません(?:が)?|恐れ入りますが?",
	"(?:よろしく|宜しく)(?:どうぞ)?|お願い(?:でき(?:ます(?:か|でしょうか)?|れば))?(?:いた|致)?(?:し(?:ます|たい|ました)?)?|承知(?:いた|致)?しました|かしこまりました",
	"もしもし|それでは|では|はい|ええと?|えっと|あの|なんですけ(?:れ)?ど|んですけ(?:れ)?ど|んですが|(?:ん|の)?です(?:けど|けれど|が|ね|よ)?|でした|ます(?:けど|が)?|ました",
	"第[1-3]希望|(?:ご|お)?予約(?:名)?(?:を|で|の)?(?:取りたい|とりたい|したい|(?:いた|致)?します|希望|ください)?|新規",
	"(?:で|に|へ)?(?:伺い?たい|うかがいたい|行きたい|いきたい|伺います|行きます)|したい|ください",
	"(?:お|ご)?名前|名義|こちら|お客(?:様|さま)?|(?:様|さま|さん)|大人|おとな|人数|時間|日時|日付",
	"(?:ちょうど|ぴったり|ころ|ごろ|頃|すぎ|過ぎ|くらい|ぐらい|ほど|前後|程度|位|以降|から|より|スタート|すたーと|開始|着|予定|希望|入り)",
	"午前|午後|お?昼|夜|晩|朝|夕方|らんち|でぃなー|(?:席|せき|こーす)",
	"[のにではがをともへかやおご]",
	"[\\s\\u0000、。・~:→()!?.,+&-]",
];
const FILLER = new RegExp(FILLERS.join("|"), "g");
const ONLY_FILLER = new RegExp(FILLERS.slice(0, -2).join("|"), "g");
/** お祝いなどの希望。日付と時刻に続けて書かれていれば、予約の内容の一部 */
const FACT_KINDS = ["date", "time", "party"] as const;
/** «コース4名»。来店の人数ではなく、コースの数 */
const COUNT_OF_COURSE = /((?:コース|\d品)(?:が|は|を|×|x)?)\d{1,3}(?:名|人|つ|個)様?/g;
const CANCEL = /キャンセル|取り?消し?/g;
/** 決まっていない・以前の話・打ち消し。この文の席やコースは、希望とは限らない */
const IS_CONDITIONAL =
	/なければ|無ければ|あれば|空いて|空けば|できれば|可能なら|前回|以前|いつも|相談|確認|たら|不可|[?]/;
const IS_HEDGED = /かも|可能性|場合|たら|なら|不可|なし|ない|待ち|料|規定|ポリシー|予定/;

function readPart(
	piece: MemoPiece,
	{ names, hearText }: { names: readonly MemoName[]; hearText: (text: string) => Hearing },
): Part {
	const { label } = piece;
	const { rest: company, name: withoutCompany } = splitCompany(piece.text, names);
	const text = withoutNames(withoutCompany, names);
	const hasName = text !== withoutCompany;
	const { text: spoken, hasTimeRange } = toSpoken({ label, text });
	const hearing = hearText(spoken);
	const { date, time, party, phone, seat, course } = hearing;
	const { plain } = hearing.text;
	const spans = [date, time, party, phone, seat, course].flatMap((heard) => (heard.kind === "none" ? [] : heard.spans));
	const purpose = purposeOf(hearing, piece.text);
	let left = blankOut(plain, spans);
	// «席の変更»。何を変更するかは、用件の種類だけでは伝わらない
	const hasTopic = purpose !== null && /(?:席|せき|こーす|時間|日時|日付|人数|名前)の?変更/.test(left);
	if (hasName) left = left.replace(/^[、\u0000]*(?:より|から)の?お?(?:電話|連絡)(?:あり|有り?)?/, "");
	if (purpose !== null)
		left = left.replace(/(?:予約)?(?:を|に|の)?(?:きゃんせる|取り?消し?|変更)(?:希望|したい)?/g, "");
	// «5000円のコース»。登録に無い金額は、readRemarks が示す
	if (priceOf(piece) !== null) left = left.replace(/\d{4,6}円?の?(?:こーす)?/, "");
	// «昨日来店» は以前の話。«19 時来店» は予約の内容
	if (date.kind !== "invalid") left = left.replace(/ご?来店/g, "");
	const hasFact = hasName || spans.length > 0;
	const more = left
		.replace(hasFact || label !== null ? FILLER : ONLY_FILLER, "")
		.replace(/^[のにではがをとも、。!?.\s\u0000-]$/, "");
	// «4、5 人» の 4。数字だけの文は、次の文の一部
	const isNumber = /^\d{1,2}$/.test(plain);
	// «9 時まで»。来店ではなく、退店の時刻
	const isUntil = !hasTimeRange && label === null && /\d(?:時半?|分|:\d{2})まで/.test(plain);
	const isPhone = label === "phone";
	const hasMore =
		(more !== "" && !isNumber && !isPhone) ||
		// «かに» は助詞の «か»«に» ではない
		mentionsFood(left) ||
		hasTopic ||
		isUntil ||
		(party.kind === "value" && party.value.kind === "delta");
	const kinds = FACT_KINDS.filter((key) => hearing[key].kind !== "none").length;
	const { wish } = hearing;
	const beforeWish = wish === null ? "" : left.slice(0, plain.indexOf(toHiragana(wish.slice(0, 2))));
	const isBlank = (words: string) => words.replace(FILLER, "") === "";
	const isLabelled = label !== null && label !== "name";
	return {
		piece,
		text,
		spoken,
		hearing,
		hasTimeRange,
		hasMore,
		wish: wish !== null && isBlank(beforeWish) && text.includes(wish) ? wish : null,
		// 希望の前に別の用件があれば、日付と時刻もその用件のものかもしれない
		isFact:
			!hasMore ||
			isLabelled ||
			(wish !== null && kinds >= 2 && isBlank(beforeWish.replace(/できれば|可能(?:なら|であれば)/, ""))),
		purpose,
		company,
	};
}

const blankOut = (text: string, spans: readonly { start: number; end: number }[]) =>
	spans.reduce((out, { start, end }) => out.slice(0, start) + "\u0000".repeat(end - start) + out.slice(end), text);

/** 氏名の中の漢数字（«三人様» ではなく «一人さん» のような名前）や曜日を、人数や日付と読まない */
const withoutNames = (text: string, names: readonly MemoName[]) =>
	names.reduce(
		(rest, { name, written }) =>
			rest
				.split(written)
				.join("、")
				.replace(new RegExp(`${escape(name)}${HONORIFIC}`, "g"), "、"),
		text,
	);

/** «見本商事の田中様» の会社名。氏名の欄には入れず、担当者へ示す */
function splitCompany(text: string, names: readonly MemoName[]): { rest: string | null; name: string } {
	const written = names.map((name) => name.written).find((name) => text.includes(name));
	const at = written === undefined ? 0 : text.indexOf(written);
	const before = text.slice(0, at).replace(/の$/, "");
	return COMPANY.test(before) && !/\d/.test(before)
		? { rest: before, name: text.slice(at) }
		: { rest: null, name: text };
}

/** «小学生1、未就学児1» を、お子様 2 名として読む */
function joinChildren(text: string): string {
	const kinds = /(小学生|未就学児?|幼児|乳幼児|乳児|園児|赤ちゃん)(\d{1,2})(?:人|名)?様?/g;
	const found = [...text.matchAll(kinds)];
	if (new Set(found.map((m) => m[1])).size < 2) return text;
	const total = found.reduce((sum, m) => sum + Number(m[2]), 0);
	let isFirst = true;
	return text.replace(kinds, () => {
		const words = isFirst ? `子ども${total}人` : "";
		isFirst = false;
		return words;
	});
}

// ---- 用件 --------------------------------------------------------------------

function purposeOf({ purpose }: Hearing, text: string): MemoPurpose | null {
	if (IS_HEDGED.test(text)) return null;
	if (purpose === "cancel") return "cancel";
	return purpose === "change" && /変更|変え|ずらし|増え|増や|減|キャンセル|取り?消/.test(text) ? "change" : null;
}

function readPurpose(parts: readonly Part[], party: MemoRead<MemoParty>): MemoRead<MemoPurpose> {
	const found = parts.flatMap(({ purpose, hearing }) => {
		if (purpose === null) return [];
		// «4名 … 1名追加» は、新しい予約の人数の補足とも読める。人数が書かれていなければ、すでにある予約の話
		const isDelta = hearing.party.kind === "value" && hearing.party.value.kind === "delta";
		return isDelta && party.state !== "missing" ? [] : [purpose];
	});
	return found.length > 0 ? check(found[0], "not_new", [...new Set(found)]) : missing();
}

// ---- 日付 --------------------------------------------------------------------

const DATE_WHY: Readonly<Record<DateWhy, MemoWhy>> = {
	which_week: "which_week",
	mismatch: "date_mismatch",
	after_midnight: "after_midnight",
	several: "several",
	too_wide: "date_too_wide",
	around: "around",
	not_this_month: "next_month",
	no_such_date: "no_such_date",
	past: "date_past",
};
/** どの週か・どの月かが分かる言葉。これが無い曜日は «直近の» と推定したもの */
const SAYS_WEEK = /\d日|\d\/\d|\d月|(?:^|[^毎])週|末|今度|こんど|第\d|最初|最後|最終/;
const SAYS_MONTH = /月|\d\/\d|\d日後/;

/** これより先の日付は、過ぎた日付の書き間違いのことがある（1 月に書いた «12/28»） */
const FAR_DAYS = 180;

function readDate({ date, text }: Hearing, { store, nowMs }: MemoContext): MemoRead<string> {
	if (date.kind === "none") return missing();
	if (date.kind === "invalid") return missing(DATE_WHY[date.why]);
	if (date.kind === "ambiguous") {
		if (date.options.length === 0) return missing(DATE_WHY[date.why]);
		return check(date.options[0], DATE_WHY[date.why], date.options);
	}
	const words = date.spans.map(({ start, end }) => text.plain.slice(start, end)).join("、");
	const today = voiceClock(nowMs, store).serviceDate;
	if (!/\d{4}/.test(words) && date.value > addDays(today, FAR_DAYS)) return check(date.value, "far_ahead");
	if (!date.isInferred) return sure(date.value);
	if (/曜|\([日月火水木金土]\)/.test(words) && !SAYS_WEEK.test(text.plain)) return check(date.value, "weekday_only");
	if (
		/\d日/.test(words) &&
		!SAYS_MONTH.test(words) &&
		!/来月|再来月|今月/.test(text.plain) &&
		date.value.slice(0, 7) !== today.slice(0, 7)
	)
		return check(date.value, "next_month");
	return sure(date.value);
}

// ---- 時刻 --------------------------------------------------------------------

function periodsOn(date: string, { store }: MemoContext): ServicePeriod[] {
	return periodsFor(store.periods, date, store.overrides[date] ?? [], {
		isHoliday: japaneseHolidayName(date) !== null,
		rule: store.holidayRule,
	});
}

function readTime(
	{ time }: Hearing,
	date: MemoRead<string>,
	hasTimeRange: boolean,
	ctx: MemoContext,
): MemoRead<number> {
	if (time.kind === "none" || time.kind === "invalid") return missing();
	const { slotMinutes } = ctx.store;
	const serviceDate = date.state === "missing" ? ctx.selectedDate : date.value;
	const periods = periodsOn(serviceDate, ctx);
	const resolve = (words: TimeWords): MemoRead<number> => {
		// 休業日は照合する営業時間が無い。店舗のふだんの営業時間で午前・午後を決める
		const hours = periods.length > 0 ? periods : usualPeriods(serviceDate, ctx);
		const resolved = resolveTime(words, hours, slotMinutes);
		if (resolved.kind === "outside") {
			// 深夜営業の無い店舗の «1 時» を、翌日の 1 時にしない
			const daytime = minutesOf(words).filter((minute) => minute >= DAY_STARTS && minute < 24 * 60);
			const value = daytime.length === 0 || daytime.includes(resolved.guess) ? resolved.guess : daytime[0];
			return check(value, "outside_hours", daytime.length > 1 ? daytime : [value]);
		}
		if (resolved.kind === "ambiguous") {
			const said = words.hour * 60 + words.minute;
			const value =
				resolved.why === "day_or_night"
					? (resolved.options.find((minute) => minute >= EVENING_FROM) ?? resolved.options[0])
					: [...resolved.options].sort(
							(a, b) => Math.abs((a % 720) - (said % 720)) - Math.abs((b % 720) - (said % 720)),
						)[0];
			return check(value, resolved.why, resolved.options);
		}
		if (words.about !== "exact") return check(resolved.minute, "around");
		// «19 時»«夜 7 時» は確か。«7 時» は営業時間と照合して夜とした値
		if (words.part === null && words.hour < 12) return check(resolved.minute, "by_hours");
		return sure(resolved.minute);
	};
	if (time.kind === "ambiguous") {
		const options = [
			...new Set(
				time.options.flatMap((words) => {
					const read = resolve(words);
					return read.state === "missing" ? [] : [read.value];
				}),
			),
		];
		return options.length === 0 ? missing() : check(options[0], "several", options);
	}
	const read = resolve(time.value);
	return hasTimeRange && read.state === "sure" ? check(read.value, "time_range") : read;
}

/** 定休日や臨時休業の日に、ほかの曜日の営業時間を借りる */
function usualPeriods(date: string, { store }: MemoContext): ServicePeriod[] {
	const weekday = dayOfWeek(date);
	const near = [...store.periods].sort(
		(a, b) => Number(b.daysOfWeek.includes(weekday)) - Number(a.daysOfWeek.includes(weekday)),
	);
	return near.filter(({ startMinute }, i) => near.findIndex((p) => p.startMinute === startMinute) === i);
}

// ---- 人数 --------------------------------------------------------------------

const PARTY_WHY: Readonly<Record<PartyWhy, MemoWhy>> = {
	range: "around",
	with_children: "with_children",
	with_speaker: "with_speaker",
	mismatch: "party_mismatch",
	several: "several",
	too_few: "several",
};
const partyOf = (words: PartyWords): MemoParty | null =>
	words.kind === "total" ? { partySize: words.partySize, childCount: words.childCount ?? 0 } : null;

const ABOUT = /^様?(?:くらい|ぐらい|ほど|前後|程度|位)/;

/** お子様の記載。«子ども椅子» だけでも、お子様が来店する */
const CHILD =
	/お子(?:様|さま|さん|ちゃん)|子ども|子供|こども|子連れ|小学生|未就学|幼児|乳児|園児|赤ちゃん|キッズ|ベビー|(?:^|[^一-龥])[子小]\d/;
const NO_CHILD = new RegExp(`(?:${CHILD.source})(?:は|が)?(?:なし|無し|無い|ない|いない|いません|0|不可|不要)`);

/** お子様の記載があるのに、人数が分からなければ «0 名» と確定しない */
function withChildren(party: MemoRead<MemoParty>, pieces: readonly MemoPiece[]): MemoRead<MemoParty> {
	if (party.state !== "sure" || party.value.childCount > 0) return party;
	const hasChild = pieces.some(({ raw }) => CHILD.test(raw) && !NO_CHILD.test(raw));
	return hasChild ? check(party.value, "with_children") : party;
}

function partyIn({ party, text }: Hearing): MemoRead<MemoParty> {
	if (party.kind === "none" || party.kind === "invalid") return missing();
	if (party.kind === "value") {
		const value = partyOf(party.value);
		if (!value) return missing();
		return party.spans.some(({ end }) => ABOUT.test(text.plain.slice(end))) ? check(value, "around") : sure(value);
	}
	const options = party.options.map(partyOf).filter((value): value is MemoParty => value !== null);
	if (options.length === 0) return missing();
	// 少なく見積もると、当日に席が足りない
	const [value] = [...options].sort((a, b) => b.partySize - a.partySize);
	return check(value, PARTY_WHY[party.why], options);
}

// ---- 氏名・電話番号 ------------------------------------------------------------

function readName(names: readonly MemoName[], { isSpoken }: MemoContext): MemoRead<string> {
	const [first] = names;
	if (!first) return missing();
	if (names.length > 1)
		return check(
			first.name,
			"several",
			names.map(({ name }) => name),
		);
	if (first.why) return check(first.name, first.why, first.options);
	return isSpoken ? check(first.name, "spoken") : sure(first.name);
}

const PHONE_WHY: Readonly<Record<PhoneWhy, MemoWhy>> = {
	too_short: "phone_short",
	too_long: "phone_long",
	bad_prefix: "phone_prefix",
};

function readPhone(lines: readonly MemoLine[], main: Hearing, { isSpoken }: MemoContext): MemoRead<string> {
	const written = lines.flatMap((line) => [
		...line.phones,
		// «TEL 1234567» のように、市外局番や桁が足りない番号も «書かれていた» ことを伝える
		...line.pieces.filter(({ label }) => label === "phone").flatMap(({ text }) => digitsOf(text)),
	]);
	const numbers = [...new Set(written)];
	if (numbers.length === 0) {
		const { phone } = main;
		if (phone.kind === "value") return check(phone.value, "spoken");
		return missing(phone.kind === "invalid" ? PHONE_WHY[phone.why] : null);
	}
	const reads = numbers.map(readNumber);
	const [first] = reads;
	if (reads.length > 1) {
		return check(
			first.value,
			"several",
			reads.map(({ value }) => value),
		);
	}
	if (first.why) return check(first.value, first.why);
	return isSpoken ? check(first.value, "spoken") : sure(first.value);
}

const digitsOf = (text: string): string[] => {
	const digits = text.replace(/\D/g, "");
	return digits.length >= 4 ? [digits] : [];
};

function readNumber(number: string): { value: string; why: MemoWhy | null } {
	if (number.startsWith("+") && !number.startsWith("+81")) {
		return { value: number, why: /^\+[1-9]\d{7,14}$/.test(number) ? null : "phone_short" };
	}
	const digits = number.startsWith("+81") ? `0${number.slice(3).replace(/^0/, "")}` : number;
	const checked = checkJapanesePhone(digits);
	if (!checked.ok && digits.length < 10) return { value: digits, why: "phone_short" };
	return checked.ok ? { value: checked.e164, why: null } : { value: digits, why: PHONE_WHY[checked.why] };
}

// ---- コース・席・アレルギー ------------------------------------------------------

const priceOf = ({ label, text }: MemoPiece): number | null => {
	const found = /(\d{4,6})円?(?:の)?コース/.exec(text) ?? (label === "course" ? /(\d{4,6})/.exec(text) : null);
	return found ? Number(found[1]) : null;
};

const SEAT_ONLY_OR = /席のみ(?:か|または|or)|(?:か|または|or)席のみ/;

function readCourse({ course }: Hearing, lines: readonly MemoLine[], { store }: MemoContext): MemoRead<string | null> {
	const idOf = (id: string) => (id === NO_COURSE ? null : id);
	if (course.kind === "ambiguous") {
		const options = course.options.map(idOf);
		return check(options[0], course.why === "several" ? "several" : "course_unclear", options);
	}
	// «5000円のコース»。金額だけでは、改定前の案内と取り違えることがある
	const price = lines
		.flatMap(({ pieces }) => pieces)
		.map(priceOf)
		.find((amount) => amount !== null);
	const priced = store.courses.filter(({ priceAmount }) => priceAmount !== null && priceAmount === price);
	if (course.kind === "value") {
		if (course.value !== NO_COURSE) return sure(course.value);
		// «席のみか5000円コース» のように、コースの可能性も書かれている
		if (priced.length > 0) return check(null, "several", [null, ...priced.map(({ id }) => id)]);
		const isUndecided = lines.some(({ pieces }) => pieces.some(({ text }) => SEAT_ONLY_OR.test(text)));
		return isUndecided ? check(null, "course_unclear", [null]) : sure(null);
	}
	if (priced.length > 0) {
		const options = priced.map(({ id }) => id);
		return check(options[0], "by_price", options);
	}
	return missing(price || (course.kind === "invalid" && course.why === "unknown") ? "unknown_course" : null);
}

function readSeat({ seat }: Hearing): MemoRead<string> {
	if (seat.kind === "value") return seat.value === ANY ? missing() : sure(seat.value);
	return seat.kind === "ambiguous" && seat.options.length > 0
		? check(seat.options[0], "several", seat.options)
		: missing();
}

/** 本文の記載と、備考・要望・括弧の中の記載を、それぞれまとめて読む */
function foodsOf(pieces: readonly MemoPiece[], hearItems: (text: string) => readonly string[]): readonly FoodRecord[] {
	const written = pieces.filter(({ label }) => label === "note" || label === "request");
	const inNotes = written.map(({ text }) =>
		text
			.split(/[、,。;/ ]+/)
			.filter((words) => words !== "")
			.map((words): MemoPiece => ({ label: null, text: words, raw: words })),
	);
	return [pieces, ...inNotes].flatMap((group) => foodRecords(group, hearItems));
}

/** 予約に登録できる長さに収める。全文は申し送りに残す */
const shortened = (item: string) =>
	item.length > MAX_ALLERGY_LENGTH ? `${cutText(item, MAX_ALLERGY_LENGTH - 1)}…` : item;

function readAllergies(records: readonly FoodRecord[]): MemoRead<readonly string[]> {
	if (records.length === 0) return missing();
	const items = [...new Set(records.flatMap((record) => record.items.map(shortened)))];
	const has = (kind: FoodRecord["kind"]) => records.some((record) => record.kind === kind);
	if (has("severe")) return check(items, "severe");
	if (has("items")) return check(items, "allergy");
	if (has("unclear")) return check(items, "allergy_unclear");
	// «そばアレルギーなし» は、ほかの品名のアレルギーが無いとは言っていない
	const isPlain = records.every(({ pieces: [piece] }) => /^アレルギー/.test(piece.raw));
	return isPlain ? sure([]) : check([], "allergy");
}

// ---- 要望と、読み取らなかった文 ------------------------------------------------------

function readRemarks(
	pieces: readonly MemoPiece[],
	parts: readonly Part[],
	foods: readonly FoodRecord[],
	known: {
		names: readonly MemoName[];
		hasParty: boolean;
		hasTime: boolean;
		hasCourse: boolean;
		courseWhy: MemoWhy | null;
	},
): { request: MemoRead<string>; rest: string[] } {
	const requests: string[] = [];
	const rest: string[] = [];
	const partOf = new Map(parts.map((part) => [part.piece, part]));
	const recordOf = new Map(foods.flatMap((record) => record.pieces.map((piece) => [piece, record] as const)));
	const names = known.names.map(({ written }) => written);
	for (const piece of pieces) {
		const { label, text, raw } = piece;
		const record = recordOf.get(piece);
		const part = partOf.get(piece);
		if (record) {
			if (hasMoreThanFood(piece, record)) rest.push(raw);
		} else if (label === "request") requests.push(text);
		else if (label === "note" || label === "staff" || label === "aside") rest.push(text);
		else if (label === "name") {
			const left = names.reduce((words, name) => words.split(name).join(""), text);
			if (left === text || !/^(?:です|と申します|で予約|[、。 ])*$/.test(left)) rest.push(raw);
		} else if (part) {
			const { hearing, company, hasMore, isFact } = part;
			if (company !== null) rest.push(company);
			const wish = label === "seat" || label === null ? hearing.wish : null;
			const words =
				company === null ? trimmed(raw, part.text, known.names) : trimmed(part.text, part.text, known.names);
			if (wish !== null) requests.push(isFact ? (part.wish ?? words) : words);
			else if (hasMore) rest.push(words);
			// 時刻が書かれていない «夜»、人数が書かれていない数字、来店の人数とは別の «コース4名»、登録に無いコース
			else if (
				(!known.hasTime && /昼|夜|晩|朝|夕方|午前|午後|ランチ|ディナー/.test(text)) ||
				// «鈴木 4 19時»。人数とは限らない数字
				(!known.hasParty && /^\d{1,2}$/.test(text)) ||
				(known.hasParty && new RegExp(COUNT_OF_COURSE.source).test(part.spoken)) ||
				// «コース希望»。どのコースかは決まっていない
				(!known.hasCourse && text.includes("コース")) ||
				(known.courseWhy === "unknown_course" && (hearing.course.kind === "invalid" || priceOf(piece) !== null))
			)
				rest.push(raw);
			else if (hearing.seat.kind === "invalid" || hearing.course.kind === "invalid") rest.push(raw);
		}
	}
	const request = [...new Set(requests)].join("、");
	return { request: request === "" ? missing() : sure(request), rest: [...new Set(rest)] };
}

/** 氏名が端に付いているだけなら、氏名を除いた言葉にする（«見本の田中様» → 見本） */
function trimmed(raw: string, text: string, names: readonly MemoName[]): string {
	if (!names.some(({ written }) => raw.includes(written)) || /[^、].*、+.*[^、]/.test(text)) return raw;
	return (
		text
			.replace(/^[、 ]+|[、 ]+$/g, "")
			.replace(/^の|の$/g, "")
			.trim() || raw
	);
}

/** 品名のほかに書かれていること（«1名えびアレルギー» の人数、重い症状） */
function hasMoreThanFood({ text }: MemoPiece, { kind, items }: FoodRecord): boolean {
	if (kind === "unclear") return items.some((item) => shortened(item) !== item);
	if (kind === "none") return !/^(?:アレルギー|特に|とくに|なし|無|ない|あり?ません|ございません)/.test(text);
	if (kind === "severe") return true;
	const left = items
		.reduce((rest, item) => rest.split(item).join(""), text)
		.replace(
			/アレルギー|あれるぎー|アレ(?=$|有|あり)|有り?|あり(?:ます)?|NG|不可|厳禁|禁止|[✕✖×❌]|だめ|ダメ|駄目|苦手|嫌い|抜き|除く|なし|です|食べ(?:ら)?れ(?:ない|ません)/gi,
			"",
		)
		.replace(/[のがはもとや、,・:=。 ]/g, "");
	return left !== "";
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
