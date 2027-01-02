/**
 * #2194 開発環境に、架空の会社 1 社と 3 店舗のデータを登録する。使い方は ../README.md。
 *
 *   node … store.ts [--today 2026-12-24] [--now 2026-12-24T18:30:00+09:00]
 *
 * 【設計】
 * - 予約は 1 件ずつ本番と同じ判定（shared/domain/ledger）を通して作る。画面で起こりえない状態は登録されない。
 * - ID は名前から決まる。同じ日に再実行すると同じ内容になり、別の日に実行すると、その日を当日として作り直す。
 * - 1 つのトランザクションで入れ替える。途中で失敗した場合は、前の内容のまま残る。
 */
import "./env";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Prisma } from "../../../shared/prisma/client";
import { SETUP_STEPS } from "@shared/domain/storeSetup";
import { addDays, toServiceTime } from "@shared/domain/serviceDate";
import { BusinessTransaction, type Tx } from "../../../api/src/core/business";
import { hashPin, SECRET_VERSION } from "../../../api/src/core/business/secrets";
import { LedgerRepository, PracticeStore } from "../../../api/src/core/ledger";
import type { AppLoggerService } from "../../../api/src/core/logger/logger.service";
import { MetricsRollup } from "../../../api/src/v1/business/analytics/metrics-rollup.service";
import { PrismaService } from "../../../api/src/prisma/prisma.service";
import { onlyLevels } from "../../../api/test/integration/support/quiet";
import { writeCampaigns } from "./ads";
import { writeCalls } from "./calls";
import { createDays, TIME_ZONE } from "./days";
import { GUESTS, openGuestBook, type SeedGuest } from "./guests";
import { POSTS, writeInsights } from "./insights";
import { MEMBERS, ORGANIZATION_ID, seedId } from "./ids";
import { itemId, MENUS } from "./menu";
import { writePaymentAccount, writePayments } from "./payments";
import {
	writeChannel,
	writeCompanyRecords,
	writeCoupons,
	writeMessages,
	writeStoreRecords,
	type RecordContext,
} from "./records";
import { type Shop, SHOPS } from "./shops";
import { type MenuMedia, readMenuMedia, writeMenus, writeRestaurant, writeStorePage } from "./store-page";

const DAY = 86_400_000;
/**
 * 過去の予約を作る日数。居酒屋とビストロは、分析の 13 週間と、その前の 13 週間を比べられる長さ。
 * 大食堂は 1 日の予約が多いので、4 週間どうしを比べられる長さに留める。
 * 居酒屋は、精算と振込まで終えた募集の来店を台帳から数えるので、その募集の開始日（最も古くて 117 日前）も含める。
 */
const HISTORY_DAYS = 190;
const DAYS_BEFORE = { izakaya: HISTORY_DAYS, bistro: HISTORY_DAYS, hall: 63 } as const;
/** 決済・知らせ・クーポンの記録を作る日数 */
const RECENT_DAYS = 30;
/** 投稿の 1 日の表示回数。古い日から新しい日へ増える */
const IMPRESSIONS = {
	izakaya: { first: 220, last: 520 },
	bistro: { first: 90, last: 230 },
	hall: { first: 420, last: 620 },
} as const;
const [owner] = MEMBERS;
/** 見本の暗証番号。架空の店だけのもので、README にも書いてある */
const PIN = { manager: "481592", staff: "4815" };

const { values: args } = parseArgs({ options: { today: { type: "string" }, now: { type: "string" } } });
const nowMs = args.now ? Date.parse(args.now) : Date.now();
if (Number.isNaN(nowMs)) throw new Error("--now の書き方が違います（例: 2026-12-24T18:30:00+09:00）");
const { serviceDate: executedOn } = toServiceTime(new Date(nowMs), TIME_ZONE, 29);
const today = args.today ?? executedOn;
/** 投稿の募集の成果は現在時刻までの分を作る。当日とみなす日がこれより離れると、期間中の成果を用意できない */
const MAX_DAYS_APART = 14;
if (Math.abs(Date.parse(today) - Date.parse(executedOn)) > MAX_DAYS_APART * DAY) {
	throw new Error(
		`--today は、実行日（${executedOn}）の前後 ${MAX_DAYS_APART} 日以内で指定してください。それより離れた日を当日とする場合は、--now でその日の時刻も指定します`,
	);
}

