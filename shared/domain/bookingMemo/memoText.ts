/**
 * #2282 メモの書き方を、電話の聞き取り（shared/domain/voice）が読める形にそろえる。
 *
 * 【設計】日付・時刻・人数の読み方は電話の聞き取りと同じ規則を使い、ここでは «メモにしか出ない書き方»
 * （見出し・箇条書き・«4P»«大4小1»«19-21時»）だけを直す。読み方の規則を 2 か所に持たない。
 * 後読みの正規表現（`(?<=`）は使わない（古い Safari で画面が開かなくなる）。
 */
import { isKnownKanaSurname, readingsOf } from "../voice/surnames";
import { isAboutFood } from "./memoFood";

const LABELS = {
	name: "ご?予約者名?|ご?予約名|代表者名?|お客様名|お?名前|ご?氏名|名義",
	phone: "お?電話番号|携帯番号|連絡先|お?電話|携帯|tel|phone|℡|☎",
	date: "ご?来店日|ご?予約日|日にち|日付|日時",
	time: "ご?来店時[間刻]|時間|時刻",
	party: "ご?来店人数|ご?人数",
	course: "ご?予?約?コース",
	seat: "お?席(?:の?種[類別])?",
	allergy: "アレルギー",
	request: "ご?要望|ご?希望|リクエスト",
	note: "備考|メモ|申し送り|その他",
} as const;
export type MemoLabel = keyof typeof LABELS;
/** 空白だけでは見出しとみなさない（«席 窓側»«アレルギー なし» は、そのまま読めば分かる） */
const NEEDS_COLON: ReadonlySet<string> = new Set<MemoLabel>(["seat", "allergy", "course"]);

const SPACE_LABEL = new RegExp(
	`(^| )(${Object.entries(LABELS)
		.filter(([key]) => !NEEDS_COLON.has(key))
		.map(([, words]) => words)
		.join("|")}) +(?=\\S)`,
	"gi",
);
const LABEL = new RegExp(
	`^(?:${Object.entries(LABELS)
		.map(([, words]) => `(${words})`)
		.join("|")})(?:[:=]|は(?!な)|(?=\\d))`,
	"i",
);
const BEFORE_LABEL = new RegExp(`[ 、,/]+(?=(?:${Object.values(LABELS).join("|")})[:=])`, "i");
/** 中身に区切りが入っていても、1 つの文として扱う見出し */
const IS_WHOLE: ReadonlySet<MemoPiece["label"]> = new Set(["note", "request"] as const);
const LABEL_KEYS = Object.keys(LABELS) as MemoLabel[];
/** 中身を別に読み終えた見出し。«アレルギー» は続きの品名の手がかりになるので残す */
const LABEL_ONLY = new RegExp(
	`^(?:${Object.entries(LABELS)
		.filter(([key]) => !NEEDS_COLON.has(key))
		.map(([, words]) => words)
		.join("|")})[:=は]?$`,
	"i",
);

/**
 * 見出しと、その中身。見出しの無い文は label が null。raw は見出しを含む書かれたままの文で、
 * 読み取れなかった内容として担当者へ示すときに使う。
 * staff は受け付けた担当者の記載（«受付:山本»）、aside は括弧の中。どちらも予約の内容として読まない
 */
export type MemoPiece = { label: MemoLabel | "staff" | "aside" | null; text: string; raw: string };
/** phones は、数字の並びのまま（«090-0000-1234» → «09000001234»）。海外の番号は + から始まる */
export type MemoLine = { text: string; pieces: readonly MemoPiece[]; phones: readonly string[] };

export const NAME_CHAR = "一-龥々﨑髙ぁ-んァ-ヶーa-zA-Z";
export const HONORIFIC = "(?:様|さま|さん)";
/** «鈴木 太郎 様» の空白は、氏名の中の空白。区切りとして扱わない */
const SPACED_NAME = new RegExp(`(^|[^${NAME_CHAR}])([${NAME_CHAR}]{1,16}) ([${NAME_CHAR}]{1,16})(?=${HONORIFIC})`, "g");
const NAME_GAP = "\u0001";
/** 敬称の前に空白を挟んで来ることの多い、氏名ではない言葉（«個室希望 高橋様»«4名 佐藤様»） */
export const NOT_A_SURNAME =
	/様|さま|さん|席|室|希望|要望|[名人時日月曜分半円品歳]$|今日|本日|明日|今週|来週|[夜昼朝晩]|大人|子|誕生|記念|接待|宴|会|予約|電話|新規|常連|来店|確定|変更|至急|コース|カウンター|テーブル|ランチ|ディナー|テラス|ソファ|アレルギー|ケーキ|プラン|メニュー|キャンセル/;
