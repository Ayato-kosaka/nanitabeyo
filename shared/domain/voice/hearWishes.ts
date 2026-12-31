/**
 * #2194 席・コース・アレルギー・要望を聞き取る。
 *
 * 【設計】
 * - 席とコースは **店が登録したものの中からだけ** 選ぶ。無いもの（«窓側»）は要望として控え、約束しない。
 * - 登録名は店ごとに違い、«2 名掛けテーブル»«日曜限定コース» のように人数や曜日を含む。名前の範囲を
 *   spans で返し、日付・人数の聞き取りに見せない（hear.ts）。
 * - «個室はいりません»«8 品じゃなくて 5 品» の打ち消しと言い直しは、日付や人数と同じ settle で片づける。
 * - アレルギーは言われたままを控える。直したり、まとめたり、対応できるかを判断したりしない。
 *   命にかかわる話が出たら、AI で受け切らずに人へ回す。
 * - «無い» と «食べられない» が 1 つの文に同居する（«私はないですけど、息子が卵を»）。句ごとに見て、
 *   食べられないものが 1 つでもあれば «無い» にしない。
 */
import { cutText } from "../storableText";
import type { Heard } from "./hearDate";
import { foldName, settle, toHiragana, type Mention, type Span, type SpeechText } from "./text";
import type { VoiceCourse, VoiceSeatType, VoiceStore } from "./types";

type Named = { id: string; name: string; aliases: readonly string[] };
type Found = Mention<string> & { name: string };

/** 登録名と別名。長い名前から当てる（«半個室» を «個室» と読まないため） */
function findNamed(plain: string, items: readonly Named[]): Found[] {
	const names = items
		.flatMap((item) => [item.name, ...item.aliases].map((name) => ({ id: item.id, name: foldName(name) })))
		.filter(({ name }) => name.length > 0)
		.sort((a, b) => b.name.length - a.name.length);
	const found: Found[] = [];
	let rest = plain;
	for (const { id, name } of names) {
		// 長音は客の言葉と登録名で書き方が揺れるので、あってもなくても当てる
		const letters = [...name].map((c) => `${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}ー?`).join("");
		for (const m of rest.matchAll(new RegExp(letters, "g"))) {
			const start = m.index!;
			const after = rest.slice(start + m[0].length);
			// 1 文字の名前（«松»）は、«松本» の一部かもしれない
			if (name.length === 1 && !(/(?:^|[^一-龥])$/.test(rest.slice(0, start)) && /^(?:$|[^一-龥])/.test(after)))
				continue;
			const end = start + m[0].length + /^(?:の?(?:席|こーす))?/.exec(after)![0].length;
			found.push({ value: id, name, start, end });
			rest = rest.slice(0, start) + "\u0000".repeat(end - start) + rest.slice(end);
		}
	}
	return found.sort((a, b) => a.start - b.start);
}

/**
 * 席とコースの登録名が文のどこにあるか（値は ID）。名前の中の «2 名»«日曜» を人数や日付と読まないためと、
 * 復唱で正しい席を言ったかを確かめるために使う
 */
export const nameMentions = (
	plain: string,
	store: Pick<VoiceStore, "seatTypes" | "courses">,
): readonly Mention<string>[] => findNamed(plain, [...store.seatTypes, ...store.courses]);

export const ANY = "any";

/** refused は «いらない・嫌だ» と言われた席やコース。残りが 1 つに決まらないので、値にはしない */
export type HeardChoice<Why extends string> = Heard<string, Why> & { refused?: readonly string[] };

const NO_PREFERENCE =
	/どこでも|何でも|なんでも|どれでも|どちらでも|どっちでも|こだわり(?:は)?な|特に(?:は)?(?:ない|な[いし]|あり?ません)|お?任せ|おまかせ|希望はな/;
const PLAIN_NO = /^(?:いいえ|いえ|いや|ない|なし|ありません|大丈夫|特に|とくに)/;
/** «個室はいいです»«個室は大丈夫です»。要らないとも、それでよいとも取れるので、選びも外しもしない */
const UNDECIDED = /^は(?:もう|やっぱり)?、?(?:いい|良い|大丈夫|だいじょうぶ)(?:です|かな|や|わ|[、。]|$)/;
/** «席はおまかせします»。コースの «おまかせ» ではない */
const LEAVES_TO_STORE =
	/(?:席|せき|場所|時間|そちら|お店|あと|他|ほか|それ)(?:は|も|を|に|で)?、?(?:全部|すべて)?お?(?:任せ|まかせ)/;

