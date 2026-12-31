/**
 * #2280 投稿の募集（広告）と、投稿者の報酬の見本。
 *
 * 【設計】
 * - 募集・成果・精算・返金・報酬・振込の状態を、見本の 3 店舗と見本の投稿者だけで一通りそろえる。
 *   足りない状態があれば最後の確認（assertCoverage）で失敗し、登録の全体を取り消す。
 * - 精算・取り消し・振込は、API と同じ処理（SettlementsService・PayoutsService）に計算させ、日時だけを過去へ直す。
 *   金額をここに書くと、規則を変えたときに画面と合わなくなる。
 * - 成果は元の記録（表示・地図・予約・来店）で入れる。予約と来店は、台帳の予約に投稿を結び付ける。
 * - 見本の投稿は写真の実体を持たないので、処理中のまま置く。一般向けの画面は、処理の済んだ投稿だけを表示する。
 */
import { CAMPAIGN_TERMS_VERSION, REWARD_TERMS_VERSION } from "@shared/contracts/ads";
import { CAMPAIGN_STATUSES, type CampaignStatus, isPaidStatus } from "@shared/domain/ads/campaign";
import { REWARD_NOTICE } from "@shared/domain/ads/notice";
import { BURST, chargeOf, MAX_NEW_ACCOUNTS_PER_DAY } from "@shared/domain/ads/rewards";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { addDays, toInstant } from "@shared/domain/serviceDate";
import { Prisma } from "../../../shared/prisma/client";
import type { BusinessTransaction, Tx } from "../../../api/src/core/business";
import { AdsMoney } from "../../../api/src/v1/business/ads/ads-money";
import { PayoutsService } from "../../../api/src/v1/business/ads/payouts.service";
import type { RewardNoticesService } from "../../../api/src/v1/business/ads/reward-notices.service";
import { SettlementsService } from "../../../api/src/v1/business/ads/settlements.service";
import { isFromApp, outcomesOf } from "../../../api/src/v1/business/analytics/outcome-recorder";
import { DEVELOPMENT_ADS_RULE } from "../../../api/test/integration/support/ads-rule";
import { campaignIdOf, CREATORS, MEMBERS, postCategoryIdOf, randomOf, seedId } from "./ids";
import type { Shop } from "./shops";

const TIME_ZONE = "Asia/Tokyo";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const [owner] = MEMBERS;
/** 審査・精算をした運営者と、振込を承認した運営者。同じ人は、自分が精算した報酬の振込を承認できない */
const OPERATORS = { reviewer: seedId("user:operator:reviewer"), approver: seedId("user:operator:approver") };

const DISHES = {
	yakitori: "焼き鳥盛り合わせ",
	motsu: "もつ煮込み",
	sashimi: "刺身盛り合わせ",
	nabe: "鶏つくね鍋",
	karaage: "鶏の唐揚げ",
	steak: "ステーキ・フリット",
	pasta: "からすみのパスタ",
	brulee: "クレームブリュレ",
} as const;

type PlannedPost = {
	/** 投稿者の番号（ids.ts の CREATORS。1 から） */
	creator: number;
	dish: keyof typeof DISHES;
	/** 募集を始めてから、何日後に投稿したか */
	day: number;
	views: number;
	maps: number;
	/** 台帳の予約を、この比率で割り当てる。0 なら予約なし */
	bookings: number;
	/** 参加しなかった投稿。«PR» は表示し、報酬は付けない */
	unpaid?: "opted_out" | "unregistered";
};
type Plan = {
	key: string;
	status: CampaignStatus;
	title: string;
	message: string | null;
	budget: number;
	/** 両端の日を含む */
	from: string;
	to: string;
	note?: string;
	/** 精算を確定した日 */
	settledOn?: string;
	posts?: readonly PlannedPost[];
	/** 数えない成果（本人・店舗の関係者・同じ日の繰り返し・短時間の集中・新しい利用者の集中）を加える */
	hasInvalid?: boolean;
};
export type CampaignContext = {
	nowMs: number;
	today: string;
	/** 店舗ごとの台帳。予約と来店の成果は、ここから選ぶ */
	days: ReadonlyMap<Shop["key"], readonly LedgerState[]>;
};

