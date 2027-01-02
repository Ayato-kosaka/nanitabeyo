import test from "node:test";
import assert from "node:assert/strict";
import {
	type CourseText,
	type DishItem,
	type DishTerm,
	dishesInCourse,
	dishFinder,
	findDishInCourse,
	groupCourses,
} from "../courseDish";
import type { CourseProblem } from "../availability";

// 設計の場面（final-scenes の番号）と同じ辞書・同じ文章で確かめる
const PARENTS: Record<string, string[]> = { tsukune: ["yakitori"] };
const WORDS: Record<string, string[]> = {
	karaage: ["唐揚げ", "から揚げ", "からあげ", "唐揚"],
	nanban: ["チキン南蛮"],
	ramen: ["ラーメン"],
	udon: ["うどん"],
	nabe: ["鍋", "もつ鍋"],
	yakitori: ["焼き鳥", "焼鳥", "やきとり"],
	tsukune: ["つくね"],
	salad: ["サラダ"],
	beer: ["ビール"],
	tempura: ["天ぷら"],
	sushi: ["寿司", "すし", "定食"],
	sashimi: ["刺身"],
	nabeudon: ["鍋焼きうどん"],
	cake: ["ケーキ"],
	pizza: ["ピザ", "pizza"],
	soba: ["そば", "蕎麦"],
	crab: ["かに", "蟹"],
};
const TERMS: DishTerm[] = Object.entries(WORDS).flatMap(([categoryId, surfaces]) =>
	surfaces.map((surface) => ({ categoryId, parentIds: PARENTS[categoryId] ?? [], surface })),
);
const item = (name: string, categoryId: string): DishItem => ({
	name,
	categoryId,
	parentIds: PARENTS[categoryId] ?? [],
});
const dictionaryOf = (storeName: string, items: DishItem[] = []) => ({ terms: TERMS, items, storeName });
const course = (name: string, description: string | null = null): CourseText => ({ name, description });

/** 見出しと、コースの並び */
function blocks(
	storeName: string,
	courses: readonly CourseText[],
	dish: string,
	options: { items?: DishItem[]; problems?: Record<string, CourseProblem> } = {},
) {
	const find = dishFinder(dictionaryOf(storeName, options.items));
	return groupCourses(
		courses.map((row) => ({
			course: row,
			mention: findDishInCourse(find, row, dish),
			problem: options.problems?.[row.name] ?? null,
		})),
	).map(({ kind, itemName, choices }) => ({
		kind,
		itemName,
		courses: choices.map(({ course: { name }, mention }) => (mention ? `${name}: ${mention.excerpt}` : name)),
	}));
}
/** 一致した文章だけを返す */
const hits = (dish: string, ...texts: string[]) => {
	const find = dishFinder(dictionaryOf("照合の店", [item("皮", "yakitori")]));
	return texts.filter((text) => find(text, dish) !== null);
};
const allHit = (dish: string, ...texts: string[]) => assert.deepEqual(hits(dish, ...texts), texts);
const noHit = (dish: string, ...texts: string[]) => assert.deepEqual(hits(dish, ...texts), []);

const BIRDS = [
	course("大人の宴会コース", "もつ鍋、焼き鳥2本、〆の雑炊"),
	course("鳥づくしコース", "焼き鳥5本、唐揚げ、サラダ"),
	course("おまかせコース", "季節の料理をお出しします"),
	course("飲み放題 120分", "ビール、サワー、ソフトドリンク"),
];

test("選んだ料理の記載があるコースを先に出し、選べないコースは区分の最後に、ほかのコースも隠さずに続ける (番号 85・86・88・89)", () => {
	const problems = { 大人の宴会コース: { kind: "min_party", minParty: 4 } as const };
	assert.deepEqual(blocks("鳥の店", BIRDS, "yakitori", { problems }), [
		{ kind: "dish", itemName: null, courses: ["鳥づくしコース: 焼き鳥5本", "大人の宴会コース: 焼き鳥2本"] },
		{ kind: "other", itemName: null, courses: ["おまかせコース", "飲み放題 120分"] },
	]);
	assert.deepEqual(blocks("鳥の店", BIRDS, "karaage")[0].courses, ["鳥づくしコース: 唐揚げ"]);
	assert.deepEqual(blocks("鳥の店", BIRDS, "salad")[0].courses, ["鳥づくしコース: サラダ"]);
	assert.deepEqual(blocks("鳥の店", BIRDS, "nabe")[0].courses, ["大人の宴会コース: もつ鍋"]);
});

