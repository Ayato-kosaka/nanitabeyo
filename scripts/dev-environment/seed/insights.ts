/**
 * #2242 #2258 分析の画面の元になる記録（投稿・表示・閲覧・保存・店舗ページの操作・予約の経路・お断り・連絡事項）。
 *
 * 【設計】
 * - 集計の表（ads.daily_metrics など）には書かない。元の記録だけを入れ、集計は API と同じ MetricsRollup に任せる。
 *   集計の表だけを埋めると、画面を開いたときの再集計で消える。
 * - 表示の 1 回ずつは数万行になるので、投稿 × 日の回数だけを送り、行は DB の中で作る。
 * - 投稿は処理中のまま置く。一般向けの画面は処理の済んだ投稿だけを出すので、見本の投稿が混ざらない。
 */
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { addDays, dayOfWeek, toInstant } from "@shared/domain/serviceDate";
import { Prisma } from "../../../shared/prisma/client";
import type { Tx } from "../../../api/src/core/business";
import { isFromApp, outcomesOf } from "../../../api/src/v1/business/analytics/outcome-recorder";
import { randomOf, seedId } from "./ids";

const TIME_ZONE = "Asia/Tokyo";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 1 回の INSERT に載せる行の数 */
const CHUNK = 2_000;

/** 料理の投稿。写真の名前は menu.ts と同じ、見本の写真（AI の生成画像）のもの */
export type SeedPost = {
	photo: string;
	name: string;
	kind: "video" | "image";
	daysAgo: number;
	/** 店舗の表示回数のうち、この投稿が占める割合の目安 */
	share: number;
	/** 最後まで見た割合。写真は 0 */
	completed: number;
};
export type InsightStore = {
	key: string;
	storeId: string;
	restaurantId: string;
	posts: readonly SeedPost[];
	/** 1 日の表示回数の目安。直近ほど多い */
	impressions: { first: number; last: number };
	staff: readonly { id: string; name: string }[];
};
export type InsightContext = {
	nowMs: number;
	/** 営業日としての今日 */
	today: string;
	/** 記録を作る日。古い順。休業日は入らない */
	days: readonly LedgerState[];
	/** 写真の名前 → 公開の URL。無ければ写真なしで表示する */
	photoUrl: (photo: string) => string | null;
};

const VIDEO = (photo: string, name: string, daysAgo: number, share: number, completed: number): SeedPost => ({
	photo,
	name,
	kind: "video",
	daysAgo,
	share,
	completed,
});
const IMAGE = (photo: string, name: string, daysAgo: number, share: number): SeedPost => ({
	photo,
	name,
	kind: "image",
	daysAgo,
	share,
	completed: 0,
});
export const POSTS = {
	izakaya: [
		VIDEO("d-yakitori", "焼き鳥盛り合わせ", 26, 0.21, 0.62),
		VIDEO("d-motsu-nikomi", "もつ煮込み", 18, 0.17, 0.58),
		VIDEO("d-sashimi", "刺身盛り合わせ", 66, 0.14, 0.49),
		VIDEO("d-dashimaki", "だし巻き玉子", 12, 0.12, 0.66),
		VIDEO("d-nabe", "鶏つくね鍋", 9, 0.11, 0.54),
		IMAGE("d-karaage", "鶏の唐揚げ", 200, 0.09),
		IMAGE("d-potato-salad", "ポテトサラダ", 200, 0.07),
		IMAGE("d-onigiri", "焼きおにぎり", 46, 0.05),
		IMAGE("d-lemon-sour", "レモンサワー", 120, 0.04),
	],
	bistro: [
		VIDEO("d-steak-frites", "ステーキ・フリット", 24, 0.34, 0.57),
		VIDEO("d-pasta", "からすみのパスタ", 11, 0.24, 0.51),
		VIDEO("d-creme-brulee", "クレームブリュレ", 60, 0.2, 0.63),
		IMAGE("d-zensai", "前菜の盛り合わせ", 200, 0.13),
		IMAGE("d-potato-salad", "ポテトサラダ", 200, 0.09),
	],
	hall: [
		VIDEO("d-karaage", "鶏の唐揚げ", 20, 0.29, 0.6),
		VIDEO("d-nabe", "鶏つくね鍋", 10, 0.23, 0.55),
		VIDEO("d-yakitori", "焼き鳥盛り合わせ", 75, 0.19, 0.52),
		IMAGE("d-onigiri", "焼きおにぎり", 200, 0.12),
		IMAGE("d-beer", "生ビール", 200, 0.1),
		IMAGE("d-dashimaki", "だし巻き玉子", 40, 0.07),
	],
} as const satisfies Record<string, readonly SeedPost[]>;