const at = (date: string, hour = 0): Date => toInstant(date, hour * 60, TIME_ZONE);
/** `date` の月から `offset` か月ずらした月の、`day` 日 */
const inMonth = (date: string, offset: number, day: number): string => {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1 + offset, day)).toISOString().slice(0, 10);
};

/**
 * 振込の承認を待っている月。締めの済んだ前月とする。
 * 今月分の一覧は、月末の締めまで存在しないので作らない。今日が振込日を過ぎていれば、承認が遅れている状態になる。
 */
const payingMonth = (today: string): string => inMonth(today, -1, 1);

function plansOf(today: string): Readonly<Record<Shop["key"], readonly Plan[]>> {
	const next = payingMonth(today);
	const from = (offset: number) => addDays(today, offset);
	/** `offset` か月前の振込の対象になる、精算済みの募集。前月の下旬に終わり、14 日待って、12 日に確定した */
	const settled = (offset: number, days: number) => {
		const to = inMonth(next, -offset - 1, 27);
		return { status: "settled", from: addDays(to, 1 - days), to, settledOn: inMonth(next, -offset, 12) } as const;
	};
	return {
		izakaya: [
			{
				...settled(1, 21),
				key: "paid",
				title: "秋の新メニューの募集",
				message: "9月から提供している料理を、注文したときの写真か動画で投稿してください。",
				budget: 50_000,
				posts: [
					{ creator: 1, dish: "sashimi", day: 1, views: 210, maps: 14, bookings: 5 },
					{ creator: 2, dish: "motsu", day: 3, views: 160, maps: 12, bookings: 3 },
					{ creator: 5, dish: "yakitori", day: 4, views: 90, maps: 26, bookings: 0 },
				],
			},
			{
				...settled(0, 12),
				key: "settled",
				title: "鍋の季節の投稿募集",
				message: "鍋を注文したときの、取り分ける前の様子が分かる投稿を歓迎します。",
				budget: 30_000,
				posts: [
					{ creator: 1, dish: "nabe", day: 1, views: 180, maps: 12, bookings: 3 },
					{ creator: 2, dish: "yakitori", day: 1, views: 140, maps: 11, bookings: 2 },
					{ creator: 4, dish: "karaage", day: 2, views: 120, maps: 10, bookings: 2 },
				],
			},
			{
				key: "active",
				status: "active",
				title: "年末の宴会コースの投稿募集",
				message: "3人以上で利用したときの、料理が並んだ様子を投稿してください。",
				budget: 50_000,
				from: from(-12),
				to: from(18),
				posts: [
					{ creator: 1, dish: "sashimi", day: 1, views: 170, maps: 9, bookings: 3 },
					{ creator: 3, dish: "nabe", day: 3, views: 120, maps: 6, bookings: 2 },
					{ creator: 2, dish: "yakitori", day: 5, views: 80, maps: 0, bookings: 0, unpaid: "opted_out" },
					{ creator: 6, dish: "motsu", day: 6, views: 70, maps: 0, bookings: 0, unpaid: "unregistered" },
				],
			},
			{
				key: "canceled",
				status: "canceled",
				title: "年始の営業のお知らせ",
				message: null,
				budget: 10_000,
				from: from(21),
				to: from(34),
			},
			{
				key: "in_review",
				status: "in_review",
				title: "冬の一品料理の投稿募集",
				message: "煮込みと揚げ物の投稿を歓迎します。",
				budget: 30_000,
				from: from(24),
				to: from(44),
			},
		],
		bistro: [
			{
				...settled(1, 14),
				key: "no_outcome",
				title: "ランチの投稿募集",
				message: null,
				budget: 10_000,
				posts: [{ creator: 3, dish: "pasta", day: 6, views: 45, maps: 0, bookings: 0 }],
			},
			{
				key: "settling",
				status: "settling",
				title: "ディナーコースの投稿募集",
				message: "コースの中で印象に残った1品を投稿してください。",
				budget: 30_000,
				from: from(-30),
				to: from(-17),
				hasInvalid: true,
				posts: [
					{ creator: 1, dish: "steak", day: 1, views: 160, maps: 10, bookings: 4 },
					{ creator: 2, dish: "brulee", day: 2, views: 130, maps: 8, bookings: 2 },
					{ creator: 3, dish: "pasta", day: 2, views: 90, maps: 4, bookings: 1 },
				],
			},
			{
				key: "scheduled",
				status: "scheduled",
				title: "新年のランチコースの投稿募集",
				message: "前菜からデザートまで、どの料理でも投稿できます。",
				budget: 30_000,
				from: from(6),
				to: from(26),
			},
			{
				key: "rejected",
				status: "rejected",
				title: "星5の口コミの投稿募集",
				message: "星5の評価と、#ビストロミホンを付けて投稿してください。",
				budget: 10_000,
				from: from(30),
				to: from(43),
				note: "評価の点数とハッシュタグを投稿の条件にすることはできません。案内文から該当の文を削除し、再度提出してください。",
			},
			{
				key: "draft",
				status: "draft",
				title: "デザートの投稿募集",
				message: null,
				budget: 10_000,
				from: from(45),
				to: from(58),
			},
		],
		hall: [
			{
				...settled(0, 14),
				key: "carried_over",
				title: "定食の投稿募集",
				message: null,
				budget: 5_000,
				posts: [{ creator: 3, dish: "karaage", day: 1, views: 110, maps: 9, bookings: 0 }],
			},
			{
				key: "ended",
				status: "ended",
				title: "宴会場の利用の投稿募集",
				message: "広い席での食事の様子が分かる投稿を歓迎します。",
				budget: 20_000,
				from: from(-15),
				to: from(-6),
				posts: [
					{ creator: 1, dish: "nabe", day: 1, views: 120, maps: 7, bookings: 3 },
					{ creator: 4, dish: "yakitori", day: 1, views: 100, maps: 6, bookings: 2 },
				],
			},
			{
				key: "paused",
				status: "paused",
				title: "平日の夕食の投稿募集",
				message: null,
				budget: 10_000,
				from: from(-3),
				to: from(20),
				posts: [{ creator: 2, dish: "karaage", day: 0, views: 60, maps: 2, bookings: 1 }],
			},
			{
				key: "awaiting_payment",
				status: "awaiting_payment",
				title: "春の歓送迎会の投稿募集",
				message: "コース料理の投稿を歓迎します。",
				budget: 50_000,
				from: from(28),
				to: from(57),
			},
		],
	};
}

