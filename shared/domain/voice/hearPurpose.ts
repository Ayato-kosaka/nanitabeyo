/**
 * #2194 返事（はい・いいえ）と用件を聞き取る。
 *
 * 【設計】
 * - «はい» と数えるのは、**はいの言葉だけでできた返事** のときだけ。知らない言葉が 1 つでも残ったら
 *   «はい» にしない（«はい、あ、やっぱり» を確定にしないため）。聞き直す手間より誤予約のほうが重い。
 * - 営業電話かどうかは、手がかりが 2 つそろったときだけ決める。迷ったら客として扱う。
 */
import { hearName } from "./hearContact";
import { PARTY_CHANGE } from "./hearParty";
import { hearTimeShift } from "./hearTime";
import { isRefused, type SpeechText } from "./text";

export type Reply = "yes" | "no" | "change" | "unclear" | "none";

const NO =
	/いいえ|いえ|いや|違(?:う|い|って)|ちが(?:う|い|って)|(?:^|、|。)(?:ちゃう|ちゃいま)|そうじゃな|そうではな|だめ|駄目|あかん|いかん|やめ|(?:大丈夫|だいじょうぶ|問題)じゃ(?:な|あ)|大丈夫ではな|(?:よ|良)く(?:な|あ)|間違って|まちがって|(?:要|い)りません|いらない|いらん|無理|のー(?:です)?$|^no/;
/** «お子さまは» «ほかにご用件は» への «いません» «ないです» */
const NONE =
	/^(?:いえ|いや|特に|とくに|は|も|、)*(?:いません|おりません|いない|おらん|おらへん|ありません|ございません|あらへん|ない|なか|なし|ぜろ)(?:です)?(?:よ|ね|けど|わ|で|ばい)?(?:、|。|$)/;
const CHANGE =
	/やっぱ|やはり|待って|まって|ちょっと|ごめん|すみません|すいません|訂正|変え|変更|じゃなく|ではなく|それと|あと|もう1|ただ(?![いきくけ])|でも|けど|けれど|なんですが/;
/**
 * はいの言葉。長いものから先に消す。
 * 方言は、断りにも使う形（«ええわ»«よかです»）を入れず、«それで» が付いたものだけを数える
 */
const YES_WORDS =
	/(?:それ|これ|ほん|そん)で(?:ええ|よか|いい|良い)(?:です|わ|よ|で|ばい)?|ええ(?:よ|で(?!す))|(?:頼|たの)(?:むわ|んます)|せや(?:で)?|そうそう|んだ(?:んだ)?|(?:合|お)うて(?:い)?ます|(?:合|お)うと(?:る|ります)|(?:合|あ)っと(?:る|ります)|はいな|その内容で|問題(?:あり|ござい)ません|問題ない(?:です)?|(?:それ|これ|その内容|そちら)?で?(?:ご)?予約(?:を)?(?:して(?:ください|おいてください)|お願い(?:いた|致)?します)|(?:お?取り|とって|取って|確定して|進めて|そうして)(?:おいて)?ください|(?:お願い|おねがい)(?:(?:いた|致)?します|できますか|したいです)|お願い(?:です)?|頼みます|たのみます|それで(?:結構|けっこう)です|はい、?(?:結構|けっこう)です|大丈夫|だいじょうぶ|合って(?:い)?ます|あって(?:い)?ます|正しい|ただしい|ばっちり|その通り|そのとおり|それで|これで|そちらで|(?:いい|良い|よい|よろしい)です(?:よ)?|いいよ|よろしい|そうです|(?:了解|承知)(?:(?:いた|致)?しました|です)?|かしこまりました|もちろん|ぜひ|おっけー|おーけー|ok|いえす|yes|はー*い|ええ|うん|うむ/g;
/** はいの前後に付いてよい言葉。これだけでは «はい» と数えない */
const POLITE_WORDS =
	/よろしく|宜しく|よろしゅう|おおきに|ありがとう(?:ございます|ございました)?|(?:分|わ)かりました|全部|すべて|どうぞ|どうも|です|ます|ました|ね|よ|あ、|お、|、|。|,|\.|!|・|\s|~|ー/g;