test("コースの編集画面に、先に表示される料理を示せる (番号 87)", () => {
	const dictionary = dictionaryOf("鳥の店", [item("自家製とりだんご", "tsukune")]);
	const find = dishFinder(dictionary);
	const dishes = (row: CourseText) => dishesInCourse(find, dictionary, row).sort();
	assert.deepEqual(dishes(BIRDS[1]), ["karaage", "salad", "yakitori"]);
	assert.deepEqual(dishes(BIRDS[2]), []);
	// 下位の料理（つくね）が書かれているコースは、上位の料理（焼き鳥）を選んだお客様にも先に出る
	assert.deepEqual(dishes(course("つくね食べ比べコース")), ["tsukune", "yakitori"]);
	assert.deepEqual(dishes(course("会", "自家製とりだんご、雑炊")), ["tsukune", "yakitori"]);
	assert.deepEqual(dishes(course("唐揚げ抜きコース", "唐揚げなし。サラダ、うどん")), ["salad", "udon"]);
});

test("選択式・抜き・別料金・「＃」の後の語・品目名・コース名だけの記載 (番号 90〜95)", () => {
	const courses = [
		...BIRDS,
		course("旬の魚コース", "旬の魚、サラダ"),
		course("選べる主菜コース", "サラダ、選べる主菜（焼き鳥または唐揚げ）"),
		course("とりだんごの会", "自家製とりだんご、雑炊"),
		course("唐揚げ抜きコース", "唐揚げなし。サラダ、うどん"),
		course("すし中心", "寿司。焼き鳥は別料金で追加できます"),
		course("宴会 ＃タグ", "刺身、天ぷら ＃焼き鳥 ＃唐揚げ"),
		course("焼鳥盛り合わせコース", "ねぎま、皮、せせり"),
	];
	const items = [item("自家製とりだんご", "tsukune"), item("焼き鳥", "yakitori")];
	const found = blocks("鳥の店", courses, "yakitori", { items });
	assert.deepEqual(found, [
		{
			kind: "dish",
			itemName: null,
			courses: [
				"焼鳥盛り合わせコース: 焼鳥盛り合わせコース",
				"大人の宴会コース: 焼き鳥2本",
				"鳥づくしコース: 焼き鳥5本",
				"選べる主菜コース: 選べる主菜（焼き鳥または唐揚げ）",
			],
		},
		{ kind: "menu_item", itemName: "自家製とりだんご", courses: ["とりだんごの会: 自家製とりだんご"] },
		{
			kind: "other",
			itemName: null,
			courses: ["おまかせコース", "飲み放題 120分", "旬の魚コース", "唐揚げ抜きコース", "すし中心", "宴会 ＃タグ"],
		},
	]);
	assert.equal(found.flatMap((block) => block.courses).length, courses.length);
	// どの料理を選んでも、表示されるコースの件数は同じ (番号 158)
	for (const dish of Object.keys(WORDS))
		assert.equal(blocks("鳥の店", courses, dish, { items }).flatMap((block) => block.courses).length, courses.length);
});

test("記載のあるコースが 1 件も無い場合は、全件を 1 つの区分で、店舗の順に出す (番号 98・99・329)", () => {
	const courses = [
		course("季節の会席", "先付、椀物、焼き物、食事"),
		course("おまかせ 8 品"),
		course("飲み放題 120 分"),
	];
	assert.deepEqual(blocks("記載なしの店", courses, "yakitori"), [
		{ kind: "all", itemName: null, courses: ["季節の会席", "おまかせ 8 品", "飲み放題 120 分"] },
	]);
	assert.deepEqual(blocks("記載なしの店", [], "yakitori"), []);
});