export const postIdOf = (store: Pick<InsightStore, "key">, photo: string): string =>
	seedId(`${store.key}:post:${photo}`);

/** 曜日ごとの見られやすさ（0 = 日曜）と、時刻ごとの割合（5 時台から翌 4 時台）。昼食と夕食を探す時間に増える */
const BY_WEEKDAY = [1.15, 0.8, 0.85, 0.92, 1, 1.28, 1.32];
const BY_HOUR = [1, 2, 3, 3, 4, 7, 10, 9, 5, 3, 4, 7, 11, 13, 12, 9, 7, 5, 3, 2, 1, 0, 0, 0];
const FIRST_HOUR = 5;
/** 表示から先へ進む割合 */
const RATES = { save: 0.015, page: 0.075, map: 0.0128, phone: 0.0038, site: 0.0058 };

/** 分析に使う記録を、すべて入れる。台帳（予約）を書いた後に呼ぶ */
export async function writeInsights(tx: Tx, store: InsightStore, context: InsightContext): Promise<void> {
	await writePosts(tx, store, context);
	await writeAudience(tx, store, context);
	await writeOutcomes(tx, store, context);
	await writeDeclined(tx, store, context);
	await writeNotes(tx, store, context);
}

async function writePosts(tx: Tx, store: InsightStore, { nowMs, photoUrl }: InsightContext): Promise<void> {
	for (const { photo, name, kind, daysAgo } of store.posts) {
		const category = {
			label_en: photo.slice(2),
			labels: { ja: name },
			image_url: photoUrl(photo) ?? "",
			tags: [],
		};
		const categoryId = `seed-${store.key}-${photo}`;
		await tx.dish_categories.upsert({
			where: { id: categoryId },
			create: { id: categoryId, ...category },
			update: category,
			select: { id: true },
		});
		const dishId = seedId(`${store.key}:dish:${photo}`);
		await tx.dishes.createMany({
			data: { id: dishId, restaurant_id: store.restaurantId, category_id: categoryId },
			skipDuplicates: true,
		});
		const id = postIdOf(store, photo);
		const post = {
			dish_id: dishId,
			media_path: `seed/${id}`,
			// 空にすると、画面は料理の写真（image_url）を使う。見本の投稿は、動画のファイルを持たない
			thumbnail_path: "",
			media_type: kind,
			video_duration_ms: kind === "video" ? 14_000 : null,
			media_processing_status: "processing",
			thumbnail_processing_status: "processing",
			deleted_at: null,
		};
		await tx.dish_media.upsert({
			where: { id },
			create: { id, ...post, created_at: new Date(nowMs - daysAgo * 24 * HOUR) },
			update: post,
			select: { id: true },
		});
	}
}

/**
 * 表示の 1 回ずつと、その先の閲覧・保存・店舗ページの操作。
 *
 * 【運用】表示と閲覧は、再実行のときも消さずに足りない行だけを足す。dish_media_views.impression_id に索引が無く、
 * 表示を 1 行消すたびに閲覧の表を端から読むため、数万行を消すと終わらない。行の ID は投稿・日・番号から決まる。
 */
