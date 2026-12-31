/**
 * #2377 コースに、選んだ料理が書かれているか。
 *
 * 【設計】
 * - コースと料理を結ぶ表は持たない。常に、今のコースの名前と説明文だけで判定する（店舗の入力は 0 回）。
 *   お客様の予約の画面と、店舗のコースの編集画面は、必ずこの部品を使う。
 * - 料理の表記は、料理カテゴリーの名前と、表記の違いの表から渡す。加えて、自店の公開中の品目名も使う。
 *   品目名だけで一致した場合は、その品目名を返す（見出しを「焼き鳥の記載がある」としないため）。
 * - 迷う場合は「書かれていない」とする。一致しないコースも「そのほかのコース」として必ず表示するため、
 *   見落としても予約はできる。出さない意味の語（EXCLUDED）は、ここだけで管理する。
 * - 「有料」「ありません」などの述語は、その主語が選んだ料理である場合だけ、出さない意味とする。料理ではない項目（飲み物・席・
 *   駐車場など）についての記載と、「追加料金なし」「売り切れ御免」のように、出す意味になる記載は、判定の前に除く。
 */
import type { CourseProblem } from "./availability";

/** 料理カテゴリーの表記 1 つ。parentIds は上位のカテゴリー（味噌ラーメン → ラーメン） */
export type DishTerm = { categoryId: string; parentIds: readonly string[]; surface: string };
/** 自店の公開中の品目 */
export type DishItem = { categoryId: string; parentIds: readonly string[]; name: string };
export type DishDictionary = {
	/** 文章に含まれる表記。別の料理の名前を見分けるため、選んだ料理以外の表記も渡す */
	terms: readonly DishTerm[];
	items: readonly DishItem[];
	storeName: string;
};
export type DishMention = {
	/** 料理が書かれている文章。店舗が書いたまま */
	excerpt: string;
	/** 品目名だけで一致したときの品目名 */
	itemName: string | null;
};
export type CourseText = { name: string; description: string | null };

/** 全角・半角と大文字・小文字をそろえる。空白は 1 つにまとめて残す（「ラーメン サラダ」を「ラーメンサラダ」としないため） */
export const plainWords = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const plain = (text: string) => plainWords(text).replace(/ /g, "");

const KATAKANA = /[ァ-ヶー]/;
const HIRAGANA = /[ぁ-ゖー]/;
/** 料理ではなく、出し方を表す語。「焼き鳥定食」は焼き鳥とする */
const SERVING_WORDS = /^(定食|セット|コース|盛り合わせ|盛合せ|弁当|御膳|膳|食べ放題|飲み放題)$/;
const NOT = "(?:ません|ない|ず)";
/** 金額を加えることを表す語（「+300円」「プラス300円」） */
const PLUS = "(?:\\+|プラス)¥?[0-9]";
/** 語の直後にあると、出さない意味になる語。「骨なし唐揚げ」「おもてなし」を除かないため、直後だけを見る */
const EXCLUDED_NEXT = [
	/^(コース)?(なし|無し|ぬき|抜)/,
	/^(の代わり|のかわり|に代えて|に替えて)/,
	new RegExp(`^[(はが]${PLUS}`),
	// 「+500円で飲み放題」は、ほかの項目の料金のため除かない
	new RegExp(`^([0-9]+[本品種皿貫個])?${PLUS}[0-9,]*円(?!で)`),
	/^[のはをも]?(追加(?!し|料金)|お?持ち?込み?(?:ok|可|歓迎))/,
	new RegExp(
		`^\\)?(?:[や・と][^ はがもを]+)?[はがも]?(?:不使用|使用し(?:て(?:い|おり)?)?${NOT}|使って(?:い|おり)?${NOT})`,
	),
	// 「臭みがない地鶏」を除かないため、主語が選んだ料理である場合だけとする
	/^[のはがも](今|現在|本日|(当店|この店|(当|この)?コース|メニュー|プラン)に)?は?ない/,
];
/**
 * 空白をまたがずに続くと、出さない意味になる語。店の種類（「焼き鳥店直営」）、本数を付けた追加（「焼き鳥5本追加で900円」）、持ち込み。
 * 「焼き鳥 店内で焼き上げ」「焼き鳥5本 追加は1本180円」は除かない。
 */
const EXCLUDED_JOINED =
	/^((専門)?(店(?![内長主頭員])|屋(?![外台]))|[0-9]+[本品種皿貫個]追加(?!し|料金)|[のはをも]?お?持ち?込)/;
