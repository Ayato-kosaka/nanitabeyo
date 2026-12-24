/** 架空の献立と価格 */
export const MENU = [
	{
		id: "drink",
		name: "お飲み物",
		items: [
			["生ビール", 580],
			["ハイボール", 480],
			["レモンサワー", 480],
			["日本酒 一合", 780],
			["グラスワイン", 650],
			["ウーロン茶", 320],
			["ジンジャーエール", 350],
			["ノンアルコールビール", 450],
		],
	},
	{
		id: "starter",
		name: "前菜",
		items: [
			["枝豆", 380],
			["ポテトサラダ", 480],
			["冷やしトマト", 420],
			["だし巻き玉子", 580],
			["季節のおひたし", 450],
			["自家製ピクルス", 420],
		],
	},
	{
		id: "main",
		name: "主菜",
		items: [
			["刺身の盛り合わせ", 1680],
			["鶏の唐揚げ", 680],
			["銀だらの西京焼き", 1280],
			["牛すじの煮込み", 880],
			["季節の天ぷら", 1380],
			["豚の角煮", 980],
		],
	},
	{
		id: "rice",
		name: "お食事",
		items: [
			["土鍋ごはん", 980],
			["鮭茶漬け", 580],
			["手打ちそば", 780],
			["おにぎり", 280],
		],
	},
	{
		id: "dessert",
		name: "デザート",
		items: [
			["ほうじ茶プリン", 480],
			["バニラアイス", 380],
			["季節の果物", 580],
		],
	},
	{
		id: "course",
		name: "コース",
		items: [
			["おまかせコース", 5500],
			["季節のコース", 7800],
			["飲み放題 120分", 2200],
		],
	},
].map((group) => ({
	...group,
	items: group.items.map(([name, price], index) => ({ id: `${group.id}-${index + 1}`, name, price })),
}));

export const MENU_ITEMS = new Map(MENU.flatMap((group) => group.items.map((item) => [item.id, item])));

/** 架空のスタッフ。role は台帳の権限へ読み替えられる（表に無い役割は «見るだけ»） */
export const STAFF = [
	{ id: "1", name: "店長", role: "manager" },
	{ id: "2", name: "ホール担当A", role: "staff" },
	{ id: "3", name: "ホール担当B", role: "staff" },
	{ id: "4", name: "研修中のスタッフ", role: "trainee" },
];