const isSameId = (a: string, b: string) => a === b;
const missingFrom = (found: readonly Found[], values: readonly string[]) => [
	...new Set(found.map((f) => f.value).filter((id) => !values.includes(id))),
];

/** 席の種類の ID。«どこでも» は ANY */
export function hearSeat(
	text: SpeechText,
	seatTypes: readonly VoiceSeatType[],
	options: { isAsked?: boolean } = {},
): HeardChoice<"several" | "refused"> {
	const { plain } = text;
	const found = findNamed(plain, seatTypes);
	const { values, kept, spans, wasCorrected } = settle(plain, found, isSameId);
	if (values.length === 1 && kept.every((m) => UNDECIDED.test(plain.slice(m.end))))
		return { kind: "ambiguous", options: values, why: "several", spans };
	if (values.length === 1) return { kind: "value", value: values[0], isInferred: false, wasCorrected, spans };
	if (values.length > 1) return { kind: "ambiguous", options: values, why: "several", spans };
	const isFree = NO_PREFERENCE.test(plain) || PLAIN_NO.test(plain);
	if ((options.isAsked && isFree) || /席(?:は|も)?、?(?:どこでも|何でも|なんでも|お?任せ|おまかせ)/.test(plain))
		return { kind: "value", value: ANY, isInferred: false, wasCorrected: false, spans };
	return found.length > 0
		? { kind: "invalid", why: "refused", spans, refused: missingFrom(found, []) }
		: { kind: "none" };
}

/** 席だけの予約 */
export const NO_COURSE = "none";

/** コースの ID。«席だけ» は NO_COURSE。«一番高いの» は 1 つに決まっても必ず確かめる */
export function hearCourse(
	text: SpeechText,
	courses: readonly VoiceCourse[],
	options: { isAsked?: boolean; isSeatAsked?: boolean } = {},
): HeardChoice<"several" | "check" | "refused" | "unknown"> {
	const { plain } = text;
	const named = findNamed(plain, courses);
	const rest = blankAll(plain, named);
	type Choice = Mention<readonly string[]> & { isSure: boolean };
	// «季節のものが食べたい»«あとはおまかせで» は、コースの名前と同じ言葉でも、コースの話とは限らない
	const isAboutCourse = options.isAsked === true || /こーす|\d品/.test(plain);
	const choices: Choice[] = named
		.filter(({ name }) => !(/^お?まかせ$|^お?任せ$/.test(name) && (options.isSeatAsked || LEAVES_TO_STORE.test(plain))))
		.map(({ value, name, start, end }) => ({
			value: [value],
			start,
			end,
			isSure: isAboutCourse || /こーす|\d品/.test(name),
		}));
	for (const m of rest.matchAll(/(\d{1,2})品(?:の?こーす|の)?/g)) {
		const value = courses.filter((course) => course.itemCount === Number(m[1])).map((course) => course.id);
		choices.push({ value, start: m.index!, end: m.index! + m[0].length, isSure: true });
	}
	for (const m of rest.matchAll(
		/席だけ|席のみ|お席だけ|こーす(?:は|が|を)?(?:なし|無し|いらない|いりません|要りません|不要|やめ|結構)|あらかると|単品/g,
	)) {
		choices.push({ value: [NO_COURSE], start: m.index!, end: m.index! + m[0].length, isSure: true });
	}
	choices.sort((a, b) => a.start - b.start);
	// «おまかせの 8 品» は 1 つのことを 2 通りに言っている
	const merged: Choice[] = [];
	for (const choice of choices) {
		const last = merged[merged.length - 1];
		const both = last?.value.filter((id) => choice.value.includes(id)) ?? [];
		if (last && both.length > 0 && /^(?:の|、)*$/.test(plain.slice(last.end, choice.start)))
			merged[merged.length - 1] = { value: both, start: last.start, end: choice.end, isSure: true };
		else merged.push(choice);
	}
	const { values, kept, spans, wasCorrected } = settle(plain, merged, (a, b) => a.join() === b.join());
	const ids = [...new Set(values.flat())];
	if (ids.length > 1) return { kind: "ambiguous", options: ids, why: "several", spans };
	if (ids.length === 1) {
		return kept.some((choice) => choice.isSure && !UNDECIDED.test(plain.slice(choice.end)))
			? { kind: "value", value: ids[0], isInferred: false, wasCorrected, spans }
			: { kind: "ambiguous", options: ids, why: "check", spans };
	}
	// «3 品のコース» は登録に無い。«8 品はやめて» は、代わりをまだ言っていない
	if (values.length > 0) return { kind: "invalid", why: "unknown", spans };
	if (merged.length > 0)
		return { kind: "invalid", why: "refused", spans, refused: [...new Set(merged.flatMap((choice) => choice.value))] };

	const extreme = /(?:1番|いちばん|もっとも)(高|たか|良|いい|よい|安|やす)/.exec(plain);
	const priced = courses.filter((course) => course.priceAmount !== null);
	if (extreme && priced.length > 0) {
		const isCheap = /安|やす/.test(extreme[1]);
		const [best] = [...priced].sort((a, b) => (isCheap ? 1 : -1) * (a.priceAmount! - b.priceAmount!));
		const at = [{ start: extreme.index, end: extreme.index + extreme[0].length }];
		return { kind: "ambiguous", options: [best.id], why: "check", spans: at };
	}
	if (options.isAsked && PLAIN_NO.test(plain))
		return { kind: "value", value: NO_COURSE, isInferred: false, wasCorrected: false, spans: [] };
	return { kind: "none" };
}