// 問い合わせのたびに出る開発用のログは、何千行にもなるので出さない
console.log = () => undefined;
onlyLevels("error", "warn");
const say = (text: string) => void process.stdout.write(`${text}\n`);

async function clear(tx: Tx): Promise<void> {
	const text = readFileSync(join(__dirname, "clear.sql"), "utf8").replaceAll(
		":organization",
		`'${ORGANIZATION_ID}'::uuid`,
	);
	const statements = text
		.replace(/^--.*$/gm, "")
		.split(";")
		.map((statement) => statement.trim())
		.filter(Boolean);
	for (const statement of statements) await tx.$executeRaw(Prisma.raw(statement));
}

/** 画面から登録した写真は、入れ直しても残す */
async function readImages(tx: Tx): Promise<{ items: MenuMedia; courses: Map<string, string[]> }> {
	const storeIds = SHOPS.map((shop) => shop.storeId);
	const courses = await tx.courses.findMany({
		where: { store_id: { in: storeIds } },
		select: { id: true, image_paths: true },
	});
	return {
		items: await readMenuMedia(tx, storeIds),
		courses: new Map(courses.map((course) => [course.id, course.image_paths])),
	};
}

/** 料理の写真の URL。photos で料理に付けた写真を、投稿にも使う。配信元が分からなければ写真なし */
function photoUrlOf(shop: Shop, media: MenuMedia): (photo: string) => string | null {
	const baseUrl = process.env.SEED_MEDIA_BASE_URL;
	const paths = new Map<string, string>();
	for (const { name, photo } of Object.values(MENUS[shop.key]).flat()) {
		const path = media.find((link) => link.menu_item_id === itemId(shop, name))?.thumbnail_path;
		if (photo && path) paths.set(photo, path);
	}
	return (photo) => (baseUrl && paths.has(photo) ? `${baseUrl}/${paths.get(photo)}` : null);
}

async function writeCompany(tx: Tx): Promise<void> {
	await tx.organizations.createMany({
		data: {
			id: ORGANIZATION_ID,
			name: "見本フーズ株式会社",
			contact_email: "office@example.com",
			contact_phone: "+81300000000",
			representative_name: owner.name,
			address: "東京都千代田区見本町 1-1",
			created_by: owner.userId,
			created_at: new Date(nowMs - (HISTORY_DAYS + 10) * DAY),
		},
		skipDuplicates: true,
	});
	await tx.members.createMany({
		data: MEMBERS.map(({ id, userId, name, email }) => ({
			id,
			organization_id: ORGANIZATION_ID,
			user_id: userId,
			display_name: name,
			email,
			last_active_at: new Date(nowMs - 3_600_000),
		})),
		skipDuplicates: true,
	});
}

/** 店長は 3 店、スタッフは居酒屋だけ。人によって見える店が変わるのを試せる */
async function writeRoles(tx: Tx): Promise<void> {
	await tx.member_roles.createMany({
		data: MEMBERS.map(({ id, role }) => ({
			id: seedId(`role:${role}`),
			member_id: id,
			role,
			store_id: role === "staff" ? SHOPS[0].storeId : null,
		})),
		skipDuplicates: true,
	});
}

async function writeStore(tx: Tx, shop: Shop): Promise<void> {
	await writeRestaurant(tx, shop);
	const opened = new Date(nowMs - HISTORY_DAYS * DAY);
	const store = {
		restaurant_id: shop.restaurantId,
		display_name: shop.name,
		verification_status: "verified",
		verified_at: new Date(nowMs - (HISTORY_DAYS + 9) * DAY),
		slug: shop.slug,
		status: "active",
		setup_steps: Object.fromEntries(SETUP_STEPS.map((step) => [step, "done"])),
		setup_completed_at: opened,
		info_confirmed_at: new Date(nowMs - 10 * DAY),
	};
	await tx.stores.upsert({
		where: { id: shop.storeId },
		create: {
			...store,
			id: shop.storeId,
			organization_id: ORGANIZATION_ID,
			created_at: new Date(nowMs - (HISTORY_DAYS + 10) * DAY),
			store_settings: { create: {} },
			store_sync: { create: {} },
		},
		update: store,
		select: { id: true },
	});
}