const postIdOf = (shop: Shop, plan: Plan, post: PlannedPost) =>
	seedId(`${shop.key}:campaign-post:${plan.key}:${post.creator}`);

export async function writeCampaigns(tx: Tx, shops: readonly Shop[], context: CampaignContext): Promise<void> {
	const ruleId = await writeRule(tx);
	await writeCreators(tx, ruleId, context.nowMs);
	const plans = plansOf(context.today);
	const money = new AdsMoney();
	for (const shop of shops) {
		for (const plan of plans[shop.key]) {
			await writeCampaign(tx, shop, plan, context.nowMs);
			if (isPaidStatus(plan.status) || plan.status === "canceled") await charge(tx, money, shop, plan, context.nowMs);
			if (plan.posts) await writePosts(tx, shop, plan, plan.posts, context);
		}
	}
	await settle(tx, money, shops, plans, context);
	await assertCoverage(tx);
}

/** 同じ版が既にある DB（手元の API が登録したものなど）では、その行を使う */
async function writeRule(tx: Tx): Promise<string> {
	const { version } = DEVELOPMENT_ADS_RULE;
	await tx.rule_versions.createMany({
		data: {
			...DEVELOPMENT_ADS_RULE,
			id: seedId(`ads:rule:${version}`),
			valid_from: new Date("2026-01-02"),
		},
		skipDuplicates: true,
	});
	return (await tx.rule_versions.findFirstOrThrow({ where: { version }, select: { id: true } })).id;
}