const blankAll = (text: string, spans: readonly Span[]): string =>
	spans.reduce((out, { start, end }) => out.slice(0, start) + "\u0000".repeat(end - start) + out.slice(end), text);

export type HeardAllergies = {
	/** 言われたままの品名。空は «無い» */
	items: readonly string[];
	/** 命にかかわる話が出た。店の人へ回す */
	isSevere: boolean;
	/** «分かりません»«聞いてみないと»。無いとは言っていない */
	isUnsure?: boolean;
	/** «卵は大丈夫でした»。前に控えたものから外す */
	cleared?: readonly string[];
};

export const SEVERE = /救急|搬送|入院|呼吸|息が(?:できな|止ま|苦し)|意識(?:が|を)|命に|死にかけ|重度|重い|ショック/;
/** アレルギーの話だと、これだけで分かるもの */
export const SURELY_SEVERE = /アナフィラキシー|あなふぃらきしー|エピペン|えぴぺん/;
const ALLERGY = /アレルギー|あれるぎー|食べられな|食べれな|食べることができ/;
const CANNOT_EAT =
	/(?:が|は|も|の|を)?、?(?:全部|全く|まったく|ちょっと|少し)?(?:だめ|ダメ|駄目|食べられな|食べられませ|食べれな|食べれませ|食べることができ|アレルギー|あれるぎー|苦手|嫌い|きらい|NG|ng|抜き|避け(?:て|た)|控え(?:て|た)|出ます|出る)/;
/** «アレルギーはありません»«食べられないものは特にないです» */
const HAS_NONE =
	/(?:アレルギー|あれるぎー|好き嫌い|(?:食べられない|食べれない|苦手な|だめな|ダメな)(?:物|もの|食材))(?:など|とか)?(?:は|も|が)?、?(?:特に|とくに|誰も|全員|みんな|全く|まったく)*(?:は)?(?:無|な[いし]|あり?ません|ござい(?:ません)|持ってな|持っていな)/;
/** 聞かれた後の «ないです»«全員大丈夫です»。«なしとりんご»（梨）を «無い» と読まないよう、言い切りの形だけ */
const SAYS_NONE =
	/^(?:いえ|いいえ|いや|はい|特に|とくに|は|も|たぶん|多分|おそらく|全員|みんな|誰も|だれも|全く|まったく|私たちは|こちらは|今回は|(?:何|なん|なに)(?:でも|も)|全部|、)*(?:な[いし]|無[いし]|なか|あらへん|ありません|ございません|いません|いない|おりません|大丈夫|だいじょうぶ|平気|問題(?:ない|ありません)|食べられます|食べれます)(?:です|でした|なん|ん|と思(?:います|う|って)|かな|はず|よ|ね|わ|ばい|で|し|が|けど|けれど|ので|から|お願いします)*$/;