async function writeAudience(tx: Tx, store: InsightStore, { nowMs, today, days }: InsightContext): Promise<void> {
	const first = days[0].serviceDate;
	const dates: string[] = [];
	for (let date = first; date <= today; date = addDays(date, 1)) dates.push(date);
	const { impressions } = store;
	const counts = dates.flatMap((date, index) => {
		const random = randomOf(`${store.key}:impressions:${date}`);
		const usual = impressions.first + ((impressions.last - impressions.first) * index) / Math.max(1, dates.length - 1);
		const total = usual * BY_WEEKDAY[dayOfWeek(date)] * (0.86 + random() * 0.28);
		const daysLeft = dates.length - 1 - index;
		const live = store.posts.filter((post) => post.daysAgo >= daysLeft);
		// 投稿が増えても、店舗の合計はその分だけは増えない。ほかの投稿の表示が少し減る
		const spread = live.reduce((sum, { share }) => sum + share, 0) ** 0.8;
		return live.map((post) => ({
			post: postIdOf(store, post.photo),
			startMs: toInstant(date, FIRST_HOUR * 60, TIME_ZONE).getTime(),
			count: Math.round(((total * post.share) / spread) * (0.85 + random() * 0.3)),
		}));
	});
	const shares = BY_HOUR.reduce((sum, share) => sum + share, 0);
	const reached = BY_HOUR.map((_, hour) => BY_HOUR.slice(0, hour + 1).reduce((sum, share) => sum + share, 0) / shares);
	const cumulative = `{${reached.join(",")}}`;
	/** 行の番号から決まる、0 以上 1 未満の数。再実行しても同じ行になる */
	const chance = (key: Prisma.Sql, salt: string) =>
		Prisma.sql`(('x' || substr(md5(${key} || ${salt}), 1, 7))::bit(28)::int / 268435456.0)`;
	const each = Prisma.sql`(src.post || ':' || src.start_ms || ':' || i)`;
	await tx.$executeRaw`
		INSERT INTO dish_media_impressions (id, dish_media_id, user_id, source, created_at)
		SELECT md5(${each})::uuid, src.post::uuid,
			-- 同じ人が 1 日に何度か見る。日をまたいでも、一部は同じ人
			md5(${store.key} || ':viewer:' || (src.start_ms / 86400000 * 97 + floor(${chance(each, "user")} * src.pool)::int))::uuid,
			'feed', shown.at
		FROM (
			SELECT raw.*, (sum(raw.count) OVER (PARTITION BY raw.start_ms) / 0.75) AS pool
			FROM unnest(${counts.map(({ post }) => post)}::text[], ${counts.map(({ startMs }) => BigInt(startMs))}::bigint[],
				${counts.map(({ count }) => count)}::int[]) AS raw(post, start_ms, count)
		) src
		CROSS JOIN LATERAL generate_series(1, src.count) AS i
		CROSS JOIN LATERAL (
			SELECT to_timestamp(src.start_ms / 1000.0)
				+ make_interval(hours => width_bucket(${chance(each, "hour")}::float8, ${cumulative}::float8[]))
				+ make_interval(secs => floor(${chance(each, "second")} * 3600)) AS at
		) shown
		WHERE shown.at < to_timestamp(${nowMs}::float8 / 1000)
		ON CONFLICT (id) DO NOTHING`;

	const videos = store.posts.filter(({ kind }) => kind === "video");
	const id = Prisma.sql`imp.id::text`;
	const ownImpressions = Prisma.sql`dish_media_impressions imp WHERE imp.dish_media_id = ANY(${store.posts.map(({ photo }) => postIdOf(store, photo))}::uuid[])`;
	await tx.$executeRaw`
		INSERT INTO dish_media_views (id, impression_id, dish_media_id, user_id, started_at, watch_ms, is_completed, is_skipped, rewatch_count)
		SELECT md5(${id} || 'view')::uuid, imp.id, imp.dish_media_id, imp.user_id, imp.created_at, 14000, true, false, 0
		FROM unnest(${videos.map(({ photo }) => postIdOf(store, photo))}::uuid[], ${videos.map(({ completed }) => completed)}::float8[]) AS video(id, rate)
		JOIN dish_media_impressions imp ON imp.dish_media_id = video.id
		WHERE ${chance(id, "view")} < video.rate
		ON CONFLICT (id) DO NOTHING`;
	await tx.$executeRaw`
		INSERT INTO reactions (id, user_id, target_type, target_id, action_type, created_at, created_version, lock_no)
		SELECT md5(${id} || 'save')::uuid, imp.user_id, 'dish_media', imp.dish_media_id::text, 'save', imp.created_at + interval '9 seconds', 'seed', 0
		FROM ${ownImpressions} AND ${chance(id, "save")} < ${RATES.save}
		ON CONFLICT DO NOTHING`;
	for (const [kind, rate] of [
		["page_view", RATES.page],
		["map_open", RATES.map],
		["phone_call", RATES.phone],
		["site_open", RATES.site],
	] as const) {
		await tx.$executeRaw`
			INSERT INTO ads.outcome_events (id, kind, restaurant_id, dish_media_id, actor_user_id, source, dedupe_key, occurred_at)
			SELECT md5(${id} || ${kind})::uuid, ${kind}, ${store.restaurantId}::uuid, imp.dish_media_id, imp.user_id, 'feed',
				'seed:' || ${kind} || ':' || imp.id, imp.created_at + interval '20 seconds'
			FROM ${ownImpressions} AND ${chance(id, kind)} < ${rate}`;
	}
}

