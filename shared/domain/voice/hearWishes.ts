/**
 * #2194 席・コース・アレルギー・要望を聞き取る。
 *
 * 【設計】
 * - 席とコースは **店が登録したものの中からだけ** 選ぶ。無いもの（«窓側»）は要望として控え、約束しない。
 * - アレルギーは言われたままを控える。直したり、まとめたり、対応できるかを判断したりしない。
 *   命にかかわる話が出たら、AI で受け切らずに人へ回す。
 */
import type { Heard } from "./hearDate";
import { foldName, toHiragana, type Span, type SpeechText } from "./text";
import type { VoiceCourse, VoiceSeatType } from "./types";

type Named = { id: string; name: string; aliases: readonly string[] };
type Found = Span & { id: string; isRefused: boolean };

const REFUSED = /^(?:席)?(?:は|が)?(?:以外|じゃな|ではな|でな|嫌|いや|だめ|駄目|無理|避け|さけ)/;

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
		const pattern = new RegExp([...name].map((c) => `${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}ー?`).join(""), "g");
		for (const m of rest.matchAll(pattern)) {
			const start = m.index!;
			const end = start + m[0].length;
			found.push({ id, start, end, isRefused: REFUSED.test(plain.slice(end)) });
			rest = rest.slice(0, start) + "\u0000".repeat(end - start) + rest.slice(end);
		}
	}
	return found.sort((a, b) => a.start - b.start);
}

export const ANY = "any";

const NO_PREFERENCE =
	/どこでも|何でも|なんでも|どれでも|どちらでも|こだわり(?:は)?な|特に(?:は)?(?:ない|な[いし]|あり?ません)|お?任せ|おまかせ|希望はな/;
const PLAIN_NO = /^(?:いいえ|いえ|いや|ない|なし|ありません|大丈夫|特に|とくに)/;

/** 席の種類の ID。«どこでも» は ANY */
export function hearSeat(
	text: SpeechText,
	seatTypes: readonly VoiceSeatType[],
	options: { isAsked?: boolean } = {},
): Heard<string, "several"> {
	const found = findNamed(text.plain, seatTypes);
	const wanted = found.filter((f) => !f.isRefused);
	const spans = found.map(({ start, end }) => ({ start, end }));
	const ids = [...new Set(wanted.map((f) => f.id))];
	if (ids.length === 1)
		return { kind: "value", value: ids[0], isInferred: false, wasCorrected: found.length > 1, spans };
	if (ids.length > 1) return { kind: "ambiguous", options: ids, why: "several", spans };
	if (found.length === 0 && options.isAsked && (NO_PREFERENCE.test(text.plain) || PLAIN_NO.test(text.plain))) {
		return { kind: "value", value: ANY, isInferred: false, wasCorrected: false, spans };
	}
	return { kind: "none" };
}

/** 席だけの予約 */
export const NO_COURSE = "none";

/** コースの ID。«席だけ» は NO_COURSE。«一番高いの» は 1 つに決まっても必ず確かめる */
export function hearCourse(
	text: SpeechText,
	courses: readonly VoiceCourse[],
	options: { isAsked?: boolean } = {},
): Heard<string, "several" | "check"> {
	const { plain } = text;
	const result = (
		ids: readonly string[],
		spans: readonly Span[],
		needsCheck: boolean,
	): Heard<string, "several" | "check"> => {
		if (ids.length === 0) return { kind: "none" };
		if (ids.length > 1) return { kind: "ambiguous", options: ids, why: "several", spans };
		return needsCheck
			? { kind: "ambiguous", options: ids, why: "check", spans }
			: { kind: "value", value: ids[0], isInferred: false, wasCorrected: false, spans };
	};
	const without =
		/席だけ|席のみ|お席だけ|こーす(?:は|が)?(?:なし|無し|いらない|いりません|要りません|不要)|あらかると|単品/.exec(
			plain,
		);
	if (without) return result([NO_COURSE], [{ start: without.index, end: without.index + without[0].length }], false);

	const items = /(\d{1,2})品/.exec(plain);
	const byItems = items ? courses.filter((course) => course.itemCount === Number(items[1])) : [];
	const named = findNamed(plain, courses).filter((f) => !f.isRefused);
	let ids = [...new Set(named.map((f) => f.id))];
	const spans = named.map(({ start, end }) => ({ start, end }));
	if (items) spans.push({ start: items.index, end: items.index + items[0].length });
	// «おまかせします» は席や時間を任せる意味でも使う。コースの話だと分かるときだけコースにする
	const isAboutCourse = options.isAsked || items !== null || /こーす/.test(plain);
	if (ids.length > 0 && !isAboutCourse && /(?:お?任せ|おまかせ)(?:します|する|で(?:お願い|いい)|$)/.test(plain))
		ids = [];
	if (byItems.length > 0) {
		const both = ids.filter((id) => byItems.some((course) => course.id === id));
		ids =
			ids.length === 0 || both.length > 0
				? both.length > 0
					? both
					: byItems.map((c) => c.id)
				: [...ids, ...byItems.map((c) => c.id)];
	}
	if (ids.length > 0) return result([...new Set(ids)], spans, false);

	const extreme = /(?:1番|いちばん|もっとも)(高|たか|良|いい|よい|安|やす)/.exec(plain);
	const priced = courses.filter((course) => course.priceAmount !== null);
	if (extreme && priced.length > 0) {
		const isCheap = /安|やす/.test(extreme[1]);
		const [best] = [...priced].sort((a, b) => (isCheap ? 1 : -1) * (a.priceAmount! - b.priceAmount!));
		return result([best.id], [{ start: extreme.index, end: extreme.index + extreme[0].length }], true);
	}
	if (options.isAsked && PLAIN_NO.test(plain)) return result([NO_COURSE], [], false);
	return { kind: "none" };
}