/** 店舗が料理を出すこと、お客様が料理を頼むことを表す語。否定の形（〜しておりません・〜いただけません・〜かねます）と組にする */
const SERVE = "(?:提供|用意|販売|付属|お出し|お付け|取り?扱い|注文|選択|お選び|お召し上がり)";
/** 料理を出さないことを表す述語。丁寧な形（〜ておりません）と、言い切りの形（〜ない・〜ず）を含む */
const NOT_SERVED = [
	`[付つ](?:き|か|いて(?:い|おり)?)${NOT}`,
	`含(?:み|ま|まれ|まれて(?:い|おり)?|んで(?:い|おり)?)${NOT}`,
	`入(?:り|ら|って(?:い|おり)?)${NOT}`,
	`予定し(?:て(?:い|おり)?)?${NOT}`,
	`出(?:さ|せ|し(?:て(?:い|おり)?)?)?${NOT}`,
	`扱(?:い|わ|え|って(?:い|おり)?)${NOT}`,
	`選べ${NOT}`,
	`${SERVE}(?:は|が|を|も)?(?:お受け)?(?:でき|(?:いただ|頂)け|になれ|(?:いた|致)?し(?:て(?:い|おり)?)?)(?:${NOT}|かね(?:ます|る))`,
	`${SERVE}(?:は|が)?(?:な[しい]|無[しい])`,
	`(?:や|行)って(?:い|おり)${NOT}`,
	"ございません|ありません|(?:在庫|入荷|予定)(?:は|が)ない",
	"除く|除いた|除き|以外|不可",
	"コース(?:料金)?外(?=$|[)です扱と])",
];
/** コースの料金に含まれないことを表す語 */
const CHARGED =
	"別料金|有料|追加料金|別途|別注文|[はがも(]別(?:オーダー|払い|メニュー)|別売(?!り?出)|別会計(?!可|ok|も|に?対応)|追加でき|円で追加|オプション|単品(?:のみ|扱い|メニュー(?:です|から))|単品(?:での|の|で)?ご?注文(?:(?:と|に)なり|のみ|です|ください|下さい|をお願い|$)";
const GONE = "(?:品切れ?|売り?切れ|完売|欠品|在庫切れ)";
/** 今は出していないことを表す語。「22時終了」「90分で終了」は、時刻と時間の案内のため除かない */
const SOLD_OUT = [
	GONE,
	"終了(?:(?:し|いたし|致し)(?:ました|て(?:い|おり)?ます)|となりました|済)",
	"(?:提供|販売|取り?扱い?|につき|のため|により)(?:は|を)?終了(?!時|後)",
	"(?:^(?:コース|食べ放題|セット|定食)?|[はがも(])(?:本日|今季|既に|すでに|現在)?(?:分|は)?終了(?=$|[)!]|です)",
	"[はが][な無]くな(?:りました|って(?:い|おり)ます)",
	"休止|準備中|(?:提供|販売)(?:を|は)?(?:中止|停止|見合わせ)|お休み(?=$|[)!]|です|中|し|をいただ|とな)",
];
const EXCLUDED = [...NOT_SERVED, CHARGED, ...SOLD_OUT].join("|");
/** 語の後ろにあると、出さない・別料金の意味になる語 */
const EXCLUDED_AFTER = new RegExp(`${EXCLUDED}|対象外`);
/** 語の前にあると、別料金の意味になる語 */
const EXCLUDED_BEFORE = new RegExp(
	`別料金|別途|追加で|オプション|${PLUS}[0-9,]*円|(?:有料|追加料金|別注文|別会計|別売り?)(?:で|の|にて)|` +
		`(?:${GONE}|休止)中の|(?:追加|持ち?込み?)の$`,
);
/** なくなった場合の断り書き（「品切れの場合は」「なくなり次第終了」）。普段は出しているため、これより後ろは見ない */
const IF_SOLD_OUT = new RegExp(
	`(?:${GONE}(?:の|す?る|し?た)?(?:場合|際|時|とき|こと)|${GONE}次第|(?:${GONE}に|[な無]く)な(?:り次第|る|った(?:場合|際|時|とき|ら))).*$`,
);