const CAN_EAT =
	/(?:は|も|なら)?、?(?:全部|全然|もう)?(?:大丈夫|だいじょうぶ|平気|食べられます|食べれます|食べられる|食べれる|OK|ok|問題ない|問題ありません)/;
const UNSURE =
	/分から|わから|分かりませ|わかりませ|知らな|知りませ|不明|(?:聞いて|確認して|確かめて)(?:み(?:ない|ます|る)|おき|から|ない)|確認(?:します|いたします|が必要)|はっきりし/;
/** アレルギーの言葉が無いときは、食べ物だと分かるものだけを拾う（«7 時はだめ» を控えない） */
export const FOOD =
	/えび|エビ|海老|かに|カニ|蟹|甲殻|そば|ソバ|蕎麦|卵|玉子|たまご|タマゴ|乳|牛乳|チーズ|小麦|グルテン|ピーナ|落花生|ナッツ|くるみ|クルミ|カシュー|アーモンド|いくら|イクラ|いか|イカ|たこ|タコ|貝|牡蠣|かき|カキ|鮭|さば|サバ|鯖|青魚|魚|生もの|なまもの|刺身|牛肉|豚肉|鶏肉|肉|大豆|ごま|ゴマ|もも|桃|キウイ|バナナ|りんご|オレンジ|マンゴー|山芋|やまいも|まつたけ|松茸|ゼラチン|パクチー|にんにく|ねぎ|アルコール/;
/** «と»«や» で切ったり、後ろの «も»«の» を取ったりすると壊れる品名 */
const UNSPLITTABLE =
	/(?:辛い|からい|甘い|苦い|冷たい|熱い|光り|ひかり)(?:もの|物)|とまと|とうもろこし|とうふ|とろろ|なっとう|とりにく|ぽてと|もやし|(?:生|なま|干|漬け?)もの|しょうが|みょうが|もも|かも|はも|(?:やま|さと|さつま|じゃが|なが)い?も|やまのいも/g;
/** 文の言葉。«ちょっと待ってください» を品名として控えない */
const NOT_A_FOOD =
	/ます|ません|ました|ください|下さい|です|でした|思い|思う|確認|待って|お待ち|電話|聞い|聞き|大丈夫|平気|分か|わか|ちょっと|少々|すみません|お願い|予約|変更|やっぱ|やめ|たい$|して|した|する|けど|から$|ので|ない|なし|いい$|結構|何|なに|どう|そう|もう|まだ|もしもし/;

/** «息子が»«私は»。人の言葉があるときだけ助詞も取る（«にんにく»«はちみつ» の頭を取らない） */
const EATER =
	/^(?:(?:はい|ええ|うん|あの|実は|じつは|やっぱり|やはり|それと|あと|私|わたし|僕|自分|(?:もう)?(?:\d人|[一二]人|ひとり|ふたり)|1名|妻|夫|主人|家内|子ども|子供|こども|息子|娘|母|父|友人|友達|連れ|相手|彼女|彼|そのうち|うち)(?:の)?(?:が|は|に|も)?、?)+/;
/** «えびを食べると、じんましんが» */
const WHEN_EATEN = /^(.+?)(?:を|が)?(?:食べ|飲)(?:ると|むと|たら|んだら)/;

function splitItems(phrase: string): string[] {
	const kept: string[] = [];
	return phrase
		.replace(EATER, "")
		.replace(UNSPLITTABLE, (name) => `\ue000${kept.push(name) - 1}\ue001`)
		.split(/(?:、|・|と|や|及び|および|それから)+/)
		.map((item) =>
			item
				.replace(/^(?:あと|それと)|(?:です|とか|など|なども|が|は|も|の|を)+$/g, "")
				.replace(/\ue000(\d+)\ue001/g, (_, index: string) => kept[Number(index)])
				.trim(),
		)
		.filter(
			(item) =>
				item.length <= 20 &&
				/^[^\d]*[ぁ-んァ-ヶー一-龠a-zA-Z][^\d]*$/.test(item) &&
				!NOT_A_FOOD.test(item) &&
				!/^あ[るりっ]|^(?:はい|ええ|人|方|食べ物|もの|物|アレルギー|あれるぎー)$/.test(item),
		);
}