test("取り込んだコースは、説明文があれば表記の違いも含めて一致する。名前だけのコースも残る (番号 101・102)", () => {
	const courses = [
		course("【飲放題付】宴会プラン", "■料理：から揚げ／ポテト\n■飲み放題 120 分"),
		course("スペシャルプラン"),
	];
	assert.deepEqual(blocks("海の店", courses, "karaage"), [
		{ kind: "dish", itemName: null, courses: ["【飲放題付】宴会プラン: ■料理：から揚げ／ポテト"] },
		{ kind: "other", itemName: null, courses: ["スペシャルプラン"] },
	]);
});

test("1 名で焼き鳥: 誤って先に出るコースは無く、記載の無い「おまかせ串」は「そのほか」に残る (番号 161〜164)", () => {
	const courses = [
		course("大人の宴会コース", "もつ鍋、焼き鳥2本、〆の雑炊"),
		course("鳥づくしコース", "焼き鳥5本、唐揚げ、サラダ"),
		course("飲み放題 120分", "ビール"),
		course("串コース", "ももねぎま皮つくね"),
		course("おまかせ串 10 本", "その日の仕入れの鶏を炭火で焼きます"),
		course("焼鳥盛り合わせコース", "ねぎま、皮、せせり"),
		course("選べる主菜コース", "サラダ、選べる主菜（焼き鳥または唐揚げ）"),
		course("唐揚げ抜きコース", "唐揚げなし。サラダ、うどん"),
		course("すし中心", "寿司。焼き鳥は別料金で追加できます"),
		course("サラダ会", "サラダ、別料金の焼き鳥"),
		course("つくね食べ比べコース"),
	];
	const problems = { 鳥づくしコース: { kind: "min_party", minParty: 2 } as const };
	const names = (rows: readonly string[]) => rows.map((row) => row.split(":")[0]);
	const [dish, other] = blocks("反例の店", courses, "yakitori", { problems });
	assert.deepEqual(
		names(dish.courses).sort(),
		[
			"つくね食べ比べコース",
			"串コース",
			"大人の宴会コース",
			"焼鳥盛り合わせコース",
			"選べる主菜コース",
			"鳥づくしコース",
		].sort(),
	);
	assert.equal(names(dish.courses).at(-1), "鳥づくしコース");
	assert.deepEqual(names(other.courses), [
		"飲み放題 120分",
		"おまかせ串 10 本",
		"唐揚げ抜きコース",
		"すし中心",
		"サラダ会",
	]);
	assert.deepEqual(names(blocks("反例の店", courses, "karaage")[0].courses), ["鳥づくしコース", "選べる主菜コース"]);
	allHit("yakitori", "その日の仕入れの焼き鳥を炭火で焼きます");
});

test("別料金の「＋2000円で」に続く料理では一致しない (番号 160)", () => {
	noHit("cake", "サラダ、寿司、単品＋2000円でホールケーキをご用意");
});

test("書いてあれば一致する: かな 2 文字の料理名、「#」の次の行、「おもてなし」「骨なし」 (番号 234〜238)", () => {
	allHit("pizza", "ピザ食べ放題コース", "本格ピザ", "PIZZA 2種", "Pizza party", "マルゲリータ ピザ");
	allHit("soba", "先付、天ぷら、締めのそば", "そばと天ぷらの会");
	allHit("sushi", "にぎりすし8貫", "握り寿司");
	allHit(
		"yakitori",
		"#女子会におすすめ\n焼き鳥5本\nサラダ",
		"大満足のおもてなし焼き鳥コース",
		"焼き鳥5本（+500円で2本追加）",
	);
	allHit("karaage", "骨なし唐揚げ");
});

test("出さない意味・別料金の文では一致しない。ほかの項目についての「別途」では除かない (番号 239・240)", () => {
	noHit(
		"yakitori",
		"こちらのコースに焼き鳥は付きません",
		"焼き鳥はご提供しておりません",
		"焼き鳥を除いた鶏料理",
		"焼き鳥コースとの併用不可",
		"焼き鳥以外の鶏料理",
		"焼き鳥なし",
		"焼き鳥抜きも可",
		"+800円で焼き鳥2本",
		"+1,000円で焼き鳥2本",
		"別料金の焼き鳥",
		"焼き鳥（別料金）",
		"焼き鳥（塩）は付きません",
	);
	allHit(
		"yakitori",
		"焼き鳥コース（延長は別途料金）",
		"焼き鳥8本※ドリンクは別料金",
		"飲み放題（+1,000円で延長可）焼き鳥5本",
		"焼き鳥定食",
	);
});