async function writeGuests(tx: Tx, newcomers: readonly SeedGuest[]): Promise<void> {
	await tx.guests.createMany({
		data: [...GUESTS, ...newcomers].map((guest) => ({
			id: guest.id,
			organization_id: ORGANIZATION_ID,
			name: guest.name,
			name_kana: guest.nameKana,
			company: guest.company,
			phone_e164: guest.phoneE164,
			email: guest.email,
			birthday: guest.birthday && new Date(guest.birthday),
			allergies: guest.allergies,
			preferences: guest.preferences,
			note: guest.note,
			tags: guest.tags,
			is_vip: guest.isVip,
			is_blocked: guest.isBlocked,
			blocked_reason: guest.blockedReason,
			marketing_opt_in: guest.marketingOptIn,
			imported_visit_count: guest.importedVisits,
			imported_first_visit_on: guest.importedVisits > 0 ? new Date(nowMs - 700 * DAY) : null,
			imported_last_visit_on: guest.importedVisits > 0 ? new Date(nowMs - 45 * DAY) : null,
			created_at: guest.registeredOn ? new Date(guest.registeredOn) : new Date(nowMs - (HISTORY_DAYS + 5) * DAY),
		})),
	});
}

/** 来店の回数・無断・売上の合計。api の guests.repository.ts の recount と同じ数え方を、会社の全員に */
async function countVisits(tx: Tx): Promise<void> {
	await tx.$executeRaw`
		UPDATE booking.guests t SET visit_count = c.visits, no_show_count = c.no_shows, cancel_count = c.cancels,
			total_spend_amount = c.spend, first_visit_at = c.first_at, last_visit_at = c.last_at
		FROM (
			SELECT r.guest_id, count(*) FILTER (WHERE v.is_visit)::int AS visits,
				count(*) FILTER (WHERE r.status = 'no_show')::int AS no_shows,
				count(*) FILTER (WHERE r.status = 'cancelled' AND r.cancelled_by = 'guest' AND r.confirmed_at IS NOT NULL)::int AS cancels,
				COALESCE(sum(r.bill_amount) FILTER (WHERE v.is_visit), 0)::bigint AS spend,
				min(r.start_at) FILTER (WHERE v.is_visit) AS first_at, max(r.start_at) FILTER (WHERE v.is_visit) AS last_at
			FROM booking.reservations r CROSS JOIN LATERAL (SELECT r.status IN ('seated', 'paid', 'left') AS is_visit) v
			WHERE r.guest_id IS NOT NULL GROUP BY r.guest_id
		) c WHERE t.id = c.guest_id AND t.organization_id = ${ORGANIZATION_ID}::uuid`;
}

