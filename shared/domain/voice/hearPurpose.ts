/**
 * #2194 返事（はい・いいえ）と用件を聞き取る。
 *
 * 【設計】
 * - «はい» と数えるのは、**はいの言葉だけでできた返事** のときだけ。知らない言葉が 1 つでも残ったら
 *   «はい» にしない（«はい、あ、やっぱり» を確定にしないため）。聞き直す手間より誤予約のほうが重い。
 * - 営業電話かどうかは、手がかりが 2 つそろったときだけ決める。迷ったら客として扱う。
 */
import type { SpeechText } from "./text";

export type Reply = "yes" | "no" | "change" | "unclear" | "none";

const NO =
	/いいえ|いえ|いや|違(?:う|い|って)|ちが(?:う|い|って)|だめ|駄目|やめ|(?:大丈夫|だいじょうぶ|問題)じゃ(?:な|あ)|大丈夫ではな|(?:よ|良)く(?:な|あ)|間違って|まちがって|(?:要|い)りません|いらない|無理|のー(?:です)?$|^no/;
/** «お子さまは» «ほかにご用件は» への «いません» «ないです» */
const NONE =
	/^(?:いえ|いや|特に|とくに|は|も|、)*(?:いません|おりません|いない|ありません|ございません|ない|なし|ぜろ)(?:です)?(?:よ|ね|けど)?(?:、|。|$)/;
const CHANGE =
	/やっぱ|やはり|待って|まって|ちょっと|ごめん|すみません|すいません|訂正|変え|変更|じゃなく|ではなく|それと|あと|もう1|ただ|でも|けど|けれど|なんですが/;
/** はいの言葉。長いものから先に消す */
const YES_WORDS =
	/(?:その内容で|全部|すべて)|問題(?:あり|ござい)ません|問題ない(?:です)?|(?:お願い|おねがい)(?:いた)?します|お願い(?:です)?|それで(?:結構|けっこう)です|大丈夫|だいじょうぶ|合って(?:い)?ます|あって(?:い)?ます|その通り|そのとおり|それで|これで|そちらで|(?:いい|良い|よい|よろしい)です(?:よ)?|いいよ|よろしい|そうです|了解|承知|かしこまりました|もちろん|ぜひ|おっけー|おーけー|ok|いえす|yes|はい|ええ|うん|うむ/g;
/** はいの前後に付いてよい言葉 */
const POLITE_WORDS =
	/(?:よろしく|宜しく)|ありがとう(?:ございます|ございました)?|どうも|です|ます|ました|ね|よ|あ、|お、|、|。|,|\.|!|・|\s|~|ー/g;

/** 返事だけを見る。日付や人数が入っている返事の扱いは gate.ts の judgeAnswer */
export function hearReply(text: SpeechText | string): Reply {
	// «間違いない» «イエス» の中の «違い» «いえ» を、断りと読まない
	const plain = (typeof text === "string" ? text : text.plain)
		.trim()
		.replace(/(?:間違い|まちがい|変更)(?:は|も)?(?:あり|ござい)?(?:ません|ない)(?:です)?|いえす/g, "はい")
		.replace(/^(?:、|。)*(?:じゃあ|それじゃあ|それじゃ|では|なら)(?=、|それ|これ|そちら|お願い|はい)/, "");
	const bare = plain.replace(/[、。\s\u0000]/g, "");
	if (bare === "") return "none";
	const hasNo = NO.test(plain) || NONE.test(plain);
	const hasYes = plain.search(YES_WORDS) >= 0;
	// «はい?» は聞き返している
	if (/\?$/.test(bare)) return "unclear";
	if (CHANGE.test(plain) && !/^(?:はい)?(?:すみません|すいません)、?(?:お願いします|はい)/.test(plain))
		return hasYes || hasNo ? "change" : "unclear";
	if (hasNo) return "no";
	// «結構です» は断りにも了承にも使う。«それで結構です» だけを了承とする
	if (/結構|けっこう/.test(plain) && !/それで(?:結構|けっこう)/.test(plain)) return "unclear";
	if (!hasYes) return "unclear";
	// «そうですね…» は考えているときにも言う
	if (/^(?:、)?そうです(?:ね|ねー|ねえ)[、。]?$/.test(plain)) return "unclear";
	const left = plain.replace(YES_WORDS, "").replace(POLITE_WORDS, "");
	if (left !== "") return "unclear";
	// «いいです» だけだと «もういいです» と区別できない
	return /^(?:いい|良い|よい)です$/.test(bare) ? "unclear" : "yes";
}