test("出さない意味の語は、丁寧な形・否定の形のどちらでも一致させない (番号 239)", () => {
	for (const text of [
		"焼き鳥は含まれておりません",
		"焼き鳥は含まれていません",
		"焼き鳥は含まれません",
		"焼き鳥は含まれない",
		"焼き鳥は含まれず",
		"焼き鳥は含んでおりません",
		"焼き鳥は含んでいません",
		"焼き鳥は含みません",
		"焼き鳥は付いておりません",
		"焼き鳥は付いていません",
		"焼き鳥はついていない",
		"焼き鳥は付きません",
		"焼き鳥はお付けしておりません",
		"焼き鳥はお付けできません",
		"焼き鳥は入っておりません",
		"焼き鳥は入っていません",
		"焼き鳥は入りません",
		"焼き鳥は入らない",
		"焼き鳥はご提供できません",
		"焼き鳥の提供はいたしておりません",
		"焼き鳥はご用意していない",
	])
		noHit("yakitori", text);
	allHit("yakitori", "焼き鳥が付きます", "焼き鳥も入っています", "焼き鳥を含む 8 品", "焼き鳥を5本ずつご用意します");
});

test("コースの料金に含まれない料理では一致しない。追加料金の無い料理は一致する (番号 239・240)", () => {
	noHit(
		"yakitori",
		"焼き鳥は有料です",
		"焼き鳥（有料）",
		"有料で焼き鳥を追加",
		"焼き鳥は追加料金がかかります",
		"焼き鳥（追加料金 500円）",
		"焼き鳥は+500円",
		"追加料金で焼き鳥5本",
		"焼き鳥は別注文です",
		"焼き鳥は別注文でお願いします",
		"別注文の焼き鳥",
	);
	allHit(
		"yakitori",
		"焼き鳥（追加料金なし）",
		"焼き鳥は追加料金なしで食べ放題",
		"追加料金なしで焼き鳥5本",
		"焼き鳥の追加料金はいただきません",
		"有料個室で焼き鳥コース",
		"焼き鳥5本（ドリンクは有料）",
	);
});

test("品切れ・終了した料理では一致しない。なくなった場合の断り書きと、終わりの時刻では除かない (番号 239・240)", () => {
	noHit(
		"yakitori",
		"焼き鳥は品切れです",
		"焼き鳥（品切れ中）",
		"焼き鳥は売り切れました",
		"焼き鳥は品切れとなりました",
		"焼き鳥は終了しました",
		"焼き鳥は終了いたしました",
		"焼き鳥の提供は終了しております",
		"焼き鳥（販売終了）",
	);
	allHit(
		"yakitori",
		"焼き鳥は品切れの場合があります",
		"焼き鳥（品切れの際は唐揚げに変更）",
		"焼き鳥は品切れ次第終了",
		"焼き鳥は売り切れる場合があります",
		"焼き鳥は品切れになる場合があります",
		"焼き鳥がなくなった場合は別料金の串をご案内します",
		"焼き鳥はなくなり次第提供終了",
		"焼き鳥食べ放題 22時終了",
		"焼き鳥コースは90分で終了します",
	);
});

