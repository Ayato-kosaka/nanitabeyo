/**
 * #2194 開発環境の顧客 400 人。名前はすべて架空、電話は割り当ての無い番号帯（080-0000-…）、メールは example.com だけ。
 */
import type { ReservationDetails } from "@shared/domain/ledger/commands";
import { addDays } from "@shared/domain/serviceDate";
import { randomOf, seedId } from "./ids";

export const GUEST_COUNT = 400;

export type SeedGuest = {
	id: string;
	name: string;
	nameKana: string;
	company: string | null;
	phoneE164: string | null;
	email: string | null;
	birthday: string | null;
	allergies: string[];
	preferences: string | null;
	note: string | null;
	tags: string[];
	isVip: boolean;
	isBlocked: boolean;
	blockedReason: string | null;
	marketingOptIn: boolean;
	language: string;
	/** よく行く店と、来る頻度の重み */
	home: "izakaya" | "bistro" | "hall";
	weight: number;
	/** 使い始める前の来店の数 */
	importedVisits: number;
	/** この人と同じ人かもしれない、別に登録された行 */
	isDuplicate: boolean;
	/** はじめての予約で登録された日。省くと、使い始めたときからいる */
	registeredOn?: string;
};

const FAMILY = [
	["佐藤", "サトウ"],
	["鈴木", "スズキ"],
	["伊藤", "イトウ"],
	["渡辺", "ワタナベ"],
	["山本", "ヤマモト"],
	["中村", "ナカムラ"],
	["加藤", "カトウ"],
	["吉田", "ヨシダ"],
	["山田", "ヤマダ"],
	["佐々木", "ササキ"],
	["山口", "ヤマグチ"],
	["松本", "マツモト"],
	["井上", "イノウエ"],
	["木村", "キムラ"],
	["林", "ハヤシ"],
	["斎藤", "サイトウ"],
	["清水", "シミズ"],
	["山崎", "ヤマザキ"],
	["森", "モリ"],
	["池田", "イケダ"],
	["橋本", "ハシモト"],
	["阿部", "アベ"],
	["石川", "イシカワ"],
	["山下", "ヤマシタ"],
	["中島", "ナカジマ"],
	["石井", "イシイ"],
	["小川", "オガワ"],
	["前田", "マエダ"],
	["岡田", "オカダ"],
	["長谷川", "ハセガワ"],
	["藤田", "フジタ"],
	["後藤", "ゴトウ"],
	["近藤", "コンドウ"],
	["青木", "アオキ"],
	["坂本", "サカモト"],
] as const;
const GIVEN = [
	["陽子", "ヨウコ"],
	["健一", "ケンイチ"],
	["美咲", "ミサキ"],
	["大輔", "ダイスケ"],
	["直樹", "ナオキ"],
	["彩香", "アヤカ"],
	["翔太", "ショウタ"],
	["由美", "ユミ"],
	["拓也", "タクヤ"],
	["恵子", "ケイコ"],
	["蓮", "レン"],
	["さくら", "サクラ"],
	["浩二", "コウジ"],
	["真由美", "マユミ"],
	["亮", "リョウ"],
	["千尋", "チヒロ"],
	["優", "ユウ"],
	["隆史", "タカシ"],
	["奈々", "ナナ"],
	["修", "オサム"],
] as const;
const VISITORS = [
	["Olivia Bennett", "en"],
	["Lucas Moreau", "en"],
	["Hannah Fischer", "en"],
	["陳 怡君", "zh-TW"],
	["김 서연", "ko"],
	["Sofía Ramírez", "es"],
	["Daniel Okafor", "en"],
	["林 志豪", "zh-TW"],
	["박 지훈", "ko"],
	["Chloe Anderson", "en"],
] as const;
const COMPANIES = [
	"みなと商事株式会社",
	"株式会社アオゾラ設計",
	"北見本印刷",
	"有限会社ミホン電工",
	"ミホン大学 同窓会",
];
const ALLERGIES = [["えび", "かに"], ["そば"], ["卵"], ["乳"], ["小麦"], ["落花生"], ["ナッツ"], ["いくら"]];
const NOTES = [
	"入口に近い静かな席を好まれます",
	"領収書は会社名で。但し書きは「飲食代」",
	"お酒は召し上がりません。お茶を先にお出しする",
	"お子さまが 2 人。小上がりを使われることが多い",
	"前に焼き加減で指摘あり。よく焼きで",
	"駐車場の案内が要ります",
];
const PREFERENCES = [
	"窓側の席",
	"カウンターの端",
	"辛口の日本酒",
	"禁煙の席",
	"掘りごたつの席",
	"赤ワイン。重めが好み",
];

const oneOf = <T>(items: readonly T[], random: () => number): T => items[Math.floor(random() * items.length)];
const pad = (value: number) => String(value).padStart(2, "0");

/** 団体の幹事 */
export const banquetGuest = (random: () => number): Partial<ReservationDetails> & { guestName: string } => ({
	guestName: `${oneOf(COMPANIES, random)} 幹事 ${oneOf(FAMILY, random)[0]}`,
});