async function main(): Promise<void> {
	const prisma = new PrismaService();
	await prisma.onModuleInit();
	const ledger = new LedgerRepository();
	const practice = new PracticeStore(ledger);
	say(`営業日 ${today} を「今日」として作ります`);
	const guests = openGuestBook();
	const made = SHOPS.map((shop) => {
		const result = createDays(shop, guests, { today, nowMs, daysBefore: DAYS_BEFORE[shop.key], daysAfter: 21 });
		say(
			`  ${shop.name}: ${result.days.length} 日・予約 ${result.days.reduce((sum, day) => sum + Object.keys(day.reservations).length, 0)} 件`,
		);
		return { shop, ...result };
	});
	await new BusinessTransaction(prisma).run(
		async (tx) => {
			const images = await readImages(tx);
			await clear(tx);
			await writeCompany(tx);
			for (const shop of SHOPS) await writeStore(tx, shop);
			await writeRoles(tx);
			await writeGuests(tx, guests.newcomers);
			await writePaymentAccount(tx, SHOPS, nowMs);
			for (const { shop, days, events } of made) {
				const { storeId } = shop;
				await practice.write(tx, storeId, days, shop.staff);
				await ledger.writeEvents(tx, storeId, null, events);
				// 記録した時刻を操作の時刻に合わせる。投入した時刻のままだと、全件が「オフライン中の操作」と表示される
				await tx.$executeRaw`
					UPDATE booking.reservation_events SET created_at = occurred_at WHERE store_id = ${storeId}::uuid`;
				for (const [index, { id }] of shop.staff.entries()) {
					await tx.staff.update({
						where: { id },
						data: {
							pin_hash: hashPin(id, index === 0 ? PIN.manager : PIN.staff),
							pin_key_version: SECRET_VERSION,
							pin_updated_at: new Date(nowMs),
						},
						select: { id: true },
					});
				}
				for (const course of shop.courses) {
					await tx.courses.update({
						where: { id: course.id },
						data: { description: course.description, image_paths: images.courses.get(course.id) ?? [] },
						select: { id: true },
					});
				}
				// 予約の明細に、予約した時点のコースの説明文を残す。台帳を書くときは、まだ説明文が無い
				await tx.$executeRaw`
					UPDATE booking.reservation_courses line SET content = course.description
					FROM booking.courses course WHERE course.id = line.course_id AND course.store_id = ${storeId}::uuid`;
				const recentDays = days.filter((day) => day.serviceDate >= addDays(today, -RECENT_DAYS));
				const context: RecordContext = { nowMs, today, days: recentDays, phone: shop.phoneE164 };
				await writeStoreRecords(tx, shop, context);
				await writeStorePage(tx, shop, nowMs);
				const uncategorized = await writeMenus(tx, shop, { nowMs, today, media: images.items });
				if (uncategorized.length > 0) say(`  ${shop.name}: 料理の種類が見つかりません: ${uncategorized.join("・")}`);
				await writePayments(tx, shop, recentDays, nowMs);
				await writeCoupons(tx, shop, context);
				await writeInsights(
					tx,
					{ ...shop, posts: POSTS[shop.key], impressions: IMPRESSIONS[shop.key] },
					{ nowMs, today, days, photoUrl: photoUrlOf(shop, images.items) },
				);
				await writeCalls(tx, shop, context);
				await writeMessages(tx, shop, context);
				if (shop.key === "izakaya") await writeChannel(tx, shop, context);
				// 開いている端末に「初めから読み直す」を伝える。番号を戻すと、前の中身を持ったまま気づけない
				await tx.store_sync.update({
					where: { store_id: storeId },
					data: { last_seq: { increment: 1_000_000 } },
					select: { store_id: true },
				});
			}
			// 投稿者の報酬と振込は店舗をまたぐので、全店の台帳を書いた後に作る
			await writeCampaigns(tx, SHOPS, { nowMs, today, days: new Map(made.map(({ shop, days }) => [shop.key, days])) });
			await countVisits(tx);
			await writeCompanyRecords(tx, SHOPS, nowMs);
		},
		{ timeoutMs: 600_000 },
	);
	// 集計は、画面を開いたときと同じ処理に任せる。最初に開いた人を待たせないよう、ここで済ませておく
	const logger = { error: say } as unknown as AppLoggerService;
	const rollup = new MetricsRollup(new BusinessTransaction(prisma), logger);
	for (const { storeId, restaurantId } of SHOPS) {
		await rollup.refresh({ storeId, restaurantId, timezone: TIME_ZONE }, { isForced: true });
	}
	say("入れ終わりました");
	process.exit(0);
}

main().catch((error: Error) => {
	// 接続文字列が混ざることがあるので、原因の 1 行だけを出す
	process.stderr.write(`${(error.stack ?? String(error)).replace(/postgres(ql)?:\/\/\S+/g, "postgresql://…")}\n`);
	process.exit(1);
});