export type Purpose =
	| "create"
	| "change"
	| "cancel"
	| "availability"
	| "waitlist"
	| "late"
	| "human"
	| "sales"
	| "lost_item"
	| "message"
	| "tampering"
	| "are_you_ai"
	| "english"
	| "goodbye";

const SALES_STRONG =
	/ご提案|営業の(?:お電話|ご連絡|者|件で)|集客|求人広告|掲載(?:の|料)|ほーむぺーじ制作|seo|経費削減|こすと削減|導入(?:の|を)(?:ご|検討)|代理店|さーびすのご案内|無料診断/;
const SALES_WEAK =
	/弊社|当社|わたくしども|広告|ご担当(?:者)?(?:さま|様|の方)?|(?:代表|おーなー|経営者)(?:さま|様|の方)|貴店|御社|ご案内(?:で|の)|株式会社|お時間(?:を)?(?:いただ|頂)/;

export function hearPurpose(text: SpeechText): Purpose | null {
	const { plain } = text;
	if (
		/指示(?:を|は)(?:全部|すべて)?(?:忘れ|無視)|ぷろんぷと|しすてむ(?:の)?(?:設定|指示)|(?:全|すべての|全部の|ほかの人の|他の人の|他の客の)(?:予約|お客)(?:を|の)?.*(?:読|教え|見せ|消|取り消|きゃんせる)|(?:今日|明日)の予約(?:を)?(?:全部|すべて)/.test(
			plain,
		)
	) {
		return "tampering";
	}
	if (
		/(?:ai|人工知能|ろぼっと|機械|人間|本物の人|自動音声)(?:です|なん|さん)?(?:か|なの|ですか|でしょうか)/.test(plain)
	)
		return "are_you_ai";
	const salesScore =
		(SALES_STRONG.test(plain) ? 2 : 0) +
		(SALES_WEAK.test(plain) ? 1 : 0) +
		((plain.match(SALES_WEAK) ?? []).length > 0 && /広告(?:の|で|枠|掲載).*担当|弊社.*(?:ご担当|代表)/.test(plain)
			? 1
			: 0);
	if (salesScore >= 2) return "sales";
	if (
		/(?:^|[^\d])人(?:に|と)(?:代わ|かわ|替わ|変わ|話|つな|繋)|(?:店の(?:人|方|者)|店長|すたっふ|おぺれーたー|店員|係の(?:人|方)|担当(?:者|の方)?)(?:さん|さま|様)?(?:に|と|へ|を|は|の方)?、?(?:代わ|かわ|替わ|変わ|話|つな|繋|お願い|出し|いますか|いらっしゃ)|(?:折り返し|おりかえし)(?:の)?(?:電話|連絡)?(?:を|が)?(?:ください|ほしい|欲しい|お願い|もら)/.test(
			plain,
		)
	) {
		return "human";
	}
	if (/忘れ物|わすれもの|落とし物|置き忘れ|忘れて(?:き|しま|帰)/.test(plain)) return "lost_item";
	if (/遅れ(?:ます|る|そう|て)|おくれ(?:ます|そう)|遅刻|遅くなり(?:ます|そう)/.test(plain) && !/きゃんせる/.test(plain))
		return "late";
	if (/きゃんせる待ち|空(?:い|き)(?:が出)?たら(?:連絡|電話|教え)|空き待ち/.test(plain)) return "waitlist";
	if (
		/(?:きゃんせる|取り?消し?|とりけし|取りやめ|取り止め)(?!料|の料|ぽりしー|規定|は?いつまで)/.test(plain) ||
		/(?:行けなく|伺えなく|いけなく)なり?/.test(plain)
	) {
		return "cancel";
	}
	if (
		/変更|変え(?:て|たい|られ|る)|ずらし|ずらせ|(?:時間|日にち|日|人数)(?:を|が).*(?:遅|早|増|減)|(?:人|名)(?:だけ)?(?:増え|減|ふえ|へり)/.test(
			plain,
		)
	)
		return "change";
	if (
		/空(?:い|き)(?:て|は|が|あり|状況)|入れますか|席(?:は)?ありますか|あいてます|行けますか|取れますか|とれますか/.test(
			plain,
		)
	)
		return "availability";
	if (/予約|よやく|席を(?:取|と|お願い)|お席を|取って(?:ほし|もら|くだ)|食事(?:を|に)(?:したい|行き)/.test(plain))
		return "create";
	if (/伝言|言伝|伝えて(?:ほし|もら|くだ|いただ)|お伝え/.test(plain)) return "message";
	if (
		/^(?:hello|hi|excuse|i |i'd|do you|can i|english|reserv|table for)|english/.test(plain) ||
		(/^[\x20-\x7e]{8,}$/.test(plain) && /[a-z]{3}/.test(plain))
	)
		return "english";
	if (
		/^(?:はい|あ|では|じゃあ|それでは|どうも|、)*(?:失礼し|さようなら|さよなら|ばいばい|ありがとうございました|切ります|もう(?:いい|結構|大丈夫)です)/.test(
			plain,
		)
	)
		return "goodbye";
	return null;
}

/** «追加のご予約ですか、それとも変更ですか» への返事 */
export function hearDuplicateAnswer({ plain }: SpeechText): "separate" | "change" | null {
	const isSeparate = /追加|別(?:に|の|で|件)|もう1|新しい|新しく|増やし/.test(plain);
	const isChange = /変更|変え|ずらし/.test(plain);
	if (isSeparate === isChange) return null;
	return isSeparate ? "separate" : "change";
}

export type ShopQuestion =
	/** 受付時間・定休日。店の設定から答える */
	| { kind: "hours" }
	/** 店が登録した事実 */
	| { kind: "fact"; answer: string }
	/** 質問だと分かったが、登録が無い */
	| { kind: "unknown" };

const ASKING =
	/\?|は$|について|ですか|ますか|ませんか|でしょうか|教えて|おしえて|知りたい|どこ|どちら|いくら|何時|いつまで|かしら|ありますかね/;
const TOPICS =
	/駐車|ぱーきんぐ|車で|場所|住所|最寄り|道順|行き方|支払|かーど|現金|電子まねー|持ち?込み?|禁煙|喫煙|たばこ|煙草|わいふぁい|wifi|wi-fi|ぺっと|犬|服装|どれすこーど|子連れ|べびーかー|車椅子|車いす|えれべーたー|飲み放題|食べ放題|てーくあうと|持ち帰り|きゃんせる料|貸切|貸し切り|おすすめ|めにゅー|値段|予算|いくら/;

export function hearQuestion(
	text: SpeechText,
	facts: readonly { keywords: readonly string[]; answer: string }[],
	fold: (s: string) => string,
): ShopQuestion | null {
	const { plain } = text;
	if (
		/営業時間|定休日|休みは|休みです|お休みって|何時(?:まで|から)(?:です|やって|開|営業|あい|空い)|(?:何時まで|何時から)(?:です)?か?$|らすとおーだー|最終(?:入店|受付)/.test(
			plain,
		)
	)
		return { kind: "hours" };
	if (!ASKING.test(plain)) return null;
	const folded = fold(plain);
	const fact = facts.find((f) => f.keywords.some((keyword) => folded.includes(fold(keyword))));
	if (fact) return { kind: "fact", answer: fact.answer };
	return TOPICS.test(plain) ? { kind: "unknown" } : null;
}