export const COMPANY = /会社|商事|商店|工業|銀行|病院|事務所|製作所|\([株有]\)/;
/** 登録の無い名字は、名字だと言い切れない。氏名の前にある別の言葉かもしれない */
export const isKnownSurname = (word: string) => readingsOf(word).length > 0 || isKnownKanaSurname(word);
const isSurnameLike = (word: string) =>
	isKnownSurname(word) ||
	(/^(?:[一-龥々﨑髙]{1,4}|[ァ-ヶー]{2,8}|[a-zA-Z]{2,16})$/.test(word) &&
		!NOT_A_SURNAME.test(word) &&
		!COMPANY.test(word) &&
		!/^[pP]$/.test(word));
/** «禁煙 鈴木様» の «禁煙» は氏名ではない。後ろが名字なら、前も名字のときだけ 1 つの氏名とみなして確認を求める */
const isFullName = (first: string, second: string) =>
	isKnownSurname(first) || (isSurnameLike(first) && !isKnownSurname(second));

/** «受付:山本»«12/25受 山本»«担当佐藤»。敬称が «様» の人は、担当者ではなくお客様 */
const STAFF =
	/(^|[ 、。/(])((?:\d{1,2}\/\d{1,2} ?)?(?:受付|受|担当|対応|応対|記入|入力)者?([:= ]?)([一-龥々﨑髙]{1,4}|[ァ-ヶー]{2,8}|[ぁ-んー]{2,6}?)(?:さん)?)(?=$|[ 、。/)])/g;

/** 区切りのある番号・続けて書いた番号・国番号の付いた番号 */
const PHONE =
	/(^|[^\d:+-]|[^\d]:)(\+\d{1,3}[- ]?\(?\d{1,4}\)?(?:[- ]?\d{2,4}){1,3}|\(0[1-9]\d{0,3}\) ?\d{1,4}[- ]\d{3,4}|0[1-9]\d{0,3}[- (]\d{1,4}[- )]\d{3,5}|0[1-9]\d{7,10})(?![\d:/])/g;

/** 括弧の中の人数の内訳。«うち子1»«大人3 子1»«乳児1名含む» */
const BREAKDOWN = /^(?:うち|内)?(?:大人?|お?子|小|こども|小学生|未就学|幼児|乳児|乳幼児|園児|赤ちゃん)\D{0,4}\d.*$/;

/** 抜き出した番号の場所。前の見出し（«携帯 090-…»）は、番号と一緒に読み終えている */
const PHONE_HERE = "\u0004";
const PHONE_AT = new RegExp(`(?:(?:${LABELS.phone})[:= は]*)?${PHONE_HERE}`, "gi");

/** «1/74名»«1/719時»。月日に続けて書いた数を、日として成り立つ位置で分ける。1 通りに決まらなければ分けない */
function splitDigits(all: string, month: string, digits: string, unit: string): string {
	// «2/3名» は、2〜3 名
	if (digits.length === 1) return /[名人]/.test(unit) ? `${month}~${digits}${unit}` : all;
	const ways = [1, 2]
		.map((length) => [digits.slice(0, length), digits.slice(length)] as const)
		.filter(([day, count]) => {
			const isDay = Number(day) >= 1 && Number(day) <= 31 && !/^0./.test(count);
			return isDay && Number(count) >= 1 && (/[名人]/.test(unit) || Number(count) <= 30);
		});
	return ways.length === 1 ? `${month}/${ways[0].join(" ")}${unit}` : all;
}

