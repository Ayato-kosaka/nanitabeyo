import { ALLERGENS, OCCASIONS, type Allergen, type Occasion } from "@shared/domain/guestBooking";
import { defineMessages, type Translate } from "../../lib/i18n";

/** 品目と目的の名前。台帳に残る値は日本語のまま（shared/domain/guestBooking） */
export const wishMessages = defineMessages<Allergen | Occasion>(
	{
		shrimp: "えび",
		crab: "かに",
		walnut: "くるみ",
		wheat: "小麦",
		buckwheat: "そば",
		egg: "卵",
		milk: "乳",
		peanut: "落花生",
		birthday: "誕生日",
		anniversary: "記念日",
		business: "会食・接待",
		family: "家族の集まり",
	},
	{
		shrimp: "Shrimp",
		crab: "Crab",
		walnut: "Walnut",
		wheat: "Wheat",
		buckwheat: "Buckwheat",
		egg: "Egg",
		milk: "Milk",
		peanut: "Peanut",
		birthday: "Birthday",
		anniversary: "Anniversary",
		business: "Business",
		family: "Family gathering",
	},
	{
		"zh-Hant": {
			shrimp: "蝦",
			crab: "蟹",
			walnut: "核桃",
			wheat: "小麥",
			buckwheat: "蕎麥",
			egg: "蛋",
			milk: "奶",
			peanut: "花生",
			birthday: "生日",
			anniversary: "紀念日",
			business: "商務聚餐",
			family: "家庭聚會",
		},
		"zh-Hans": {
			shrimp: "虾",
			crab: "蟹",
			walnut: "核桃",
			wheat: "小麦",
			buckwheat: "荞麦",
			egg: "蛋",
			milk: "奶",
			peanut: "花生",
			birthday: "生日",
			anniversary: "纪念日",
			business: "商务聚餐",
			family: "家庭聚会",
		},
		ko: {
			shrimp: "새우",
			crab: "게",
			walnut: "호두",
			wheat: "밀",
			buckwheat: "메밀",
			egg: "달걀",
			milk: "우유",
			peanut: "땅콩",
			birthday: "생일",
			anniversary: "기념일",
			business: "비즈니스 식사",
			family: "가족 모임",
		},
	},
);

/** 台帳の日本語を、選んだときの言葉で見せ直す。客が自分で書いた品はそのまま */
export function wishText(value: string, t: Translate<Allergen | Occasion>): string {
	const known = Object.entries({ ...ALLERGENS, ...OCCASIONS }).find(([, text]) => text === value);
	return known ? t(known[0] as Allergen | Occasion) : value;
}