/** 返事だけを見る。日付や人数が入っている返事の扱いは gate.ts の judgeAnswer */
export function hearReply(text: SpeechText | string): Reply {
	// «間違いない» «イエス» の中の «違い» «いえ» を、断りと読まない
	const plain = (typeof text === "string" ? text : text.plain)
		.trim()
		.replace(/(?:間違い|まちがい|変更)(?:は|も)?(?:あり|ござい)?(?:ません|ない|ねえ|ねー)(?:です)?|いえす/g, "はい")
		.replace(
			/^(?:、|。)*(?:じゃあ|それじゃあ|それじゃ|では|なら|ほな|ほんなら)(?=、|それ|これ|そちら|お願い|頼|たの|はい|ええ)/,
			"",
		);
	const bare = plain.replace(/[、。\s\u0000]/g, "");
	if (bare === "") return "none";
	const hasNo = NO.test(plain) || NONE.test(plain);
	const hasYes = plain.search(YES_WORDS) >= 0;
	// «はい?» は聞き返している
	if (/\?$/.test(bare)) return "unclear";
	if (CHANGE.test(plain) && !/^(?:はい)?、?(?:すみません|すいません)、?(?:お願い(?:いた|致)?します|はい)/.test(plain))
		return hasYes || hasNo ? "change" : "unclear";
	if (hasNo) return "no";
	// «結構です» は断りにも了承にも使う。«それで結構です»«はい、結構です» だけを了承とする
	if (/結構|けっこう/.test(plain) && !/(?:それで|はい、?)(?:結構|けっこう)です/.test(plain)) return "unclear";
	if (!hasYes) return "unclear";
	// «そうですね…» は考えているときにも言う
	if (/^(?:、)?そうです(?:ね|ねー|ねえ)[、。]?$/.test(plain)) return "unclear";
	const left = plain
		// «はい、すみません、お願いします» の «すみません» は、ここまで来れば直したい合図ではない
		.replace(/すみません|すいません/g, "")
		.replace(YES_WORDS, "")
		.replace(POLITE_WORDS, "");
	if (left !== "") return "unclear";
	// «いいです» だけだと «もういいです» と区別できない
	return /^(?:いい|良い|よい|ええ)です$/.test(bare) ? "unclear" : "yes";
}

/** 考えているときの相づち。言いたいことは何も入っていない */
const MURMUR =
	/そう(?:です|だ)?(?:ね|な|か)+|なるほど|ふむ|ふーん|はあ|へえ|うーんと?|えーと|えっと|あのう?|ちょっと|少し|すみません|すいません|それで|もしもし|(?:もう)?(?:結構|けっこう|いい)です|(?:少々)?お?待ち?(?:って)?(?:ください|いただけますか)|待って/g;

/** 相づちだけの返事か。違えば、何かを言ったのに読み取れていない */
export const isMurmur = (plain: string): boolean =>
	plain
		.replace(MURMUR, "")
		.replace(YES_WORDS, "")
		.replace(POLITE_WORDS, "")
		.replace(/\u0000/g, "") === "";

export type Purpose =
	| "create"
	/** «9 日に予約した佐藤ですが»。もうある予約の話だが、どうしたいかはまだ言っていない */
	| "existing"
	| "change"
	| "cancel"
	| "availability"
	| "waitlist"
	| "late"
	| "human"
	| "sales"
	/** 録音の声が一方的に話している */
	| "recording"
	| "wrong_number"
	/** «そちらは◯◯さんですか» */
	| "which_shop"
	| "complaint"
	| "abuse"
	| "lost_item"
	| "message"
	| "tampering"
	| "are_you_ai"
	| "english"
	| "goodbye";

/** 店の名前ではないところへ掛けたつもりの電話 */
const OTHER_PLACE = /病院|くりにっく|歯科|歯医者|医院|役所|郵便局|ぴざ|たくしー|薬局|銀行|学校|保育園|幼稚園|美容/;
/** 食事をした人からの苦情。体調の話も、店の人がすぐ知る必要がある */
const COMPLAINT =
	/くれーむ|苦情|食中毒|(?:お腹|おなか|腹|体調)(?:が|を|も)?(?:痛|壊|こわ|崩|悪)|吐い(?:た|て)|(?:異物|虫|髪の毛|がらす)(?:が|の)?(?:入|混)|(?:金|代金|お金)(?:を)?返(?:せ|して)|返金|(?:会計|金額|請求)(?:が|を|の)?(?:間違|違|おかし)|(?:接客|態度|対応)(?:が|の)?(?:悪|ひど)|謝(?:れ|って)/;