/** 追加の料金が無いこと（「追加料金なし」「追加料金は一切かかりません」）。含まれる意味になる */
const NO_CHARGE = new RegExp(
	"(?:別料金|有料|(?:追加|別途)の?料金)(?:では|は|が|を|も)?(?:一切|全く|まったく)?" +
		`(?:な[しく]|無[しく料]|不要|ゼロ|0円|(?:(?:いただ|頂)(?:き|か|いて(?:い|おり)?)|頂戴(?:いた)?し(?:て(?:い|おり)?)?|かか(?:り|ら)|発生し|あり|ござい)${NOT})`,
	"g",
);
/** いつも売り切れるほど人気であること、または売り切れないこと。「完売した」と違い、今も出している */
const USUALLY_SERVED = new RegExp(
	`${GONE}(?:御免|ごめん|知らず|必至|続出|す?る(?!場合|際|時|とき|こと)|し${NOT})`,
	"g",
);
/** 日を表す語（「金曜」「土日祝」「祝前日」「12/31」） */
const DAY =
	"(?:[月火水木金土日]曜日?|土日祝?日?|祝前日|祝日|[月火水木金土日祝](?=[・/とはがを])|平日|週末|年末年始|(?:[0-9]+(?:月|/)[0-9]+日?|[0-9]+日|[0-9]+時(?:半|以降|以前)?)(?!終了))";
/** 選んだ料理のうち、選ぶ対象になる点。「焼き鳥の部位は選べません」では、焼き鳥を出す */
const TRAIT =
	"(?:[^ はがの・]{1,4}の)?[^ はがの・]{0,4}(?:部位|種類|味付け|味|焼き加減|内容|組み合わせ|塩|タレ|たれ|本数)";
/**
 * 選んだ料理ではない項目。飲み物・デザート・席と設備・料金・割引・予約の条件・人数・日・原材料と、料理の選ぶ点。
 * 「焼き鳥の代わりに」と区別するため、「おかわり」は送り仮名まで書く。
 */
const OTHER_ITEM =
	"(?:(?:ソフト)?ドリンク|飲み?物|お酒|アルコール|飲み?放題|駐車場|(?:お|完全)?個室|お?座敷|[^ はがの]{0,6}席|ペット|喫煙|飲酒|(?:お子様|小学生|中学生|未成年)(?:以下)?|貸し?切り?|カラオケ|送迎|" +
	"(?:時間)?延長|お通し|サービス料|チャージ|キャンセル|お?持ち?帰り|テイクアウト|お?持ち?込み?|[^ はがの]{0,6}カード|領収書|クーポン|割引|特典|" +
	"デザート|ご飯|ごはん|ライス|味噌汁|食べ残し|(?:[^ はが]{1,6}の)?[^ はがの]{0,4}お(?:かわ|代わ|替わ)り|(?:〆|締め|しめ)の[^ はが]+|" +
	"(?:[^ はが]{1,6}の)?[^ はがのと]{0,4}(?:予約|変更|返金|取消|取り消し|指定)|(?:他|ほか)の?[^ はがのと]{1,8}|" +
	"お?(?:一人|ひとり|1人)様?|[0-9]+(?:名|人)様?|煙|匂い|におい|臭み|くせ|クセ|癖|添加物|化学調味料|保存料|着色料|" +
	`${DAY}(?:[・/と〜~-]${DAY})*|${TRAIT}(?:[・/とや]${TRAIT})*)`;
/**
 * 料理ではない項目についての記載（「有料駐車場」「飲み放題は有料」「個室はありません」「クーポン対象外」）。
 * 述語の直前に項目があり、その前に区切り（空白・「は」・「コース」など。1 番目の組）がある場合に限る。
 * 「焼き鳥とドリンクは有料」「焼き鳥は飲み放題に含まれません」は、料理についての記載とする。
 */
const ABOUT_OTHER_ITEM = new RegExp(
	`(?:有料|別料金|別途)の?${OTHER_ITEM}|(?:クーポン|割引|特典|ポイント)[^ ]{0,4}対象外|` +
		`([ (【は!]|コース|放題|セット|[0-9][本品種皿貫個]|^(?:コース)?の(?=${TRAIT}))${OTHER_ITEM}(?:代|料金?)?` +
		`(?:は|が|も|を|の|(?:との|での?)(?=ご?(?:利用|併用)))?(?:ご?(?:利用|使用|併用)は?)?(?:${EXCLUDED}|使用し(?:て(?:い|おり)?)?${NOT}|(?:が|の)ない)[^ は】]*`,
	"g",
);
/** 出さない意味・別料金の意味にならない記載を除く */
const withoutUnrelated = (text: string) =>
	text.replace(NO_CHARGE, "").replace(USUALLY_SERVED, "").replace(ABOUT_OTHER_ITEM, "$1");