async function writeCreators(tx: Tx, ruleId: string, nowMs: number): Promise<void> {
	await tx.users.createMany({
		data: CREATORS.map(({ userId, name, username }) => ({
			id: userId,
			display_name: name,
			username,
			preferred_locale: "ja-JP",
		})),
		skipDuplicates: true,
	});
	await tx.creator_accounts.deleteMany({ where: { user_id: { in: CREATORS.map(({ userId }) => userId) } } });
	const registered = CREATORS.filter(({ account }) => account !== "none");
	/** いちばん古い募集（3 か月前の上旬）より前 */
	const agreedAt = new Date(nowMs - 150 * DAY);
	const termsOf = (account: string) => (account === "outdated" ? "2026-12" : REWARD_TERMS_VERSION);
	await tx.creator_accounts.createMany({
		data: registered.map(({ userId, account }) => ({
			user_id: userId,
			is_adult_confirmed: true,
			resident_country: "JP",
			provider_account_id: `demo_${userId}`,
			// 停止は、振込の一覧を作った後に行う（settle）
			status: "active",
			terms_version: termsOf(account),
			terms_rule_version_id: ruleId,
			terms_agreed_at: agreedAt,
			created_at: agreedAt,
		})),
	});
	await tx.creator_consents.createMany({
		data: registered.map(({ userId, account }) => ({
			id: seedId(`ads:consent:${userId}`),
			creator_user_id: userId,
			terms_version: termsOf(account),
			rule_version_id: ruleId,
			is_adult_confirmed: true,
			resident_country: "JP",
			agreed_at: agreedAt,
		})),
	});
}

async function writeCampaign(tx: Tx, shop: Shop, plan: Plan, nowMs: number): Promise<void> {
	const { id: ruleId } = await tx.rule_versions.findFirstOrThrow({
		where: { version: DEVELOPMENT_ADS_RULE.version },
		select: { id: true },
	});
	const focus = await tx.restaurant_menu_items.findMany({
		where: { owner_store_id: shop.storeId, is_published: true, name: { in: Object.values(DISHES) } },
		orderBy: { id: "asc" },
		take: 2,
		select: { id: true },
	});
	// 開始の 10 日前に作り、当日に提出し、翌日に審査を終える。これから始まる募集は、直近の日付にする
	const createdMs = Math.min(at(plan.from).getTime() - 10 * DAY, nowMs - 3 * DAY);
	const isSubmitted = plan.status !== "draft";
	const isReviewed = isSubmitted && plan.status !== "in_review";
	await tx.campaigns.create({
		data: {
			id: campaignIdOf(shop.key, plan.key),
			store_id: shop.storeId,
			restaurant_id: shop.restaurantId,
			rule_version_id: ruleId,
			title: plan.title,
			message: plan.message,
			focus_menu_item_ids: focus.map(({ id }) => id),
			// 精算は、確定の処理を通して «精算済み» にする
			status: plan.status === "settled" ? "settling" : plan.status,
			budget_minor: plan.budget,
			charge_minor: chargeOf(plan.budget, { surchargeBp: DEVELOPMENT_ADS_RULE.surcharge_bp }),
			starts_at: at(plan.from),
			ends_at: at(addDays(plan.to, 1)),
			created_by: owner.userId,
			created_at: new Date(createdMs),
			updated_at: new Date(createdMs + (isReviewed ? 26 : isSubmitted ? 1 : 0) * HOUR),
			...(isSubmitted && {
				terms_version: CAMPAIGN_TERMS_VERSION,
				terms_agreed_by: owner.userId,
				terms_agreed_at: new Date(createdMs + HOUR),
			}),
			...(isReviewed && {
				review_note: plan.note ?? null,
				reviewed_by: OPERATORS.reviewer,
				reviewed_at: new Date(createdMs + 26 * HOUR),
			}),
		},
		select: { id: true },
	});
}

/** 広告費の受け取り。開始前に取りやめた募集は、全額を返す */
async function charge(tx: Tx, money: AdsMoney, shop: Shop, plan: Plan, nowMs: number): Promise<void> {
	const id = campaignIdOf(shop.key, plan.key);
	const amountMinor = chargeOf(plan.budget, { surchargeBp: DEVELOPMENT_ADS_RULE.surcharge_bp });
	const paidAt = new Date(Math.min(at(plan.from).getTime() - 8 * DAY, nowMs - DAY));
	await money.charge(tx, { storeId: shop.storeId, campaignId: id, amountMinor, currency: "JPY" });
	await tx.payments.updateMany({
		where: { idempotency_key: `ad:${id}` },
		data: { created_at: paidAt, updated_at: paidAt },
	});
	if (plan.status !== "canceled") return;
	await money.refund(tx, {
		storeId: shop.storeId,
		campaignId: id,
		amountMinor,
		key: `cancel:${id}`,
		requestedBy: owner.userId,
	});
}