const ABUSE =
	/ばか(?!り)|馬鹿|あほ(?!う?どり)|殺す|ぶっころ|ころすぞ|死ね|(?:^|[、。])(?:しね|くそ)|くたばれ|ふざけ(?:ん|る)な|ぶっとば|ぱんつ|下着|おっぱい|せっくす/;
const RECORDING =
	/自動音声(?:によ|で(?:お|ご)|にて)|がいだんすに(?:従|したが)|(?:\d|[1-9]番|ぼたん|しゃーぷ|米印)(?:を|と)?(?:押し|ぷっしゅ)|(?:この|本)(?:電話|通話)は(?:録音|自動)|未納(?:料金|の)|法的(?:手続|措置)/;
const SALES_STRONG =
	/(?:いんたーねっと|ねっと|光|電話|通信)(?:の)?回線|(?:電気|がす|電話|通信|携帯)(?:の)?(?:料金|代|費)(?:が|を|の).*(?:安く|削減|見直|ご案内)|(?:掲載|検索)(?:の)?順位|助成金|補助金|あんけーと(?:に|の|へ)|ふらんちゃいず|ご提案|営業の(?:お電話|ご連絡|者|件で)|集客|求人広告|掲載(?:の|料)|ほーむぺーじ制作|seo|経費削減|こすと削減|導入(?:の|を)(?:ご|検討)|代理店|さーびすのご案内|無料診断/;
const SALES_WEAK =
	/弊社|当社|わたくしども|広告|ご担当(?:者)?(?:さま|様|の方)?|(?:代表|おーなー|経営者)(?:さま|様|の方)|貴店|御社|ご案内(?:で|の)|株式会社|お時間(?:を)?(?:いただ|頂)/;

/** «キャンセルするのを忘れて»«予約番号を忘れて»。物を忘れたのではない */
const FORGOT_TO =
	/(?:番号|名前|日にち|日付|日時|時間|曜日|人数|内容|電話|連絡|予約|変更|きゃんせる|の|こと|場所|住所)(?:を|が|も|は|、)*(?:つい|すっかり|うっかり)?忘れ/;
/** «予約した»«予約している»。«予約したい» はこれからの予約 */
const HAS_BOOKED =
	/予約(?:を)?(?:した(?!い|か(?:と|った|っちゃ|です|$))|しと(?:る|った|って|ります|いた)|して(?:い)?(?:る|た|ます|まし)|している|しておりま|(?:取って|入れて|お願いして)(?:い)?(?:る|た|ます|まし)|(?:取っ|入れ|お願いし)た(?!い)|いただいて|(?:が|は)(?:ちゃんと|もう)?(?:取れて|とれて|入って|できて)|(?:の|を)?(?:内容|日時|時間)?(?:の|を)?確認)/;
/** 来られなくなった、という知らせ。変えたいことも言っていれば変更 */
export const CANNOT_COME =
	/(?:行け|伺え|うかがえ|いけ|行かれ|来られ|来れ|参れ)(?:なく(?:な|て)?|ん(?:く|よう)|へん)|(?:無理|だめ|駄目|あかん(?:く|よう))にな(?:り|っ)|あかんくな|都合が(?:悪く|つかなく|合わなく)/;
const WANTS_CHANGE = /変更|変え(?:て|たい|られ|る)|ずらし|ずらせ|(?:時間|日にち|日|人数)(?:を|が).*(?:遅|早|増|減)/;