/** 「かに」で終わるが、料理ではない語。「〜やかに」（華やかに、まろやかに）と「〜かに」（静かに、ほのかに）の語幹 */
const ADVERB = new RegExp(
	"(?:(?:[鮮華爽和賑軽穏晴艶雅健速細緩密淑濃円]|晴れ|冷や|伸び|あざ|あで|おだ|かろ|きらび|こま|ささ|さわ|しと|しな|しめ|すこ|すみ|たお|つや|" +
		"なご|にぎ|にこ|のび|はな|はれ|ひそ|ひや|まろ|みやび|ゆる)や|[静豊確僅密細厳遥遙微幽仄愚疎俄定温暖]|ほの)かに$",
);

/** 語の境界か。英字と、かな 2 文字以内の語・漢字 1 文字は、同じ種類の文字の並びの途中では一致させない */
function isWholeWord(word: string, before: string, after: string): boolean {
	const previous = before.slice(-1);
	const next = after.slice(0, 1);
	if (/^[a-z]/.test(word)) return !/[a-z]/.test(previous) && !/[a-z]/.test(next);
	if (/^[ァ-ヶー]{1,2}$/.test(word)) return word.length > 1 && !KATAKANA.test(previous) && !KATAKANA.test(next);
	if (/^[ぁ-ゖー]{1,2}$/.test(word)) {
		// ひらがなは、前後の助詞だけを許す
		const isJoinedBefore = HIRAGANA.test(previous) && !/[のとやもり]/.test(previous);
		const isJoinedAfter = HIRAGANA.test(next) && !/[とやもを]/.test(next);
		return word.length > 1 && !isJoinedBefore && !isJoinedAfter && !ADVERB.test(before + word);
	}
	if (/^[一-龠]$/.test(word)) {
		const isJoinedAfter = /[一-龠々]/.test(next) || (/[ぁ-ゖ]/.test(next) && !/[とやのはをも]/.test(next));
		return !isJoinedAfter && !(before + word).endsWith("土鍋");
	}
	return true;
}

/** 別の料理の名前の一部か（ラーメンサラダはサラダ、鍋焼きうどんはうどん） */
const isPartOfOther = (
	text: string,
	{ at, end, word }: { at: number; end: number; word: string },
	others: readonly string[],
): boolean => {
	return others.some((other) => {
		if (text.startsWith(other, end) && !SERVING_WORDS.test(other)) {
			const following = text.slice(end + other.length, end + other.length + 1);
			if (other.length >= 3 || /[一-龠]/.test(other) || !/[ぁ-ゖァ-ヶー]/.test(following)) return true;
		}
		const offset = other.indexOf(word);
		return offset >= 0 && other.length > offset + word.length && at >= offset && text.startsWith(other, at - offset);
	});
};

/** 語を含む、同じ料理の長い表記の終わり。「唐揚」で一致した「唐揚げ抜き」では、「唐揚げ」の後ろを調べる */
const endOfDish = (text: string, at: number, word: string, own: readonly string[]): number =>
	Math.max(
		at + word.length,
		...own.map((longer) => {
			const offset = longer.indexOf(word);
			return offset >= 0 && at >= offset && text.startsWith(longer, at - offset) ? at - offset + longer.length : 0;
		}),
	);

const EXCLUDED_DIRECTLY = new RegExp(`^(?:は|が|も)?(?:${EXCLUDED})`);
/** 空白・かっこで区切った、別の料理についての記載を除く（「焼き鳥コース ラーメンは別料金」）。選んだ料理も書かれていれば残す */
const withoutOtherDishes = (text: string, own: readonly string[], others: readonly string[]): string =>
	text.replace(/ [^ (]+|\([^ )]+\)/g, (part) =>
		others.some((word) => {
			const end = part.indexOf(word) + word.length;
			return (
				end > word.length &&
				!SERVING_WORDS.test(word) &&
				EXCLUDED_DIRECTLY.test(part.slice(end)) &&
				!own.some((dish) => part.slice(0, end).includes(dish))
			);
		})
			? ""
			: part,
	);