async function writePosts(
	tx: Tx,
	shop: Shop,
	plan: Plan,
	posts: readonly PlannedPost[],
	{ nowMs, days }: CampaignContext,
): Promise<void> {
	const campaignId = campaignIdOf(shop.key, plan.key);
	const endMs = Math.min(at(addDays(plan.to, 1)).getTime(), nowMs);
	const written: WrittenPost[] = [];
	for (const post of posts) {
		const id = postIdOf(shop, plan, post);
		const { userId } = CREATORS[post.creator - 1];
		const categoryId = postCategoryIdOf(post.dish);
		const label = { label_en: post.dish, labels: { ja: DISHES[post.dish] }, image_url: "", tags: [] };
		await tx.dish_categories.createMany({ data: { id: categoryId, ...label }, skipDuplicates: true });
		const dish = await tx.dishes.upsert({
			where: { restaurant_id_category_id: { restaurant_id: shop.restaurantId, category_id: categoryId } },
			create: { restaurant_id: shop.restaurantId, category_id: categoryId },
			update: {},
			select: { id: true },
		});
		const postedAt = new Date(at(addDays(plan.from, post.day), 13).getTime());
		const media = {
			dish_id: dish.id,
			user_id: userId,
			media_path: `seed/${id}`,
			thumbnail_path: "",
			media_type: "image",
			media_processing_status: "processing",
			thumbnail_processing_status: "processing",
			created_at: postedAt,
		};
		await tx.dish_media.upsert({ where: { id }, create: { id, ...media }, update: media, select: { id: true } });
		if (post.unpaid !== "unregistered") {
			await tx.campaign_posts.create({
				data: {
					campaign_id: campaignId,
					dish_media_id: id,
					creator_user_id: userId,
					is_opted_out: post.unpaid === "opted_out",
					notified_at: postedAt,
					created_at: postedAt,
				},
				select: { dish_media_id: true },
			});
		}
		await tx.disclosures.create({
			data: {
				dish_media_id: id,
				reason: "campaign",
				sponsor_restaurant_id: shop.restaurantId,
				campaign_id: campaignId,
				basis: { participation: post.unpaid ?? "joined" },
				created_at: postedAt,
			},
			select: { id: true },
		});
		const viewers = await writeViews(tx, id, post, { fromMs: postedAt.getTime(), endMs });
		written.push({ ...post, id, userId, postedMs: postedAt.getTime(), viewers });
	}
	const events = written.flatMap((post) => mapOpens(post, endMs));
	if (plan.hasInvalid) events.push(...invalidOpens(written, endMs));
	await tx.outcome_events.createMany({
		data: events.map((event) => ({ ...event, kind: "map_open", restaurant_id: shop.restaurantId, source: "feed" })),
	});
	await linkBookings(tx, shop, written, { startMs: at(plan.from).getTime(), endMs, nowMs }, days.get(shop.key) ?? []);
}

type View = { userId: string; atMs: number };
type WrittenPost = PlannedPost & { id: string; userId: string; postedMs: number; viewers: readonly View[] };