function createGuests(): SeedGuest[] {
	const names = new Set<string>();
	const guests = Array.from({ length: GUEST_COUNT }, (_, index): SeedGuest => {
		const random = randomOf(`guest:${index}`);
		const visitor = index % 40 === 39 ? VISITORS[(index - 39) / 40] : null;
		let [name, nameKana] = [visitor?.[0] ?? "", ""];
		while (!name || names.has(name)) {
			const [family, given] = [oneOf(FAMILY, random), oneOf(GIVEN, random)];
			[name, nameKana] = [`${family[0]} ${given[0]}`, `${family[1]} ${given[1]}`];
		}
		names.add(name);
		const isBlocked = index === 57;
		const isVip = index % 23 === 5;
		const hasNote = isVip || random() < 0.18;
		return {
			id: seedId(`guest:${index}`),
			name,
			nameKana,
			company: random() < 0.12 ? oneOf(COMPANIES, random) : null,
			phoneE164: random() < 0.93 ? `+8180000${String(20000 + index * 7).slice(-5)}` : null,
			email: random() < 0.6 ? `guest${pad(index)}@example.com` : null,
			birthday:
				random() < 0.22
					? `19${60 + Math.floor(random() * 40)}-${pad(1 + Math.floor(random() * 12))}-${pad(1 + Math.floor(random() * 28))}`
					: null,
			allergies: random() < 0.13 ? [...oneOf(ALLERGIES, random)] : [],
			preferences: hasNote && random() < 0.6 ? oneOf(PREFERENCES, random) : null,
			note: hasNote ? oneOf(NOTES, random) : null,
			tags: isVip ? ["お得意様"] : random() < 0.08 ? [oneOf(["法人", "近所", "ワイン会", "子ども連れ"], random)] : [],
			isVip,
			isBlocked,
			blockedReason: isBlocked ? "連絡なしの来店なしが 3 回続いたため" : null,
			marketingOptIn: random() < 0.35,
			language: visitor?.[1] ?? "ja",
			home: (["izakaya", "izakaya", "bistro", "hall"] as const)[index % 4],
			// 常連はよく来る。1 回きりの人が半分ほど
			weight: isBlocked ? 0 : isVip ? 14 : random() < 0.5 ? 0.6 : 1 + random() * 3,
			importedVisits: isVip ? 6 + Math.floor(random() * 30) : random() < 0.3 ? 1 + Math.floor(random() * 5) : 0,
			isDuplicate: false,
		};
	});
	// 電話を替えて 2 回登録された人。「同じ人かもしれない」の統合を試すため
	for (const index of [120, 121, 122]) {
		const original = guests[index - 100];
		Object.assign(guests[index], {
			name: original.name.replace(" ", ""),
			nameKana: original.nameKana,
			email: original.email,
			weight: 0.4,
			isDuplicate: true,
		});
	}
	return guests;
}
export const GUESTS: readonly SeedGuest[] = createGuests();

/** 同じ人が同じ店に来る、最も短い間隔（日）。これが無いと、常連が 1 日おきに来る */
const SHORTEST_GAP = 6;

export type GuestBook = {
	/** 顧客の一覧から 1 人。同じ店には、間隔を空けてから来る */
	pick: (
		shop: SeedGuest["home"],
		serviceDate: string,
		random: () => number,
	) => Partial<ReservationDetails> & { guestName: string };
	/** はじめての客。この予約で顧客として登録される */
	newcomer: (
		shop: SeedGuest["home"],
		serviceDate: string,
		random: () => number,
	) => Partial<ReservationDetails> & { guestName: string };
	/** newcomer で登録された人 */
	newcomers: readonly SeedGuest[];
	/** 一覧にいない客。名前だけ */
	passerBy: (random: () => number) => Partial<ReservationDetails> & { guestName: string };
};

export function openGuestBook(): GuestBook {
	const lastOn = new Map<string, string>();
	const newcomers: SeedGuest[] = [];
	const weightOf = (guest: SeedGuest, shop: SeedGuest["home"]) => guest.weight * (guest.home === shop ? 6 : 1);
	const detailsOf = (guest: SeedGuest) => ({
		guestId: guest.id,
		guestName: guest.name,
		guestPhoneE164: guest.phoneE164,
		guestEmail: guest.email,
		guestLanguage: guest.language,
		allergies: guest.allergies,
		tags: guest.isVip ? ["お得意様"] : [],
	});
	return {
		newcomers,
		pick(shop, serviceDate, random) {
			const recent = addDays(serviceDate, -SHORTEST_GAP);
			const free = GUESTS.filter(
				(guest) => guest.weight > 0 && (lastOn.get(`${shop}:${guest.id}`) ?? "") <= recent,
			);
			let rest = random() * free.reduce((sum, guest) => sum + weightOf(guest, shop), 0);
			const guest = free.find((item) => (rest -= weightOf(item, shop)) < 0) ?? free[free.length - 1];
			lastOn.set(`${shop}:${guest.id}`, serviceDate);
			return detailsOf(guest);
		},
		newcomer(shop, serviceDate, random) {
			const index = newcomers.length;
			const [family, given] = [oneOf(FAMILY, random), oneOf(GIVEN, random)];
			const hasEmail = random() < 0.5;
			const guest: SeedGuest = {
				id: seedId(`guest:new:${index}`),
				name: `${family[0]} ${given[0]}`,
				nameKana: `${family[1]} ${given[1]}`,
				company: null,
				phoneE164: `+8180001${String(10000 + index).slice(-5)}`,
				email: hasEmail ? `new${index}@example.com` : null,
				birthday: null,
				allergies: [],
				preferences: null,
				note: null,
				tags: [],
				isVip: false,
				isBlocked: false,
				blockedReason: null,
				marketingOptIn: false,
				language: "ja",
				home: shop,
				weight: 0,
				importedVisits: 0,
				isDuplicate: false,
				registeredOn: serviceDate,
			};
			newcomers.push(guest);
			return detailsOf(guest);
		},
		passerBy: (random) => ({
			guestName: `${oneOf(FAMILY, random)[0]}${random() < 0.45 ? ` ${oneOf(GIVEN, random)[0]}` : ""}`,
			tags: [],
		}),
	};
}