export type HeardAllergies = {
	/** 言われたままの品名。空は «無い» */
	items: readonly string[];
	/** 命にかかわる話が出た。店の人へ回す */
	isSevere: boolean;
};

const SEVERE = /救急|搬送|入院|呼吸|息が(?:できな|止ま|苦し)|意識(?:が|を)|命に|死にかけ|重度|重い|ショック/;
/** アレルギーの話だと、これだけで分かるもの */
const SURELY_SEVERE = /アナフィラキシー|あなふぃらきしー|エピペン|えぴぺん/;
const ALLERGY = /アレルギー|あれるぎー|食べられな|食べれな|食べることができ/;
const CANNOT_EAT =
	/(?:が|は|も|の)?、?(?:全部|全く|まったく)?(?:だめ|ダメ|駄目|食べられな|食べれな|食べることができ|アレルギー|あれるぎー|苦手|NG|ng|抜き)/;
/** アレルギーの言葉が無いときは、食べ物だと分かるものだけを拾う（«7 時はだめ» を控えない） */
const FOOD =
	/えび|エビ|海老|かに|カニ|蟹|甲殻|そば|ソバ|蕎麦|卵|玉子|たまご|タマゴ|乳|牛乳|チーズ|小麦|グルテン|ピーナ|落花生|ナッツ|くるみ|クルミ|カシュー|アーモンド|いくら|イクラ|いか|イカ|たこ|タコ|貝|牡蠣|かき|カキ|鮭|さば|サバ|鯖|青魚|魚|生もの|なまもの|刺身|牛肉|豚肉|鶏肉|肉|大豆|ごま|ゴマ|もも|桃|キウイ|バナナ|りんご|オレンジ|マンゴー|山芋|やまいも|まつたけ|松茸|ゼラチン|パクチー|にんにく|ねぎ|アルコール/;
/** «と»«や» で切ると壊れる品名 */
const UNSPLITTABLE = /とまと|とうもろこし|とうふ|とろろ|さといも|もやし|やまいも|やまのいも/g;

function splitItems(phrase: string): string[] {
	const kept: string[] = [];
	return phrase
		.replace(
			/^(?:はい|ええ|うん|あの|実は|じつは|私|わたし|1人|一人|妻|夫|子ども|子供|息子|娘|連れ|、)*(?:が|は|に)?、?/,
			"",
		)
		.replace(UNSPLITTABLE, (name) => `\ue000${kept.push(name) - 1}\ue001`)
		.split(/(?:、|・|と|や|及び|および|それから)+/)
		.map((item) =>
			item
				.replace(/^(?:あと|それと)|(?:です|とか|など|なども|が|は|も|の)+$/g, "")
				.replace(/\ue000(\d+)\ue001/g, (_, index: string) => kept[Number(index)])
				.trim(),
		)
		.filter(
			(item) =>
				item.length <= 20 &&
				/[ぁ-んァ-ヶー一-龠a-zA-Z]/.test(item) &&
				!/^(?:あります|ある|はい|人|食べ物|もの|物)$/.test(item),
		);
}

/** 聞いた直後（isAsked）は、返事そのものを品名とみなす */
export function hearAllergies(text: SpeechText, options: { isAsked?: boolean } = {}): HeardAllergies | null {
	const { plain, raw } = text;
	const isAsked = options.isAsked ?? false;
	// «母が入院したので取り消したい» を、アレルギーの話にしない
	const isSevere = SURELY_SEVERE.test(raw) || (SEVERE.test(raw) && (isAsked || ALLERGY.test(raw)));
	const isNone =
		/(?:アレルギー|あれるぎー|食べられない(?:物|もの)|苦手な(?:物|もの))(?:は|も)?、?(?:特に)?(?:無|な[いし]|あり?ません|ござい)/.test(
			raw,
		);
	if (isNone && !isSevere) return { items: [], isSevere: false };
	const m = CANNOT_EAT.exec(raw);
	if (m && (isAsked || ALLERGY.test(raw) || FOOD.test(raw))) {
		const tail = /(?:アレルギー|あれるぎー)(?:は|が)、?(.+)$/.exec(raw);
		const head = raw.slice(0, m.index);
		// 日付や人数を先に言っていることもあるので、直前の句だけを見る
		const phrase = /[^。]*$/.exec(head)![0].replace(/^.*(?:で|けど|が)、/, "");
		const items = splitItems(phrase).filter((item) => isAsked || ALLERGY.test(raw) || FOOD.test(item));
		if (items.length > 0) return { items, isSevere };
		if (tail && !/^あり/.test(tail[1])) return { items: splitItems(tail[1]), isSevere };
	}
	if (isSevere) return { items: isAsked && !m ? [raw] : [], isSevere };
	if (!isAsked) return null;
	if (PLAIN_NO.test(plain) || /ないです|ありません|ございません|大丈夫/.test(plain))
		return { items: [], isSevere: false };
	if (/^(?:はい|ええ|うん|あります|います|、|。|です|\s)*$/.test(plain)) return null;
	const items = splitItems(raw.replace(/(?:になります|があります|あります|です)?[。、]*$/, ""));
	return items.length > 0 ? { items, isSevere } : null;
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
	return wished === "" ? null : wished.slice(0, 100);
}