/** アプリから入った予約と来店。どの投稿を見て予約したかは、投稿の表示の多さで決める */
async function writeOutcomes(tx: Tx, store: InsightStore, { days, nowMs }: InsightContext): Promise<void> {
	const booked = new Map<string, Reservation>();
	for (const day of days) {
		for (const r of Object.values(day.reservations)) if (isFromApp(r) && r.confirmedMs !== null) booked.set(r.id, r);
	}
	const viaPost: { id: string; post: string }[] = [];
	const events = [...booked.values()].flatMap((r) => {
		const random = randomOf(`outcome:${r.id}`);
		const live = store.posts.filter(({ daysAgo }) => nowMs - daysAgo * 24 * HOUR <= r.confirmedMs!);
		// 4 組に 1 組と、まだ公開していない投稿の分は、投稿を経ずに店舗ページから予約する
		let rest = random() * store.posts.reduce((sum, { share }) => sum + share, 0) * 1.33;
		const post = live.find(({ share }) => (rest -= share) < 0);
		const postId = post ? postIdOf(store, post.photo) : null;
		if (postId) viaPost.push({ id: r.id, post: postId });
		return outcomesOf(undefined, r)
			.filter(({ atMs }) => atMs <= nowMs)
			.map(({ kind, atMs, invalidReason }) => ({
				id: seedId(`outcome:${kind}:${r.id}`),
				kind,
				restaurant_id: store.restaurantId,
				dish_media_id: postId,
				reservation_id: r.id,
				source: r.source,
				dedupe_key: `${kind}:${r.id}`,
				occurred_at: new Date(atMs),
				invalid_reason: invalidReason,
			}));
	});
	for (let index = 0; index < events.length; index += CHUNK) {
		await tx.outcome_events.createMany({ data: events.slice(index, index + CHUNK) });
	}
	await tx.$executeRaw`
		UPDATE booking.reservations res SET source_dish_media_id = via.post
		FROM unnest(${viaPost.map(({ id }) => id)}::uuid[], ${viaPost.map(({ post }) => post)}::uuid[]) AS via(id, post)
		WHERE res.id = via.id`;
}