function normalize(input: string): string {
	return (
		input
			.normalize("NFKC")
			.replace(/\r\n?/g, "\n")
			.replace(/[\u200b-\u200d\ufeff]/g, "")
			.replace(/[〜～]/g, "~")
			.replace(/[‐‑–—−]/g, "-")
			.replace(/[ \t\u3000]+/g, " ")
			.replace(/(\d),(\d{3})(?!\d)/g, "$1$2")
			// «19 時 30 分»«鈴木 様»«名前 : 鈴木»
			.replace(/(\d) (?=[時日月人名分品年週円半](?![間数付時]))/g, "$1")
			.replace(/(\d)(?:めい|にん)/g, "$1名")
			.replace(
				/(\d)じ(?=はん|$|[^ぁ-んー])(はん)?/g,
				(_, digit: string, half?: string) => `${digit}時${half ? "半" : ""}`,
			)
			.replace(/(\d{1,2})\/(\d{1,4})(名|人|時|:\d{2})/g, splitDigits)
			// «4名→5名» は、書き直した後の値。読み方は toSpoken が決め、書かれた文はそのまま残す
			.replace(/ ?(?:→|⇒|->|=>) ?/g, "→")
			// 名字と名前の «・» 以外は区切り
			.replace(/([^ァ-ヶー])・|・(?=[^ァ-ヶー])/g, "$1 ")
			.replace(/時 (?=\d{1,2}分|半)/g, "時")
			.replace(/(\d(?:名|人)様?) (?=\()/g, "$1")
			.replace(new RegExp(` (?=${HONORIFIC})`, "g"), "")
			.replace(/ ?([:=]) ?/g, "$1")
	);
}

/** 1 行ずつ、項目の区切りで分ける。番号は先に抜き出し、ほかの数字と混ざらないようにする */
export function splitMemo(input: string): MemoLine[] {
	return normalize(input)
		.split("\n")
		.map((line) => line.replace(/^ *(?:[-*・●○■□◆◇▪※>]|\d{1,2}[.)](?!\d)) */, "").trim())
		.filter((line) => line !== "")
		.map((line) => {
			const phones: string[] = [];
			const text = line.replace(PHONE, (_, before: string, phone: string) => {
				const digits = phone.replace(/[^\d+]/g, "");
				// «090-…→080-…» は、後ろが新しい番号
				if (before === "→") phones.unshift(digits);
				else phones.push(digits);
				return `${before === "→" ? "" : before}${PHONE_HERE}`;
			});
			const asides: MemoPiece[] = [];
			const setAside = (label: "staff" | "aside", raw: string) => {
				if (raw.trim() !== "") asides.push({ label, text: raw.trim(), raw: raw.trim() });
			};
			const joined = text
				.replace(PHONE_AT, " ")
				.replace(STAFF, (all, before: string, words: string, gap: string, name: string) => {
					if (/[様さ]$/.test(name) || !(isKnownSurname(name) || (gap === ":" && isSurnameLike(name)))) return all;
					setAside("staff", words);
					return `${before} `;
				})
				// «(男性)»«(5歳、3歳)» は別の項目。曜日・人数の内訳・アレルギーの品名は、前の言葉と合わせて読む
				.replace(/\(([^()]*)\)/g, (all, inner: string, at: number, whole: string) => {
					if (/^(?:[日月火水木金土]|\d+|株|有)$/.test(inner)) return all;
					if (BREAKDOWN.test(inner) && /\d(?:名|人)様? ?$/.test(whole.slice(0, at)))
						return all.replace(/[ 、,]+/g, "と");
					if (isAboutFood(inner) || /アレルギー(?:有り?|あり)?[:=]?$/i.test(whole.slice(0, at))) return ` ${inner} `;
					setAside(/^.{1,8}受$/.test(inner) ? "staff" : "aside", inner);
					// «小林(コバヤシ)様»
					return new RegExp(`^${HONORIFIC}`).test(whole.slice(at + all.length)) ? "" : " ";
				})
				.replace(SPACE_LABEL, "$1$2:")
				.replace(SPACED_NAME, (all, before: string, first: string, second: string) =>
					isFullName(first, second) ? `${before}${first}${NAME_GAP}${second}` : all,
				)
				.trim();
			const pieces = joined.split(BEFORE_LABEL).flatMap((section) => {
				const whole = labelOf(section);
				// «備考: 窓側、そばアレルギー» は、次の見出しまで備考
				if (whole.label !== null && IS_WHOLE.has(whole.label)) return [whole];
				return (
					section
						// 日付（«1/9»）以外の斜線は区切り
						.replace(/(\d)\/(?=\d)/g, "$1\u0002")
						// «アレルギー: えび、かに» は、空白までを 1 つの文とする
						.replace(/アレルギー[:=][^ ]+/g, (words) => words.replace(/[、,]/g, "\u0003"))
						.split(/[。;|/、, ]+/)
						.map((piece) =>
							labelOf(
								piece
									.replace(/\u0002/g, "/")
									.replace(/\u0003/g, "、")
									.trim(),
							),
						)
				);
			});
			return {
				text: text.split(PHONE_HERE).join(" ").trim(),
				phones,
				pieces: [...pieces, ...asides]
					.map(({ label, text, raw }) => ({
						label,
						text: text.split(NAME_GAP).join(" "),
						raw: raw.split(NAME_GAP).join(" "),
					}))
					.filter((piece) => piece.text !== "" && !LABEL_ONLY.test(piece.text)),
			};
		});
}

function labelOf(text: string): MemoPiece {
	const found = LABEL.exec(text);
	const label = found ? LABEL_KEYS[found.slice(1).findIndex((words) => words !== undefined)] : null;
	if (!found || !label) return { label: null, text, raw: text };
	if (NEEDS_COLON.has(label) && !/[:=]$/.test(found[0])) return { label: null, text, raw: text };
	const inner = text.slice(found[0].length).trim();
	// «電話は明日の午前中に»«電話:折り返し不要» は、電話番号ではない
	if (label === "phone" && !/\d{3}|ゼロ|ぜろ|まる|零|〇/.test(inner)) return { label: null, text, raw: text };
	return { label, text: inner, raw: text };
}