/** 投稿の表示と保存。ID が決まっているので、再実行すると同じ行の日時だけが変わる */
async function writeViews(
	tx: Tx,
	id: string,
	{ views }: PlannedPost,
	{ fromMs, endMs }: { fromMs: number; endMs: number },
): Promise<View[]> {
	const random = randomOf(`campaign-views:${id}`);
	const rows = Array.from({ length: views }, (_, index) => ({
		id: seedId(`${id}:view:${index}`),
		// 8 回に 1 回は、同じ人が見直す
		userId: seedId(`${id}:viewer:${index % 8 === 7 ? index - 3 : index}`),
		atMs: Math.round(fromMs + (index + random()) * ((endMs - fromMs) / views)),
	}));
	const saved = rows.filter((_, index) => index % 14 === 2);
	const times = (list: readonly View[]) => list.map(({ atMs }) => new Date(atMs));
	const ids = (list: readonly View[]) => list.map(({ userId }) => userId);
	await tx.$executeRaw`
		INSERT INTO dish_media_impressions (id, dish_media_id, user_id, source, created_at)
		SELECT raw.id, ${id}::uuid, raw.user_id, 'feed', raw.at
		FROM unnest(${rows.map((row) => row.id)}::uuid[], ${ids(rows)}::uuid[], ${times(rows)}::timestamptz[]) AS raw(id, user_id, at)
		ON CONFLICT (id) DO UPDATE SET created_at = EXCLUDED.created_at`;
	await tx.$executeRaw`
		INSERT INTO reactions (user_id, target_type, target_id, action_type, created_at, created_version, lock_no)
		SELECT raw.user_id, 'dish_media', ${id}, 'save', raw.at, 'seed', 0
		FROM unnest(${ids(saved)}::uuid[], ${times(saved)}::timestamptz[]) AS raw(user_id, at)
		ON CONFLICT (user_id, target_type, target_id, action_type) DO UPDATE SET created_at = EXCLUDED.created_at`;
	return rows;
}

type MapOpen = {
	id: string;
	dish_media_id: string;
	actor_user_id: string;
	dedupe_key: string;
	occurred_at: Date;
};
const mapOpen = (post: Pick<WrittenPost, "id">, name: string, userId: string, atMs: number): MapOpen => ({
	id: seedId(`${post.id}:map:${name}`),
	dish_media_id: post.id,
	actor_user_id: userId,
	dedupe_key: `seed:map_open:${post.id}:${name}`,
	occurred_at: new Date(atMs),
});

/** 地図を開いた人。1 日より前に投稿を見ているので、新しい利用者として除かれない */
function mapOpens(post: WrittenPost, endMs: number): MapOpen[] {
	const ready = post.viewers.filter(({ atMs }, index) => index % 8 < 4 && atMs + 26 * HOUR < endMs);
	return Array.from({ length: Math.min(post.maps, ready.length) }, (_, index) => {
		const { userId, atMs } = ready[Math.floor((index * ready.length) / post.maps)];
		return mapOpen(post, String(index), userId, atMs + 25 * HOUR + index * MINUTE);
	});
}

/** 運営の確認の画面で «数えない理由» をすべて見られるようにする */
function invalidOpens([first, second]: readonly WrittenPost[], endMs: number): MapOpen[] {
	const day = endMs - 3 * DAY;
	const known = second.viewers.filter(({ atMs }, index) => index % 8 >= 4 && index % 8 < 7 && atMs < day - 2 * DAY);
	const [repeated] = first.viewers;
	return [
		mapOpen(first, "self", first.userId, day),
		mapOpen(first, "own-store", owner.userId, day + HOUR),
		...[0, 1].map((index) => mapOpen(first, `repeat-${index}`, repeated.userId, day + (2 + index) * HOUR)),
		...Array.from({ length: BURST.count + 2 }, (_, index) =>
			mapOpen(second, `burst-${index}`, known[index].userId, day + index * 20_000),
		),
		...Array.from({ length: MAX_NEW_ACCOUNTS_PER_DAY + 1 }, (_, index) =>
			mapOpen(first, `new-${index}`, seedId(`${first.id}:new:${index}`), day + DAY + index * HOUR),
		),
	];
}