/** 1 つの文を、句ごとに分ける。«ないですけど、息子が» の前と後ろは別のことを言っている */
const clausesOf = (raw: string): string[] =>
	raw
		// «えびではなく、えびせんです» を、2 つの品名に切らない
		.replace(/(じゃなくて?|ではなくて?)、/g, "$1")
		// «ひとりがえびで、もうひとりがそばです»
		.replace(/で、(?=(?:もう|あと)?(?:ひとり|一人|1人|1名|片方))/g, "。")
		// «えびだけじゃなくて、かにも»。両方のこと
		.replace(/(?:以外|の他|のほか)にも|だけ(?:じゃ|で(?:は)?)なく(?:て)?/g, "と")
		.replace(/(けれども?|けど|ですが|ますが|ませんが|のですが|んですが|ので)(?!、)/g, "$1、")
		.split(/[。、!?]/)
		.filter((clause) => clause !== "");

/** «卵は火を通せば大丈夫»«少しなら食べられます»。品名だけに縮めると、店に伝わる中身が変わる */
const CONDITIONAL =
	/(?:ば|たら|程度|ぐらい|くらい)(?:は|、)?$|(?:少し|ちょっと|少量|加熱|火を通)[^、]*(?:ば|たら|なら)/;
/** «えびは大丈夫ですか»。聞いているだけで、食べられるとは言っていない */
const IS_ASKING = /^(?:です|でしょう|なん(?:です|でしょう)|そうです|ます|ですよね)?(?:か|\?|よね)/;

export type HearAllergiesOptions = {
	/** 聞いた直後。返事そのものを品名とみなす */
	isAsked?: boolean;
	/** もう控えた品名。これが出てくれば «アレルギー» と言わなくても、その話だと分かる */
	noted?: readonly string[];
	/** «確認中» のまま残っている。食べ物の名前が出てくれば、その答え */
	isOpen?: boolean;
};