const CLOCK = "\\d{1,2}(?::\\d{2}|時(?:半|\\d{1,2}分?)?)";
/** «19:00-21:00»«19時から21時»«19-21時»。終わりの時刻は、席の滞在時間の話 */
const TIME_RANGE = new RegExp(`(${CLOCK}|\\d{1,2}(?=(?:[-~]|から)\\d{1,2}時))(?:[-~]|から)(${CLOCK})(?:まで)?`, "g");
const hourOf = (clock: string) => Number(/^\d+/.exec(clock)![0]);

const CHILD =
	"(?:お子(?:様|さま|さん|ちゃん)?|子(?:供|ども)?|こども|小学生|小人|小|未就学児?|幼児|乳幼児|乳児|園児|赤ちゃん|キッズ|ベビー)";
const PEOPLE = "(?:人|名)?様?";
const BOTH = new RegExp(`大(?:人)?:?(\\d{1,2})${PEOPLE}[・+と&]?(?:${CHILD}):?(\\d{1,2})${PEOPLE}`, "g");
/** «4名(乳児1名含む)»«4名(大人3名と子供1名)» */
const INCLUDED = new RegExp(
	`(\\d{1,3})(?:人|名)様?\\((?:うち|内)?(?:大(?:人)?:?(\\d{1,2})${PEOPLE}[・+と&]?)?${CHILD}:?(\\d{1,2})${PEOPLE}(?:を?含む|込み?)?\\)`,
	"g",
);

/** «車椅子1名»«ベビーカー1台»。来店の人数ではない数 */
const COUNT_OF_SOMEONE =
	/((?:車椅子|車いす|ベビーカー|ベビーチェア|(?:お子様|子ども|子供|キッズ)(?:椅子|いす|チェア)|アレルギー|妊婦)(?:の?(?:方|人))?(?:が|は)?)\d{1,2}(?:名|人|台|脚|つ)様?/g;
/** «個室不可»«えび✕»«電話禁止»。聞き取りの規則が打ち消しと読める言葉にそろえる */
const REFUSED = /(?:は|が|も|を)?(?:不可|厳禁|禁止|NG|[✕✖×❌])(?=$|[^一-龥ァ-ヶー\d])/gi;

/** 項目 1 つ分の文を、話し言葉の規則が読める書き方にする */
export function toSpoken({ label, text }: Pick<MemoPiece, "label" | "text">): { text: string; hasTimeRange: boolean } {
	let hasTimeRange = false;
	let spoken = text
		.replace(COUNT_OF_SOMEONE, "$1")
		.replace(/→/g, "じゃなくて")
		.replace(REFUSED, "NG")
		// «19時30»
		.replace(/(\d時)([0-5]\d)$/, "$1$2分")
		// «1830»
		.replace(/^([01]\d|2[0-7])([0-5][05])$/, "$1:$2")
		.replace(/(\d{1,3})(?:pax|p)(?![a-z])/gi, "$1人")
		.replace(BOTH, "大人$1人と子ども$2人")
		.replace(INCLUDED, (_, all: string, adults: string | undefined, children: string) =>
			adults === undefined || Number(adults) + Number(children) === Number(all)
				? `${all}人、うち子ども${children}人`
				: `${all}人、大人${adults}人と子ども${children}人`,
		)
		.replace(/(\d(?:人|名)様?(?:を|も)?)含む/g, "$1含めて")
		.replace(/(\d{1,2}(?::\d{2})?)(am|pm)(?![a-z])/gi, (_, clock: string, half: string) => {
			return `${half.toLowerCase() === "pm" ? "午後" : "午前"}${clock.includes(":") ? clock : `${clock}時`}`;
		})
		.replace(TIME_RANGE, (all, from: string, to: string) => {
			// «7 時から 8 時の間» は、来店の時刻がまだ決まっていない
			if (hourOf(to) - hourOf(from) === 1 && !all.includes(":")) return `${hourOf(from)}、${to}`;
			hasTimeRange = true;
			return /[時:]/.test(from) ? from : `${from}時`;
		});
	if (label === "party") spoken = spoken.replace(/^(\d{1,3})$/, "$1人");
	if (label === "time") spoken = spoken.replace(/^(\d{1,2})$/, "$1時").replace(/^([012]?\d)([0-5]\d)$/, "$1:$2");
	if (label === "date") spoken = spoken.replace(/^(\d{1,2})$/, "$1日");
	return { text: spoken, hasTimeRange };
}