/** 語の後ろのうち、その語にかかる範囲。次のかっこ・「※」より後ろは、ほかの項目についての記載とみなす */
const scopeAfter = (after: string, own: readonly string[], others: readonly string[]) =>
	withoutUnrelated(withoutOtherDishes(/^ ?(?:\([^)]*\))?[^(※]*/.exec(after)![0], own, others))
		.replace(/ /g, "")
		.replace(IF_SOLD_OUT, "");
/** 語の前のうち、その語にかかる範囲。かっこの中は、ほかの項目についての記載とみなす */
const scopeBefore = (before: string, own: readonly string[], others: readonly string[]) => {
	const text = ` ${before.replace(/\([^)]*\)/g, "")}`;
	// 選んだ料理との間に空白が無い記載は、選んだ料理についての記載とみなす
	const joined = text.lastIndexOf(" ");
	return withoutUnrelated(withoutOtherDishes(text.slice(0, joined), own, others) + text.slice(joined)).replace(
		/ /g,
		"",
	);
};

/** 文章に、語が「その料理を出す」意味で書かれているか。own は同じ料理の表記、others は別の料理の表記。すべて plainWords の形で渡す */
function hasWord(text: string, word: string, own: readonly string[], others: readonly string[]): boolean {
	if (word === "") return false;
	for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
		const before = text.slice(0, at);
		if (!isWholeWord(word, before, text.slice(at + word.length))) continue;
		const end = endOfDish(text, at, word, own);
		if (isPartOfOther(text, { at, end, word }, others)) continue;
		const after = text.slice(end);
		const scope = scopeAfter(after, own, others);
		// 「焼き鳥（塩）の代わりに」のかっこを飛ばした形も調べる
		const next = [scope, scope.replace(/^\([^)]*\)/, "")];
		if (EXCLUDED_JOINED.test(after) || EXCLUDED_NEXT.some((pattern) => next.some((text) => pattern.test(text))))
			continue;
		if (EXCLUDED_AFTER.test(scope)) continue;
		if (EXCLUDED_BEFORE.test(scopeBefore(before, own, others))) continue;
		return true;
	}
	return false;
}