test("料理ではない項目についての「有料」「ありません」では除かない。料理についての記載では除く (番号 240)", () => {
	allHit(
		"yakitori",
		"焼き鳥コース 有料駐車場あり",
		"焼き鳥食べ放題 ドリンク有料",
		"焼き鳥コース 飲み放題は有料",
		"焼き鳥コース飲み放題は有料",
		"飲み放題は有料 焼き鳥コース",
		"有料の個室で焼き鳥コース",
		"有料のテラス席で焼き鳥コース",
		"焼き鳥コースはドリンクが別料金です",
		"焼き鳥5本 飲み放題は別料金で追加できます",
		"焼き鳥コース 駐車場はありません",
		"焼き鳥コース 個室はございません",
		"焼き鳥コース 延長は別途料金",
		"焼き鳥コース 別途サービス料10%",
		"焼き鳥コース カウンター席は別料金",
		"焼き鳥コース 土日祝を除く",
		"焼き鳥コース 月曜日はお休みです",
		"焼き鳥コース クーポン対象外",
		"焼き鳥コース クーポンはご利用不可",
		"焼き鳥コース 日曜日は提供しておりません",
		"ドリンク別料金 焼き鳥5本",
	);
	noHit(
		"yakitori",
		"焼き鳥とドリンクは有料",
		"焼き鳥・ドリンクは別料金",
		"焼き鳥は有料 駐車場あり",
		"焼き鳥 有料",
		"焼き鳥は飲み放題に含まれません",
		"焼き鳥は飲み放題の対象外です",
		"焼き鳥は飲み放題対象外",
		"焼き鳥付き飲み放題は終了しました",
		"焼き鳥飲み放題は終了しました",
		"焼き鳥コース 飲み放題と焼き鳥は有料",
		"有料の焼き鳥",
		"有料で特製の焼き鳥",
	);
});

test("追加料金が無いことの記載は、含まれる意味とする (番号 240)", () => {
	for (const text of [
		"追加料金は一切かかりません",
		"追加料金はかかりません",
		"追加料金を頂戴しません",
		"追加料金は頂戴しておりません",
		"追加料金はいただいておりません",
		"追加料金はありません",
		"追加料金は不要です",
		"追加料金ゼロ",
		"追加料金0円",
		"有料ではありません",
	])
		allHit("yakitori", `焼き鳥は${text}`, `焼き鳥（${text}）`, `焼き鳥コース ${text}`, `${text} 焼き鳥コース`);
	allHit("yakitori", "追加料金ゼロで焼き鳥食べ放題", "別料金なしで焼き鳥5本");
	noHit("yakitori", "焼き鳥は追加料金500円", "焼き鳥は追加料金をいただきます", "焼き鳥は有料のため付きません");
});

test("いつも売り切れるほど人気であることの記載では除かない (番号 239・240)", () => {
	allHit(
		"yakitori",
		"焼き鳥（売り切れ御免）",
		"焼き鳥5本 売切御免",
		"売り切れ御免の焼き鳥",
		"焼き鳥は毎日完売する人気メニュー",
		"毎日完売する人気メニューの焼き鳥",
		"焼き鳥は品切れ知らず",
		"焼き鳥は連日売り切れる人気です",
		"焼き鳥は売り切れる場合は別料金の串をご案内します",
		"焼き鳥は完売した場合は販売を終了します",
	);
	noHit("yakitori", "焼き鳥は完売", "焼き鳥は完売しました", "焼き鳥 売り切れ", "品切れ中の焼き鳥");
});

test("販売・注文・選択ができないこと、対象外・休止・単品だけの注文であることの記載では一致しない (番号 239)", () => {
	for (const text of [
		"販売しておりません",
		"販売していない",
		"扱っておりません",
		"取り扱っていません",
		"取り扱いはありません",
		"取り扱いなし",
		"やっておりません",
		"提供を見合わせています",
		"準備中です",
		"ご注文いただけません",
		"ご注文はお受けできません",
		"お選びいただけません",
		"お選びになれません",
		"選べません",
		"お召し上がりいただけません",
		"ご提供いたしかねます",
		"ご用意できかねます",
		"対象外です",
		"休止中",
		"休止中です",
		"提供を休止しています",
		"販売を中止しております",
		"お休みです",
		"お休み中",
		"お休みしています",
		"付属しません",
		"付属していません",
		"単品注文となります",
		"単品でご注文ください",
		"単品のみ",
		"終了",
		"終了です",
		"本日分終了",
	])
		noHit("yakitori", `焼き鳥は${text}`, `焼き鳥（塩）は${text}`);
	noHit("yakitori", "焼き鳥（終了）", "焼き鳥 終了", "焼き鳥コース 休止中", "焼き鳥は今季の提供を休止");
	allHit(
		"yakitori",
		"焼き鳥をご注文いただけます",
		"焼き鳥をお選びいただけます",
		"焼き鳥コース 単品注文も可",
		"焼き鳥コースは単品より500円お得",
		"焼き鳥コースは22時に終了",
		"焼き鳥コースは終了後にデザートをお出しします",
		"お休みの日に焼き鳥コース",
	);
});