export function hearAllergies(text: SpeechText, options: HearAllergiesOptions = {}): HeardAllergies | null {
	const { raw } = text;
	const { isAsked = false, noted = [], isOpen = false } = options;
	// «母が入院したので取り消したい» を、アレルギーの話にしない
	const isSevere = SURELY_SEVERE.test(raw) || (SEVERE.test(raw) && (isAsked || ALLERGY.test(raw)));
	const isTopic =
		isAsked || ALLERGY.test(raw) || noted.some((item) => raw.includes(item)) || (isOpen && FOOD.test(raw));
	const items: string[] = [];
	const cleared: string[] = [];
	let saysNone = false;
	let isUnsure = false;
	/** 並べただけの句（«えび、かに、»）。後ろの «がだめです» か、聞かれた答えとして品名になる */
	let listed: string[] = [];
	for (const clause of clausesOf(raw)) {
		if (HAS_NONE.test(clause) || (isAsked && SAYS_NONE.test(clause))) {
			saysNone = true;
			listed = [];
			continue;
		}
		const except =
			/^(.+?)(?:以外|の他|のほか|(?:が|を|さえ)?(?:入って(?:い)?な(?:ければ|かったら)|な(?:ければ|かったら)|抜いて))/.exec(
				clause,
			);
		if (except && CAN_EAT.test(clause) && (isTopic || FOOD.test(except[1]))) {
			// «えび以外は大丈夫です»«えびが入っていなければ大丈夫です»
			items.push(...splitItems(except[1]));
			continue;
		}
		const eaten = WHEN_EATEN.exec(clause);
		if (eaten && (isTopic || FOOD.test(eaten[1]))) {
			items.push(...splitItems(eaten[1]));
			continue;
		}
		const cannot = CANNOT_EAT.exec(clause);
		const can = CAN_EAT.exec(clause);
		if (cannot && !/^(?:じゃな|ではな|でな)/.test(clause.slice(cannot.index + cannot[0].length))) {
			const head = clause.slice(0, cannot.index);
			// «アレルギーは、えびです» は、品名が後ろに来る
			const tail = /(?:アレルギー|あれるぎー)(?:は|が|で)(.*)$/.exec(clause);
			const said = [...listed, ...splitItems(head.replace(/^.*(?:で|けど|が)(?=[^、]{1,20}(?:が|は)$)/, ""))];
			const isNamed = (item: string, i: number) => isAsked || FOOD.test(item) || (isTopic && i >= listed.length);
			const named = said.filter(isNamed);
			items.push(...(named.length === 0 && tail ? splitItems(tail[1]) : named));
			listed = [];
			continue;
		}
		if (can) {
			const head = clause.slice(0, can.index);
			const isAskingBack = IS_ASKING.test(clause.slice(can.index + can[0].length));
			if (
				!isAskingBack &&
				CONDITIONAL.test(clause.slice(0, can.index + can[0].search(/大丈夫|だいじょうぶ|平気|食べ|OK|ok|問題/)))
			) {
				const words = clause.replace(/(?:です)?(?:が|けど|ので|し|よ|ね)*$/, "");
				// «卵とえびなんですけど、少しなら大丈夫です» は、品名も条件も落とさない
				const named = listed.filter((item) => isAsked || FOOD.test(item));
				if (named.length > 0) items.push(...named.map((item) => cutText(`${item}（${words}）`, 40)));
				else if (isTopic || FOOD.test(head)) items.push(cutText(words, 40));
			} else if (!isAskingBack) cleared.push(...splitItems(head));
			listed = [];
			continue;
		}
		if (UNSURE.test(clause)) {
			isUnsure = isTopic || isUnsure;
			continue;
		}
		// «えびじゃなくてかにです»。打ち消したものは控えない
		const swapped = /^(.+?)(?:じゃなくて?|ではなくて?)(.+)$/.exec(clause);
		const rest = (swapped ? swapped[2] : clause).replace(
			/(?:になります|があります|あります|がある|なんですけど|なんですが|ですけど|ですが|(?:で|を)?お願いします|でした|です|だ)*$/,
			"",
		);
		if (swapped && isTopic) {
			cleared.push(...splitItems(swapped[1]));
			items.push(...splitItems(rest));
			continue;
		}
		if (isTopic && !NOT_A_FOOD.test(rest.replace(EATER, "")) && !SEVERE.test(rest)) listed.push(...splitItems(rest));
	}
	// 聞いていないときの並びは、食べ物だと分かるものだけ（«アレルギーがあって、9 日に» の «9 日に» を控えない）
	items.push(...listed.filter((item) => isAsked || FOOD.test(item)));
	const wanted = [...new Set(items)].filter((item) => !cleared.includes(item));
	const extra = cleared.length > 0 ? { cleared } : {};
	if (isSevere) return { items: wanted.length > 0 || !isAsked ? wanted : [raw], isSevere };
	if (wanted.length > 0) return { items: wanted, isSevere: false, ...extra };
	if (isUnsure) return { items: [], isSevere: false, isUnsure: true, ...extra };
	if (saysNone) return { items: [], isSevere: false };
	if (cleared.some((item) => noted.includes(item))) return { items: [], isSevere: false, ...extra };
	// «卵は大丈夫です» だけでは、ほかに無いとは言っていない。«今回の人は大丈夫です» は «無い»
	return isAsked && cleared.length > 0 && !cleared.some((item) => FOOD.test(item))
		? { items: [], isSevere: false }
		: null;
}

/** 約束できない希望。言われた句をそのまま控える */
const WISH =
	/誕生日|記念日|結婚|お祝い|おいわい|還暦|けーき|ぷれーと|花束|さぷらいず|窓|まどぎわ|静か|しずか|奥の|入口|入り口|日当たり|ろうそく|べびーかー|車椅子|車いす|くるまいす|べびーちぇあ|子ども(?:用|椅子|いす)|禁煙|喫煙|段差|近い席|広い席|並び(?:の席|で)|隣同士|景色|夜景|接待|顔合わせ|結納|法事/;

export function hearWish(text: SpeechText): string | null {
	const wished = text.raw
		.split(/[、。]/)
		.map((piece) => {
			const at = toHiragana(piece).search(WISH);
			if (at < 0) return "";
			// 日付や人数と続けて言われたときは、希望の部分だけにする
			return /[0-9一二三四五六七八九十]/.test(piece.slice(0, at)) ? piece.slice(at) : piece;
		})
		.filter((piece) => piece !== "")
		.join("、")
		.replace(/^(?:あと|それと|それから|はい|できれば)/, "");
	return wished === "" ? null : cutText(wished, 100);
}