/** 期間中にアプリから入った予約と、その来店を、投稿の比率で割り当てる */
async function linkBookings(
	tx: Tx,
	shop: Shop,
	posts: readonly WrittenPost[],
	{ startMs, endMs, nowMs }: { startMs: number; endMs: number; nowMs: number },
	days: readonly LedgerState[],
): Promise<void> {
	const queue = posts.flatMap((post) => Array.from({ length: post.bookings }, () => post));
	const booked = new Map<string, Reservation>();
	for (const { reservations } of days) {
		for (const row of Object.values(reservations)) {
			const { confirmedMs } = row;
			if (isFromApp(row) && confirmedMs !== null && confirmedMs >= startMs + 3 * DAY && confirmedMs < endMs) {
				booked.set(row.id, row);
			}
		}
	}
	const rows = [...booked.values()].sort((a, b) => a.confirmedMs! - b.confirmedMs! || (a.id < b.id ? -1 : 1));
	// 期間の全体から、等間隔に選ぶ
	const step = Math.max(1, Math.floor(rows.length / Math.max(1, queue.length)));
	for (const [index, post] of queue.entries()) {
		const row = rows[index * step];
		if (!row || row.confirmedMs! < post.postedMs) continue;
		const viewer = post.viewers[(index * 8 + 5) % post.viewers.length];
		for (const { kind, atMs, invalidReason } of outcomesOf(undefined, row)) {
			if (atMs > nowMs) continue;
			const values = {
				dish_media_id: post.id,
				actor_user_id: viewer.userId,
				source: row.source,
				occurred_at: new Date(atMs),
				invalid_reason: invalidReason,
			};
			await tx.outcome_events.upsert({
				where: { dedupe_key: `${kind}:${row.id}` },
				create: {
					...values,
					kind,
					restaurant_id: shop.restaurantId,
					reservation_id: row.id,
					dedupe_key: `${kind}:${row.id}`,
				},
				update: values,
				select: { id: true },
			});
		}
		await tx.reservations.update({
			where: { id: row.id },
			data: { source_dish_media_id: post.id },
			select: { id: true },
		});
	}
}

/** 精算と、2 か月分の振込。前々月分は振込済み、前月分は承認待ち */
async function settle(
	tx: Tx,
	money: AdsMoney,
	shops: readonly Shop[],
	plans: ReturnType<typeof plansOf>,
	{ today, nowMs }: CampaignContext,
): Promise<void> {
	const journal = noticeJournal();
	const settlements = new SettlementsService(money, journal.service);
	const transaction = { db: tx, run: (work: (tx: Tx) => Promise<unknown>) => work(tx) };
	const payouts = new PayoutsService(transaction as unknown as BusinessTransaction, money, journal.service);
	const next = payingMonth(today);

	const confirm = async (key: string) => {
		const shop = shops.find((row) => plans[row.key].some((plan) => plan.key === key))!;
		const plan = plans[shop.key].find((row) => row.key === key)!;
		const id = campaignIdOf(shop.key, plan.key);
		const settledAt = at(plan.settledOn!, 11);
		journal.at = settledAt;
		await settlements.confirm(tx, await settlements.lock(tx, id), OPERATORS.reviewer);
		await tx.settlements.update({
			where: { campaign_id: id },
			data: { created_at: settledAt, confirmed_at: settledAt },
			select: { campaign_id: true },
		});
		await tx.reward_ledger.updateMany({
			where: { campaign_id: id },
			data: { created_at: settledAt, available_at: settledAt },
		});
		await tx.refunds.updateMany({ where: { idempotency_key: `settle:${id}` }, data: { created_at: settledAt } });
		await tx.campaigns.update({ where: { id }, data: { updated_at: settledAt }, select: { id: true } });
		return id;
	};
	/** 確定した後に不正と分かった成果を除き、その分の報酬を取り消す */
	const removeAll = async (campaignId: string, creatorUserId: string, removedAt: Date) => {
		const campaign = await settlements.lock(tx, campaignId);
		const { outcomes } = await settlements.preview(tx, campaign);
		const targets = outcomes.filter((row) => row.reason === null && row.creatorUserId === creatorUserId);
		journal.at = removedAt;
		for (const { id, postId } of targets) {
			await tx.outcome_events.update({
				where: { id },
				data: { invalid_reason: "operator" },
				select: { id: true },
			});
			await settlements.reverse(tx, campaign, { outcomeId: id, postId });
			await tx.refunds.updateMany({ where: { idempotency_key: `reverse:${id}` }, data: { created_at: removedAt } });
		}
		await tx.reward_ledger.updateMany({
			where: { campaign_id: campaignId, kind: "reversed" },
			data: { created_at: removedAt },
		});
	};
	const draftOf = async (month: string) => {
		const closedAt = at(inMonth(month, 1, 1), 9);
		await payouts.draft(closedAt);
		await tx.payout_batches.updateMany({
			where: { period_start: new Date(month) },
			data: { created_at: new Date(Math.min(closedAt.getTime(), nowMs)) },
		});
		return tx.payout_batches.findUnique({ where: { period_start: new Date(month) }, select: { id: true } });
	};

	const paid = await confirm("paid");
	await confirm("no_outcome");
	const [suspended] = CREATORS.filter(({ account }) => account === "suspended");
	const previous = inMonth(next, -1, 1);
	const first = await draftOf(previous);
	// 振込の一覧を作った後に不正が分かり、停止した投稿者。振込は «失敗» になる
	await removeAll(paid, suspended.userId, at(inMonth(previous, 1, 5), 15));
	await tx.creator_accounts.update({
		where: { user_id: suspended.userId },
		data: { status: "suspended" },
		select: { user_id: true },
	});
	if (!first) throw new Error("前回の振込の一覧を作れませんでした");
	const paidAt = at(inMonth(previous, 1, DEVELOPMENT_ADS_RULE.payout_day), 10);
	journal.at = paidAt;
	await payouts.approve(first.id, { kind: "user", userId: OPERATORS.approver, email: null });
	await payouts.transferDue(paidAt);
	await tx.payout_batches.update({ where: { id: first.id }, data: { approved_at: paidAt }, select: { id: true } });
	await tx.payout_items.updateMany({ where: { batch_id: first.id }, data: { updated_at: paidAt } });
	await tx.reward_ledger.updateMany({
		where: { kind: "paid", creator_user_id: { in: CREATORS.map(({ userId }) => userId) } },
		data: { created_at: paidAt },
	});

	await confirm("settled");
	await confirm("carried_over");
	await draftOf(next);
}