test("提供しないこと、別会計・別売り・追加の注文、持ち込み、店の種類の記載では一致しない (番号 239・240)", () => {
	for (const text of [
		"は出しておりません",
		"は出していません",
		"は出しません",
		"は出せません",
		"は出ません",
		"（塩）は出ません",
		"はコース外となります",
		"はコース外です",
		"（コース外）",
		" コース外",
		"は別会計となります",
		"（別会計）",
		"は別売りです",
		"（別売）",
		" +300円",
		"（塩）+300円",
		"5本 +300円",
		"は＋￥300",
		"はプラス300円",
		"はプラス300円でご提供",
		" プラス300円",
		"追加 1本180円",
		"の追加は1本180円",
		"は追加で1本180円",
		"追加可",
		"は欠品中です",
		"は欠品しております",
		"（欠品）",
		"はご好評につき終了",
		"は仕入れの都合により終了",
		"のお持ち込みOK",
		"持込可",
		" 持ち込みOK",
		"5本追加で900円",
		"は1本180円で追加",
		"は別払いです",
		"は別オーダーです",
		"は別メニューです",
		"は単品メニューです",
		"は予定しておりません",
		"はなくなりました",
		"は在庫切れです",
		"は他の料理とは別料金",
		"は土日で売り切れました",
		"は使用しておりません",
		"は使っておりません",
		"不使用",
		"は在庫がない",
		"は当コースにはない",
		"は今はない",
		"店直営",
		"屋の海鮮コース",
		"専門店の海鮮コース",
	])
		noHit("yakitori", `焼き鳥${text}`);
	noHit(
		"yakitori",
		"別売りの焼き鳥",
		"別会計で焼き鳥",
		"欠品中の焼き鳥",
		"プラス300円で焼き鳥",
		"追加の焼き鳥は1本180円",
		"お持ち込みの焼き鳥",
	);
	noHit("cake", "ケーキのお持ち込みOK");
	noHit("sashimi", "生もの（刺身）は使用しておりません");
	allHit(
		"yakitori",
		"焼き鳥コース 外国語メニューあり",
		"焼き鳥コース 別会計可",
		"焼き鳥コース 飲み物は別会計",
		"焼き鳥コース ドリンク別売り",
		"焼き鳥コース 飲み物の持ち込み可",
		"焼き鳥コース 持ち込み不可",
		"焼き鳥コース 個別払い可",
		"焼き鳥コース お子様別メニューあり",
		"焼き鳥コース 単品メニューの注文も可",
		"焼き鳥コース 特別売り出し中",
		"焼き鳥は残り少なくなっています",
		"焼き鳥コース +500円で飲み放題",
		"焼き鳥5本 +500円で2本追加",
		"焼き鳥を追加した特別コース",
		"焼き鳥 店内で焼き上げます",
		"焼き鳥5本 欠品の場合は唐揚げに変更",
		"焼き鳥専門店の焼き鳥5本",
		"焼き鳥 煙が出ない席で",
	);
});