/** 曜日（0 = 日曜）ごとの、席が無くて断った組の数の目安 */
const DECLINED_BY_WEEKDAY = [0.9, 0.2, 0.3, 0.4, 0.8, 3, 3.6];
const pickOf = <T extends string | number>(random: () => number, weights: readonly (readonly [T, number])[]): T => {
	let rest = random() * weights.reduce((sum, [, weight]) => sum + weight, 0);
	return (weights.find(([, weight]) => (rest -= weight) < 0) ?? weights[0])[0];
};

async function writeDeclined(tx: Tx, store: InsightStore, { nowMs, days }: InsightContext): Promise<void> {
	const data = days.flatMap(({ serviceDate, reservations }) => {
		const random = randomOf(`${store.key}:declined:${serviceDate}`);
		const usual = DECLINED_BY_WEEKDAY[dayOfWeek(serviceDate)] * (0.6 + random() * 0.8);
		const booked = Object.values(reservations).filter((r) => r.source === "store_page" && r.confirmedMs !== null);
		return Array.from({ length: Math.floor(usual + random()) }, () => {
			const hour = pickOf(random, [
				[18, 0.36],
				[19, 0.44],
				[20, 0.2],
			]);
			const startMs = toInstant(serviceDate, hour * 60 + (random() < 0.5 ? 0 : 30), TIME_ZONE).getTime();
			return {
				store_id: store.storeId,
				service_date: new Date(serviceDate),
				start_minute: hour * 60 + (random() < 0.5 ? 0 : 30),
				party_size: 2 + Math.floor(random() * 5),
				source: pickOf(random, [
					["phone", 4],
					["store_page", 3],
					["store_site", 2],
					["site_controller", 1],
				]),
				reason: pickOf(random, [
					["full", 60],
					["no_table_for_party", 24],
					["arrival_limit", 12],
					["too_late", 4],
				]),
				recovered_reservation_id: random() < 0.18 ? (booked[Math.floor(random() * booked.length)]?.id ?? null) : null,
				created_at: new Date(startMs - Math.floor(2 + random() * 70) * HOUR),
			};
		}).filter(({ created_at }) => created_at.getTime() <= nowMs);
	});
	await tx.declined_requests.createMany({ data });
}

/** 閉店の後に書く連絡事項。日報に、書いた時刻と担当者が並ぶ */
const NOTES = [
	[
		"21時まで団体のお客様が延長されました。奥の卓の片付けは22時に終わっています。",
		"生ビールの樽の残りが1本です。明日の昼に発注します。",
	],
	[
		"19時台に2組の到着が15分以上遅れました。どちらも電話で連絡済みです。",
		"もつ煮込みは21時に提供を終了しました。明日は仕込みを1.5倍に増やします。",
	],
	[
		"アレルギーのお申し出が2組ありました。厨房への伝達に問題はありません。",
		"入口の照明が1か所切れています。電球は倉庫にあります。",
	],
	[
		"雨のため、ウォークインは通常の半分ほどでした。",
		"明日は18時30分から12名の団体です。個室は17時までに準備してください。",
	],
];
async function writeNotes(tx: Tx, store: InsightStore, { days, today, nowMs }: InsightContext): Promise<void> {
	const past = days.filter(({ serviceDate }) => serviceDate < today).slice(-14);
	await tx.handover_notes.createMany({
		data: past.flatMap(({ serviceDate }, index) =>
			NOTES[index % NOTES.length].map((body, order) => {
				const author = store.staff[(index + order) % store.staff.length];
				const writtenMs = toInstant(serviceDate, 22 * 60 + 40 + order * 25, TIME_ZONE).getTime();
				return {
					id: seedId(`${store.key}:note:${serviceDate}:${order}`),
					store_id: store.storeId,
					service_date: new Date(serviceDate),
					body,
					author_name: author.name,
					created_by: author.id,
					created_at: new Date(Math.min(writtenMs, nowMs)),
				};
			}),
		),
	});
}