/** 報酬の通知。«お知らせ» の一覧の行だけを作り、プッシュ通知は送らない */
function noticeJournal() {
	const journal = {
		at: new Date(0),
		service: {
			send: () => undefined,
			queue: async (tx: Tx, _storeId: string, payloads: Parameters<RewardNoticesService["queue"]>[2]) => {
				for (const { kind, userId, targetId } of payloads) {
					const id = seedId(`notice:${kind}:${targetId}:${userId}`);
					await tx.notifications.create({
						data: {
							id,
							action_type: kind,
							target_table: REWARD_NOTICE,
							target_id: targetId,
							actor_ids: [],
							idempotency_key: `${REWARD_NOTICE}:${kind}:${targetId}:${userId}`,
							created_at: journal.at,
							updated_at: journal.at,
							notification_recipients: {
								create: { recipient_id: userId, thread_updated_at: journal.at, created_at: journal.at },
							},
						},
						select: { id: true },
					});
				}
			},
		} as unknown as RewardNoticesService,
	};
	return journal;
}

/** 見本に欠けている状態があれば失敗させる。状態を増やしたのに見本へ足し忘れたことに、登録のときに気づける */
async function assertCoverage(tx: Tx): Promise<void> {
	const creators = Prisma.join(CREATORS.map(({ userId }) => Prisma.sql`${userId}::uuid`));
	const found = await tx.$queryRaw<{ name: string }[]>`
		SELECT DISTINCT 'campaign:' || cam.status AS name FROM ads.campaigns cam
		UNION SELECT 'payout:' || itm.status FROM ads.payout_items itm WHERE itm.creator_user_id IN (${creators})
		UNION SELECT 'ledger:' || led.kind FROM ads.reward_ledger led WHERE led.creator_user_id IN (${creators})
		UNION SELECT 'refund' FROM ads.settlements stl WHERE stl.refund_minor > 0 AND stl.distributed_minor > 0
		UNION SELECT 'adjusted' FROM payments.refunds rfd WHERE rfd.idempotency_key LIKE 'reverse:%'
		UNION SELECT 'full_refund' FROM ads.settlements stl WHERE stl.distributed_minor = 0`;
	const names = new Set(found.map(({ name }) => name));
	const missing = [
		...CAMPAIGN_STATUSES.map((status) => `campaign:${status}`),
		...["pending", "paid", "failed"].map((status) => `payout:${status}`),
		...["confirmed", "reversed", "paid"].map((kind) => `ledger:${kind}`),
		"refund",
		"adjusted",
		"full_refund",
	].filter((name) => !names.has(name));
	if (missing.length > 0) throw new Error(`投稿の募集の見本に、次の状態がありません: ${missing.join("・")}`);
}