test("部位・種類の選択、予約・人数・併用・日の条件、ほかの料理についての「不可」「別料金」では除かない (番号 240)", () => {
	allHit(
		"yakitori",
		"焼き鳥の部位は選べません",
		"焼き鳥の種類はお選びいただけません",
		"焼き鳥 部位は選べません",
		"焼き鳥 塩・タレはお選びいただけません",
		"焼き鳥5本 串の種類は選択できません",
		"焼き鳥の味付けはお選びになれません",
		"焼き鳥コースの内容は選べません",
		"焼き鳥の本数は選べません",
		"焼き鳥コース 部位の指定不可",
		"焼き鳥（部位は選べません）",
		"焼き鳥コース 当日予約不可",
		"焼き鳥コース 当日のご予約不可",
		"焼き鳥コース ネット予約不可",
		"焼き鳥コース 予約の変更不可",
		"焼き鳥コース 内容の変更不可",
		"焼き鳥コース 返金不可",
		"焼き鳥コース 席の指定不可",
		"焼き鳥コース クレジットカード不可",
		"焼き鳥コース 小学生以下不可",
		"焼き鳥コース 21時以降は不可",
		"焼き鳥コース お一人様不可",
		"焼き鳥コース 1名様不可",
		"焼き鳥コース 1名様でのご利用不可",
		"焼き鳥コース 他のクーポンとの併用不可",
		"焼き鳥コース 他コースとの併用不可",
		"焼き鳥コース 割引との併用不可",
		"焼き鳥コース 金曜・土曜・祝前日を除く",
		"焼き鳥コース 金・土・祝前日を除く",
		"焼き鳥コース 金・土・日を除く",
		"焼き鳥コース 12/31〜1/3を除く",
		"焼き鳥コース 1月1日〜3日を除く",
		"焼き鳥コース（金曜・土曜・祝前日を除く）",
		"焼き鳥コース デザートは付きません",
		"焼き鳥コース 〆のラーメンは別料金",
		"焼き鳥コース ラーメンは別料金",
		"焼き鳥コース ラーメン別料金",
		"焼き鳥（ラーメンは別料金）",
		"ラーメンは別料金 焼き鳥5本",
		"焼き鳥5本 おかわりは有料",
		"焼き鳥5本（おかわり不可）",
		"焼き鳥コース ライスのおかわりは有料",
		"焼き鳥は臭みがない地鶏を使用",
		"焼き鳥は添加物を使用しておりません",
		"焼き鳥は添加物を含みません",
		"【飲み放題別途】焼き鳥コース",
		"焼き鳥コース【飲み放題別途】",
	);
	// 述語の主語に、選んだ料理が含まれる場合は除く
	noHit(
		"yakitori",
		"焼き鳥は選べません",
		"【別料金】焼き鳥5本",
		"焼き鳥・デザートは付きません",
		"焼き鳥と〆のラーメンは別料金",
		"焼き鳥コース ラーメンと焼き鳥は別料金",
		"焼き鳥 本日は品切れ",
		"焼き鳥（本日は品切れ）",
		"焼き鳥 定食は品切れ",
		"焼き鳥（ラーメンは別料金）は付きません",
		"ラーメンは別料金 有料の焼き鳥",
		"焼き鳥コースとの併用不可",
		"おかわりの焼き鳥は有料",
	);
});

test("別の料理の名前の一部では一致せず、後ろの料理で一致する (番号 241・242)", () => {
	noHit("nabe", "鍋焼きうどん", "土鍋ご飯");
	noHit("ramen", "ラーメンサラダ");
	noHit("tempura", "天ぷらうどん");
	allHit("udon", "鍋焼きうどん", "天ぷらうどん");
	allHit("salad", "ラーメンサラダ");
	allHit("nabe", "もつ鍋", "寄せ鍋と雑炊");
});

test("送り仮名の無い表記が辞書にあっても、長い表記の後ろの語で判定する", () => {
	noHit("karaage", "唐揚げ抜きコース", "唐揚げなし", "唐揚げは付きません", "唐揚げサラダ");
	allHit("karaage", "鶏の唐揚5個", "唐揚げ5個", "唐揚げ定食");
	allHit("salad", "唐揚げサラダ");
});

test("分かっている限界: 区切りの無い併記は一致せず、読点をまたぐ「付きません」は前の料理を除かない (番号 243・244)", () => {
	noHit("pizza", "マルゲリータピザ");
	noHit("sushi", "寿司天ぷら盛り合わせ");
	allHit("yakitori", "焼き鳥、唐揚げは付きません");
});

test("「の代わりに」の前の料理は、出さない料理とする (番号 324・325)", () => {
	noHit("yakitori", "焼き鳥の代わりに串カツ", "焼き鳥（5本）の代わりにサラダ", "焼き鳥に代えて串カツ");
	allHit("yakitori", "焼き鳥5本、サラダの代わりに枝豆", "唐揚げの代わりに焼き鳥");
	noHit("karaage", "唐揚げの代わりに焼き鳥");
});