export function hearPurpose(text: SpeechText): Purpose | null {
	const { plain } = text;
	const isShift =
		hearTimeShift(text) !== null ||
		/予約.*(?:遅く|遅ら|遅め|早く|早め|後ろ|前倒し|増や|増え|ふや|減ら|減り|へら)/.test(plain);
	const isPartyChange = PARTY_CHANGE.test(plain);
	const wantsChange = WANTS_CHANGE.test(plain) || isShift || isPartyChange;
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
	if (RECORDING.test(plain)) return "recording";
	if (
		/間違い電話|(?:電話|番号|掛け先|かけ先)(?:を|が|、)?(?:間違え|まちがえ)|(?:掛け|かけ)(?:間違|まちが)|^(?:あ|すみません|すいません|ごめんなさい|、|。)*(?:間違え|まちがえ)(?:まし|ちゃい)/.test(
			plain,
		)
	)
		return "wrong_number";
	// 言葉が荒くても、苦情なら店の人が聞く
	if (ABUSE.test(plain)) return COMPLAINT.test(plain) ? "complaint" : "abuse";
	if (
		/(?:です(?:か|よね|かね)|でしょうか)[?。]*$/.test(plain) &&
		(OTHER_PLACE.test(plain) ||
			/^(?:もしもし|あの|えっと|、)*(?:そちら|そこ|こちら)?(?:は|って)?、?[^、。]{1,12}さん(?:です|でしょう)/.test(
				plain,
			))
	)
		return "which_shop";
	const salesScore =
		(SALES_STRONG.test(plain) ? 2 : 0) +
		(SALES_WEAK.test(plain) ? 1 : 0) +
		((plain.match(SALES_WEAK) ?? []).length > 0 && /広告(?:の|で|枠|掲載).*担当|弊社.*(?:ご担当|代表)/.test(plain)
			? 1
			: 0);
	if (salesScore >= 2) return "sales";
	if (
		/(?:^|[^\d])人(?:に|と)(?:代わ|かわ|替わ|変わ|話|つな|繋)|(?:店の(?:人|方|者)|店長|おーなー|経営者|責任者|社長|すたっふ|おぺれーたー|店員|係の(?:人|方)|担当(?:者|の方)?)(?:さん|さま|様)?(?:に|と|へ|を|は|の方)?、?(?:代わ|かわ|替わ|変わ|話|つな|繋|お願い|出し|いますか|いらっしゃ|おられ|おりますか|おる)|(?:折り返し|おりかえし)(?:の)?(?:電話|連絡)?(?:を|が)?(?:ください|ほしい|欲しい|お願い|もら)/.test(
			plain,
		)
	) {
		return "human";
	}
	if (/(?:忘れ|わすれ|落とし)(?:物|もの|もん)|置き忘れ/.test(plain)) return "lost_item";
	if (/忘れて(?:き|しま|帰)/.test(plain) && !FORGOT_TO.test(plain)) return "lost_item";
	if (
		/遅れ(?:ます|る|そう|て)|おくれ(?:ます|そう)|遅刻|遅くなり(?:ます|そう)/.test(plain) &&
		!/きゃんせる/.test(plain) &&
		!wantsChange
	)
		return "late";
	if (/きゃんせる待ち|空(?:い|き)(?:が出)?たら(?:連絡|電話|教え)|空き待ち/.test(plain)) return "waitlist";
	// «1 人キャンセルになりました» は、予約の取消ではなく人数の変更
	if (isPartyChange) return "change";
	if (/(?:きゃんせる|取り?消し?|とりけし|取りやめ|取り止め)(?!料|の料|ぽりしー|規定|は?いつまで)/.test(plain))
		return "cancel";
	if (wantsChange) return "change";
	if (CANNOT_COME.test(plain)) return "cancel";
	if (COMPLAINT.test(plain)) return "complaint";
	if (
		/空(?:い|き)(?:て|と(?:る|ります)|は|が|あり|状況)|入れますか|席(?:は)?ありますか|席(?:は|が)?あい(?:て|とる)|あいてます|(?:行|い)けますか|(?:今|いま)から(?:行|い)ける|取れますか|とれますか/.test(
			plain,
		)
	)
		return "availability";
	// «予約の佐藤ですが» も、もうある予約の話
	if (HAS_BOOKED.test(plain) || (/予約の[^、。]{1,10}(?:です|と申)/.test(plain) && hearName(text) !== null))
		return "existing";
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
	/** «追加じゃなくて変更です» の «追加» は数えない */
	const says = (pattern: RegExp) =>
		[...plain.matchAll(pattern)].some((m) => !isRefused(plain.slice(m.index! + m[0].length, m.index! + 24)));
	const isSeparate = says(/追加|別(?:に|の|で|件)|もう1[つ件組]|もう1回|新しい|新しく/g);
	const isChange = says(/変更|変え|ずらし|人数/g);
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
		/営業時間|定休日|まだ(?:やって|あいて|空いて|開いて)|何時までやって|休みは|休みです|お休みって|何時(?:まで|から)(?:です|やって|開|営業|あい|空い)|(?:何時まで|何時から)(?:です)?か?$|らすとおーだー|最終(?:入店|受付)/.test(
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