/** 店舗の名前は、料理の記載とみなさない（「焼き鳥太郎の海鮮コース」）。ただし、料理名の一部でもある名前（「鳥」）は除かない */
const removableName = ({ storeName, terms }: DishDictionary): string => {
	const name = plain(storeName);
	return terms.some(({ surface }) => plain(surface).includes(name)) ? "" : name;
};
/** 店舗の名前（plain の形）を除く。空白と、全角・半角の違いを無視して探し、残りの文章は、店舗が書いたまま返す */
function withoutName(text: string, name: string): string {
	if (name === "") return text;
	// 半角カナの濁点・半濁点は、前の文字と一緒に 1 文字とする
	const letters = text.match(/[^][\u3099\u309A\uFF9E\uFF9F]?/gu) ?? [];
	const plainLetters = letters.map(plain);
	let kept = "";
	for (let at = 0; at < letters.length; at += 1) {
		let end = at;
		let found = "";
		while (end < letters.length && found.length < name.length) found += plainLetters[end++];
		// 空白から始めない。名前の前の空白を残すため
		if (found === name && plainLetters[at] !== "") at = end - 1;
		else kept += letters[at];
	}
	return kept;
}
/** 読点・句点・行で区切る。桁の「,」では区切らない。行の「#」より後は、検索用の語のため使わない */
const segmentsOf = (text: string, storeName: string): string[] =>
	text
		.split("\n")
		.flatMap((line) =>
			withoutName(line, storeName)
				.replace(/[#＃].*$/, "")
				.split(/[、。]|[,，](?![0-9０-９]{3})/),
		)
		.map((segment) => segment.trim())
		.filter((segment) => segment !== "");

/** 料理が書かれている最初の文章。料理名を、品目名より優先する。書かれていなければ null */
export type FindDish = (text: string | null, categoryId: string) => DishMention | null;
export function dishFinder(dictionary: DishDictionary): FindDish {
	const storeName = removableName(dictionary);
	const terms = dictionary.terms.map((term) => ({ ...term, word: plainWords(term.surface) }));
	const items = dictionary.items
		.map((item) => ({ ...item, word: plainWords(item.name) }))
		// 1 文字の品目名（「皮」など）は、ほかの語と区別できない
		.filter(({ word }) => word.length >= 2)
		.sort((a, b) => (a.name < b.name ? -1 : 1));
	return (text, categoryId) => {
		if (!text) return null;
		// 下位のカテゴリーを含む（ラーメンを選んだお客様には、味噌ラーメンのコースも該当する）
		const isInside = (row: { categoryId: string; parentIds: readonly string[] }) =>
			row.categoryId === categoryId || row.parentIds.includes(categoryId);
		const own = terms.filter(isInside).map(({ word }) => word);
		const others = terms.filter((term) => !isInside(term) && term.word !== "").map(({ word }) => word);
		const segments = segmentsOf(text, storeName).map((excerpt) => ({ excerpt, plain: plainWords(excerpt) }));
		const byDish = segments.find((segment) => own.some((word) => hasWord(segment.plain, word, own, others)));
		if (byDish) return { excerpt: byDish.excerpt, itemName: null };
		for (const segment of segments) {
			const item = items.find((row) => isInside(row) && hasWord(segment.plain, row.word, own, others));
			if (item) return { excerpt: segment.excerpt, itemName: item.name };
		}
		return null;
	};
}

/** コースの名前と説明文での判定。文章は説明文を優先し（「焼き鳥5本」と本数まで伝わるため）、無ければ名前を示す */
export function findDishInCourse(
	find: FindDish,
	course: CourseText,
	categoryId: string,
): (DishMention & { isInName: boolean }) | null {
	const name = find(course.name, categoryId);
	const description = find(course.description, categoryId);
	const shown = description ?? name;
	if (!shown) return null;
	const isByDish = [name, description].some((mention) => mention !== null && mention.itemName === null);
	return { excerpt: shown.excerpt, itemName: isByDish ? null : shown.itemName, isInName: name !== null };
}

/** そのコースが先に表示される料理カテゴリー。店舗のコースの編集画面に、結果だけを示すために使う */
export function dishesInCourse(find: FindDish, { terms, items }: DishDictionary, course: CourseText): string[] {
	const text = plainWords(`${course.name}\n${course.description ?? ""}`);
	const mentioned = [
		...terms.filter(({ surface }) => text.includes(plainWords(surface))),
		...items.filter(({ name }) => text.includes(plainWords(name))),
	];
	const candidates = new Set(mentioned.flatMap(({ categoryId, parentIds }) => [categoryId, ...parentIds]));
	return [...candidates].filter((categoryId) => findDishInCourse(find, course, categoryId) !== null);
}

/**
 * コースの一覧の区分。
 * dish: 選んだ料理の記載がある / menu_item: 店舗の品目名の記載がある / other: そのほか /
 * all: 記載のあるコースが 1 件も無い、または料理を選んでいない（「焼き鳥のコースはありません」とは書かない）
 */
export type CourseGroupKind = "dish" | "menu_item" | "other" | "all";
export type CourseChoice<C> = {
	course: C;
	mention: ReturnType<typeof findDishInCourse>;
	problem: CourseProblem | null;
};
export type CourseGroup<C> = {
	kind: CourseGroupKind;
	/** menu_item のときの品目名 */
	itemName: string | null;
	choices: readonly CourseChoice<C>[];
};

/** 選んだ料理の記載があるコースを先に、ほかの全件を続けて並べる。選べないコースも隠さず、区分の最後に置く。渡す順は店舗の順 */
export function groupCourses<C>(choices: readonly CourseChoice<C>[]): CourseGroup<C>[] {
	const selectableFirst = (rows: readonly CourseChoice<C>[]) =>
		[...rows].sort(
			(a, b) =>
				Number(a.problem !== null) - Number(b.problem !== null) ||
				// 名前に料理が書かれているコースを先にする
				Number(b.mention?.isInName ?? false) - Number(a.mention?.isInName ?? false),
		);
	const group = (kind: CourseGroupKind, rows: readonly CourseChoice<C>[], itemName: string | null = null) =>
		rows.length > 0 ? [{ kind, itemName, choices: selectableFirst(rows) }] : [];
	const byDish = choices.filter(({ mention }) => mention?.itemName === null);
	const itemNames = [...new Set(choices.flatMap(({ mention }) => mention?.itemName ?? []))].sort();
	const rest = choices.filter(({ mention }) => mention === null);
	return [
		...group("dish", byDish),
		...itemNames.flatMap((name) =>
			group(
				"menu_item",
				choices.filter(({ mention }) => mention?.itemName === name),
				name,
			),
		),
		...group(rest.length === choices.length ? "all" : "other", rest),
	];
}