test("店舗の名前は料理の記載とみなさない。料理名と同じ名前・料理名の一部である名前は除かない (番号 166・246・247・341・342)", () => {
	const kindOf = (storeName: string, row: CourseText) => blocks(storeName, [row], "yakitori")[0].kind;
	assert.equal(kindOf("焼き鳥太郎", course("焼き鳥太郎の海鮮コース", "刺身、天ぷら")), "all");
	assert.equal(kindOf("焼き鳥次郎", course("焼き鳥次郎の春コース", "刺身、天ぷら")), "all");
	assert.equal(kindOf("焼き鳥とり吉", course("焼き鳥とり吉の宴会", "刺身、サラダ")), "all");
	assert.equal(kindOf("焼き鳥", course("おまかせ", "焼き鳥10本、鶏スープ")), "dish");
	assert.equal(kindOf("鳥", course("焼き鳥コース", "サラダ")), "dish");
	assert.equal(kindOf("鳥", course("宴会", "焼き鳥5本、サラダ")), "dish");
	assert.equal(kindOf("とり", course("宴会", "やきとり5本、サラダ")), "dish");
	assert.equal(kindOf("", course("宴会", "焼き鳥5本")), "dish");
});

test("店舗の名前は、空白・全角と半角・大文字と小文字が違っていても、料理の記載とみなさない (番号 166・246)", () => {
	const kindOf = (storeName: string, name: string) =>
		blocks(storeName, [course(name, "刺身、サラダ")], "yakitori")[0].kind;
	for (const written of ["焼き鳥太郎", "焼き鳥 太郎", "焼き鳥　太郎"]) {
		assert.equal(kindOf("焼き鳥太郎", `${written}の春コース`), "all", written);
		assert.equal(kindOf("焼き鳥　太郎", `${written}の春コース`), "all", written);
	}
	assert.equal(kindOf("焼き鳥 Bar ジャンボ", "焼き鳥ｂａｒ ｼﾞｬﾝﾎﾞの春コース"), "all");
	// 文章は、店舗が書いたまま返す
	assert.deepEqual(blocks("焼き鳥太郎", [course("会", "焼き鳥 太郎の　焼き鳥　５本")], "yakitori")[0].courses, [
		"会: の　焼き鳥　５本",
	]);
});

test("「静かに」「華やかに」は、かにの記載とみなさない", () => {
	noHit("crab", "静かに過ごす会", "旬を豊かに味わう", "華やかに彩る前菜", "にぎやかに乾杯");
	for (const word of [
		"まろ",
		"ゆる",
		"しな",
		"ささ",
		"きらび",
		"つや",
		"冷や",
		"細",
		"緩",
		"晴れ",
		"おだ",
		"しめ",
		"あで",
	])
		noHit("crab", `${word}やかに仕上げる`, `味わいも${word}やかに`);
	noHit("crab", "ほのかに香る", "厳かに祝う", "遥かに望む海", "はるかに望む海", "微かに香る", "仄かに香る");
	allHit("crab", "かに", "かにとえび", "えびやかに", "ずわい蟹", "北海道産かに", "鮭やかに", "新鮮かに");
});

test("品目名は 2 文字以上だけを使い、品目名だけで一致したコースの見出しは品目名とする (番号 248・249)", () => {
	const items = [item("皮", "yakitori"), item("せせり", "yakitori")];
	const courses = [
		course("点心コース", "皮から手作りの水餃子"),
		course("部位の会", "せせり、砂肝"),
		course("希少部位の会", "ぼんじり、砂肝"),
		course("鳥コース", "焼き鳥5本、サラダ"),
		course("北京ダックの会", "北京ダックの皮、水餃子"),
	];
	assert.deepEqual(
		blocks("照合の店", courses, "yakitori", { items }).map(({ kind, itemName, courses: names }) => [
			kind,
			itemName,
			names.length,
		]),
		[
			["dish", null, 1],
			["menu_item", "せせり", 1],
			["other", null, 3],
		],
	);
});
