/** #2194 台帳のまわりの記録（知らせ・申し送り・断った予約・クーポン・広告・つなぎ先・監査）。空の画面を作らないための見本 */
import { createHash } from "node:crypto";
import { AGREEMENT_DOCUMENTS } from "@shared/domain/storeAgreements";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { maskRecipient } from "@shared/domain/messaging/contact";
import { renderMessage } from "@shared/domain/messaging/render";
import type { MessageKind, MessageLanguage } from "@shared/domain/messaging/types";
import { messageVars } from "@shared/domain/messaging/vars";
import { addDays } from "@shared/domain/serviceDate";
import type { Prisma } from "../../../shared/prisma/client";
import type { Tx } from "../../../api/src/core/business";
import { hashSecret } from "../../../api/src/core/business/secrets";
import { MEMBERS, ORGANIZATION_ID, randomOf, seedId } from "./ids";
import type { Shop } from "./shops";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const [owner, manager] = MEMBERS;
export type RecordContext = { nowMs: number; today: string; days: readonly LedgerState[]; phone: string };

const isBookedOnWeb = (r: Reservation) => r.source === "store_page" && r.confirmedMs !== null;

/** 近い日の予約に送った知らせ。2 件だけ届かなかったことにする */
export async function writeMessages(tx: Tx, shop: Shop, { nowMs, today, days, phone }: RecordContext): Promise<void> {
	const messages: Prisma.messagesCreateManyInput[] = [];
	const failed: Prisma.inbox_itemsCreateManyInput[] = [];
	for (const state of days) {
		if (state.serviceDate < addDays(today, -7)) continue;
		for (const r of Object.values(state.reservations)) {
			if (!isBookedOnWeb(r) || r.serviceDate !== state.serviceDate) continue;
			const channel = r.guestEmail ? "email" : r.guestPhoneE164 ? "sms" : null;
			if (!channel) continue;
			const send = (kind: MessageKind, sentMs: number) => {
				if (sentMs > nowMs) return;
				const language = (["ja", "en"].includes(r.guestLanguage) ? r.guestLanguage : "en") as MessageLanguage;
				const vars = messageVars(
					{
						guestName: r.guestName,
						storeName: shop.name,
						storePhone: phone,
						storeAddress: shop.address,
						timeZone: "Asia/Tokyo",
						startMs: r.startMs,
						partySize: r.partySize,
						courseNames: (state.courseLines[r.id] ?? []).map((line) => line.name),
						code: r.code,
						url: "https://example.com/r/sample",
					},
					language,
				);
				const { subject, body } = renderMessage({ kind, channel, language }, vars);
				const id = seedId(`message:${kind}:${r.id}`);
				const isLost = kind === "reminder" && failed.length < 2 && r.status === "confirmed" && r.startMs > nowMs;
				messages.push({
					id,
					store_id: shop.storeId,
					reservation_id: r.id,
					kind,
					channel,
					language,
					recipient_masked: maskRecipient(channel, (channel === "email" ? r.guestEmail : r.guestPhoneE164)!),
					subject,
					body,
					dedupe_key: `seed:${id}`,
					status: isLost ? "bounced" : "delivered",
					error_code: isLost ? "address_unknown" : null,
					created_at: new Date(sentMs),
					sent_at: new Date(sentMs + 2_000),
				});
				if (!isLost) return;
				failed.push({
					id: seedId(`inbox:message:${r.id}`),
					store_id: shop.storeId,
					kind: "delivery_failed",
					reservation_id: r.id,
					payload: { code: "call_guest", messageId: id, messageKind: kind, reason: "address_unknown" },
					created_at: new Date(sentMs + 60_000),
				});
			};
			send("confirmed", r.confirmedMs!);
			if (r.cancelledMs === null) send("reminder", r.startMs - DAY);
			else send("cancelled", r.cancelledMs);
		}
	}
	await tx.messages.createMany({ data: messages });
	await tx.inbox_items.createMany({ data: failed });
}

export async function writeStoreRecords(tx: Tx, shop: Shop, { nowMs, today, days }: RecordContext): Promise<void> {
	const { storeId, key } = shop;
	const id = (name: string) => seedId(`${key}:${name}`);
	const note = (index: number, date: string, body: string, isPinned = false, showUntil: string | null = null) => ({
		id: id(`note:${index}`),
		store_id: storeId,
		service_date: new Date(date),
		show_until: showUntil && new Date(showUntil),
		body,
		is_pinned: isPinned,
		author_name: shop.staff[index % shop.staff.length].name,
		created_by: shop.staff[index % shop.staff.length].id,
		created_at: new Date(nowMs - (index + 1) * 3 * HOUR),
	});
	await tx.handover_notes.createMany({
		data: [
			note(0, today, "19 時台は席が埋まっています。飛び込みのお客様には 21 時以降をご案内してください", true),
			note(1, today, "生ビールの樽は 18 時に交換。予備は 1 本"),
			note(2, addDays(today, -1), "年末の仕込みは 28 日の朝から。シフトを確認してください", false, addDays(today, 4)),
		],
	});

	const random = randomOf(`${key}:declined`);
	const reasons = ["full", "full", "full", "full", "arrival_limit", "party_out_of_range", "too_late", "closed_day"];
	const booked = days.flatMap((day) => Object.values(day.reservations).filter(isBookedOnWeb));
	await tx.declined_requests.createMany({
		data: Array.from({ length: key === "hall" ? 90 : 60 }, (_, index) => {
			const daysAgo = Math.floor(random() * 30);
			return {
				store_id: storeId,
				service_date: new Date(addDays(today, -daysAgo + Math.floor(random() * 6))),
				start_minute: 17 * 60 + 30 + Math.floor(random() * 8) * 30,
				party_size: 2 + Math.floor(random() ** 2 * 9),
				source: random() < 0.8 ? "store_page" : "phone",
				reason: reasons[index % reasons.length],
				recovered_reservation_id: index % 5 === 0 ? (booked[Math.floor(random() * booked.length)]?.id ?? null) : null,
				created_at: new Date(nowMs - daysAgo * DAY - Math.floor(random() * 10) * HOUR),
			};
		}),
	});

	await tx.calendar_overrides.createMany({
		data: [-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]
			.map((offset) => addDays(today, offset))
			.flatMap((date) =>
				shop.overridesOn(date).map((item) => ({
					id: id(`override:${date}`),
					store_id: storeId,
					service_date: new Date(date),
					kind: item.kind,
					start_minute: item.startMinute,
					end_minute: item.endMinute,
					note: item.note,
					public_note: item.publicNote,
					created_by: owner.userId,
				})),
			),
	});
	await tx.guest_questions.createMany({
		data: [
			{
				id: id("question:0"),
				store_id: storeId,
				label: "お祝いのメッセージ（お皿に入れる文字）",
				kind: "text",
				sort_order: 0,
			},
			{ id: id("question:1"), store_id: storeId, label: "ベビーカーで来ますか", kind: "yes_no", sort_order: 1 },
		],
	});
	await tx.entry_links.createMany({
		data: [
			{ id: id("link:0"), store_id: storeId, code: `${key}insta`, name: "SNS のプロフィール" },
			{
				id: id("link:1"),
				store_id: storeId,
				code: `${key}card`,
				name: "ショップカード",
				course_id: shop.courses[0].id,
			},
		],
	});
}

/** サイトコントローラーとのつなぎ（お試し）。来月のプランだけ、対応づけが済んでいない */
export async function writeChannel(tx: Tx, shop: Shop, nowMs: number): Promise<void> {
	const connectionId = seedId(`${shop.key}:channel`);
	await tx.channel_connections.create({
		data: {
			id: connectionId,
			store_id: shop.storeId,
			kind: "site_controller",
			adapter: "practice",
			mode: "mock",
			last_success_at: new Date(nowMs - 4 * 60_000),
		},
		select: { id: true },
	});
	const course = shop.courses[0];
	await tx.channel_mappings.createMany({
		data: [
			{
				id: seedId(`${shop.key}:mapping:0`),
				connection_id: connectionId,
				kind: "course",
				external_id: "plan-1",
				external_name: course.name,
				internal_id: course.id,
			},
			{
				id: seedId(`${shop.key}:mapping:1`),
				connection_id: connectionId,
				kind: "course",
				external_id: "plan-x",
				external_name: "記念日のお祝いセット",
				internal_id: null,
			},
		],
	});
	await tx.inbox_items.create({
		data: {
			id: seedId(`${shop.key}:inbox:rejected`),
			store_id: shop.storeId,
			kind: "correction",
			payload: {
				code: "channel_rejected",
				connectionId,
				externalId: "seed-rejected",
				reason: "NO_TABLE",
				media: "グルメサイト",
				startMs: nowMs + 26 * HOUR,
				partySize: 9,
			},
			created_at: new Date(nowMs - 50 * 60_000),
		},
		select: { id: true },
	});
}

/** クーポンと、使った記録 */
export async function writeCoupons(tx: Tx, shop: Shop, { nowMs, today, days }: RecordContext): Promise<void> {
	const dates = { valid_from: new Date(addDays(today, -40)), valid_until: new Date(addDays(today, 60)) };
	const coupons = [
		{
			title: "最初の 1 杯をサービス",
			benefit_kind: "item",
			benefit_minor: 500,
			min_spend_minor: 3000,
			audience: "all",
			...dates,
		},
		{
			title: "はじめての方は会計から 10% 引き",
			benefit_kind: "percent_off",
			percent_bp: 1000,
			min_spend_minor: 4000,
			audience: "first_visit",
			...dates,
		},
		{
			title: "平日のデザート 1 品",
			benefit_kind: "item",
			benefit_minor: 400,
			min_spend_minor: 2000,
			audience: "all",
			is_active: false,
			valid_from: new Date(addDays(today, -90)),
			valid_until: new Date(addDays(today, -41)),
		},
	].map((coupon, index) => ({
		...coupon,
		id: seedId(`${shop.key}:coupon:${index}`),
		store_id: shop.storeId,
		created_by: owner.userId,
	}));
	await tx.coupons.createMany({ data: coupons });
	const booked = days.flatMap((day) =>
		Object.values(day.reservations).filter(
			(r) => isBookedOnWeb(r) && r.serviceDate === day.serviceDate && r.serviceDate >= addDays(today, -30),
		),
	);
	await tx.coupon_redemptions.createMany({
		data: booked
			.filter((_, index) => index % 4 === 0)
			.map((r, index) => {
				const isVisited = ["seated", "paid", "left"].includes(r.status);
				const isGone = ["cancelled", "no_show"].includes(r.status);
				return {
					id: seedId(`redemption:${r.id}`),
					coupon_id: coupons[index % 3 === 2 ? 1 : 0].id,
					store_id: shop.storeId,
					reservation_id: r.id,
					user_id: r.guestId ?? seedId(`user:guest:${r.id}`),
					status: isGone ? "released" : isVisited ? "visited" : "reserved",
					verified_by: isVisited ? "staff" : null,
					bill_minor: isVisited ? r.billAmount : null,
					visited_at: isVisited && r.seatedMs ? new Date(r.seatedMs) : null,
					created_at: new Date(Math.min(nowMs, r.createdMs)),
				};
			}),
	});
}

/** 広告の数字。投稿は一般向けの画面に出さない（消した扱い）。配分と金額は、動作確認のための仮の値 */
export async function writeAds(tx: Tx, shop: Shop, { nowMs, today }: RecordContext): Promise<void> {
	const ruleId = seedId("ads:rule:9002");
	await tx.rule_versions.createMany({
		data: {
			id: ruleId,
			version: 9002,
			platform_rate_bp: 2_000,
			creator_rate_bp: 8_000,
			surcharge_bp: 1_000,
			weights: { map_open: 1, reservation: 5, visit: 10 },
			cap_per_creator_bp: 5_000,
			min_budget_minor: 1_000,
			attribution_days: 14,
			hold_days: 14,
			valid_from: new Date("2026-01-02"),
		},
		skipDuplicates: true,
	});
	const categoryId = "seed-category";
	await tx.dish_categories.createMany({
		data: { id: categoryId, label_en: "Sample", labels: { ja: "見本" }, image_url: "", tags: [] },
		skipDuplicates: true,
	});
	const dishId = seedId(`${shop.key}:dish`);
	await tx.dishes.createMany({
		data: { id: dishId, restaurant_id: shop.restaurantId, category_id: categoryId },
		skipDuplicates: true,
	});
	const posts = [0, 1, 2].map((index) => seedId(`${shop.key}:post:${index}`));
	await tx.dish_media.createMany({
		data: posts.map((id) => ({
			id,
			dish_id: dishId,
			media_path: `seed/${id}`,
			thumbnail_path: `seed/${id}`,
			media_type: "image",
			media_processing_status: "completed",
			thumbnail_processing_status: "completed",
			deleted_at: new Date(nowMs),
		})),
		skipDuplicates: true,
	});
	const campaigns = [
		{
			title: "年末の宴会コースを知ってもらう",
			message: "3 人以上の集まりで使える写真をお願いします",
			status: "active",
			from: -12,
			to: 18,
		},
		{ title: "秋の新しいメニュー", message: null, status: "ended", from: -60, to: -20 },
	].map(({ from, to, ...campaign }, index) => ({
		...campaign,
		id: seedId(`${shop.key}:campaign:${index}`),
		store_id: shop.storeId,
		restaurant_id: shop.restaurantId,
		rule_version_id: ruleId,
		budget_minor: 10_000,
		charge_minor: 11_000,
		starts_at: new Date(nowMs + from * DAY),
		ends_at: new Date(nowMs + to * DAY),
		created_by: owner.userId,
	}));
	await tx.campaigns.createMany({ data: campaigns });
	await tx.campaign_posts.createMany({
		data: campaigns.flatMap(({ id }) =>
			posts.map((post, index) => ({
				campaign_id: id,
				dish_media_id: post,
				creator_user_id: seedId(`user:creator:${index}`),
			})),
		),
	});
	const random = randomOf(`${shop.key}:metrics`);
	// 前日までの 30 日分。当日はまだ集計していない
	const metrics = posts.flatMap((post, postIndex) =>
		Array.from({ length: 30 }, (_, index) => {
			const daysAgo = 30 - index;
			// 広告を始めた日から、見られる数が増える
			const impressions = Math.round((90 - postIndex * 22) * (0.7 + random() * 0.6) * (daysAgo <= 12 ? 3.2 : 1));
			const viewers = Math.round(impressions * (0.6 + random() * 0.15));
			return {
				restaurant_id: shop.restaurantId,
				dish_media_id: post,
				date: new Date(addDays(today, -daysAgo)),
				impressions,
				viewers,
				completes: Math.round(viewers * (0.3 + random() * 0.2)),
				saves: Math.round(viewers * random() * 0.08),
				page_views: Math.round(viewers * (0.1 + random() * 0.08)),
				map_opens: Math.round(viewers * random() * 0.06),
				phone_calls: random() < 0.3 ? 1 : 0,
				site_opens: Math.round(viewers * random() * 0.03),
				reservations: random() < 0.35 ? 1 + Math.floor(random() * 2) : 0,
				visits: random() < 0.25 ? 1 : 0,
			};
		}),
	);
	await tx.daily_metrics.createMany({ data: metrics });
	await tx.daily_store_metrics.createMany({ data: storeMetrics(metrics) });
}

/** 時間帯ごとの表示の比率（0 時台から 23 時台）。昼食と夕食を探す時間に増える */
const HOURLY = [2, 1, 0, 0, 0, 1, 2, 3, 3, 4, 7, 10, 9, 5, 3, 4, 7, 11, 13, 12, 9, 7, 5, 3];
type PostMetrics = Omit<Prisma.daily_metricsCreateManyInput, "date"> & { date: Date };

/** 投稿ごとの集計から、店舗全体の集計を作る。人数は重複を除き、投稿を経ない表示と電話も加える */
function storeMetrics(posts: readonly PostMetrics[]): Prisma.daily_store_metricsCreateManyInput[] {
	const days = new Map<number, PostMetrics[]>();
	for (const row of posts) days.set(row.date.getTime(), [...(days.get(row.date.getTime()) ?? []), row]);
	return [...days.values()].map((rows, index) => {
		const sum = (key: Exclude<keyof PostMetrics, "restaurant_id" | "dish_media_id" | "date" | "updated_at">) =>
			rows.reduce((total, row) => total + (row[key] ?? 0), 0);
		const impressions = sum("impressions");
		const whole = HOURLY.reduce((total, share) => total + share, 0);
		const hourly = HOURLY.map((share) => Math.floor((impressions * share) / whole));
		// 端数は、表示がいちばん多い 18 時台へ寄せて、合計を一致させる
		hourly[18] += impressions - hourly.reduce((total, count) => total + count, 0);
		return {
			restaurant_id: rows[0].restaurant_id,
			date: rows[0].date,
			impressions,
			viewers: Math.round(sum("viewers") * 0.8),
			completes: sum("completes"),
			saves: sum("saves"),
			page_views: sum("page_views") + 12 + (index % 5) * 3,
			map_opens: sum("map_opens") + (index % 4),
			phone_calls: sum("phone_calls") + (index % 3 === 0 ? 1 : 0),
			site_opens: sum("site_opens") + (index % 4),
			reservations: sum("reservations"),
			visits: sum("visits"),
			hourly_impressions: hourly,
		};
	});
}

/** 会社の画面の行。オーナーが足したものを消さないよう、足りない分だけ入れる */
export async function writeCompanyRecords(tx: Tx, shops: readonly Shop[], nowMs: number): Promise<void> {
	const at = (daysAgo: number, hours = 0) => new Date(nowMs - daysAgo * DAY - hours * HOUR);
	await tx.agreements.createMany({
		data: AGREEMENT_DOCUMENTS.map(({ kind, version, body }) => ({
			id: seedId(`agreement:${kind}:${version}`),
			organization_id: ORGANIZATION_ID,
			kind,
			version,
			text_sha256: createHash("sha256").update(body).digest("hex"),
			user_id: owner.userId,
			signer_name: owner.name,
			agreed_at: at(60),
		})),
		skipDuplicates: true,
	});
	await tx.alert_recipients.createMany({
		data: [owner, manager].map((member) => ({
			id: seedId(`alert:${member.role}`),
			organization_id: ORGANIZATION_ID,
			member_id: member.id,
			verified_at: at(59),
			created_by: owner.userId,
		})),
		skipDuplicates: true,
	});
	await tx.devices.createMany({
		data: shops.flatMap((shop) =>
			[
				{ name: "入口のタブレット", kind: "tablet" },
				{ name: "レジ横の端末", kind: "pc" },
			].map((device, index) => ({
				...device,
				id: seedId(`${shop.key}:device:${index}`),
				store_id: shop.storeId,
				max_role: index === 0 ? "staff" : "manager",
				// 誰も知らない鍵。この端末になりすますことはできない
				token_hash: hashSecret(`${shop.key}:${index}:${process.env.BUSINESS_TOKEN_SECRET}`),
				registered_by: owner.userId,
				last_seen_at: at(0, index * 20),
				created_at: at(58),
			})),
		),
		skipDuplicates: true,
	});
	// 監査は消せない表。1 回だけ入れる
	const hasAudit = await tx.audit_logs.count({ where: { organization_id: ORGANIZATION_ID } });
	if (hasAudit > 0) return;
	const [first] = shops;
	const entry = (
		daysAgo: number,
		action: string,
		target: [type: string, id: string],
		who = owner,
		storeId: string | null = first.storeId,
	) => ({
		organization_id: ORGANIZATION_ID,
		store_id: storeId,
		actor_kind: "member",
		actor_id: who.id,
		actor_name: who.name,
		action,
		target_type: target[0],
		target_id: target[1],
		created_at: at(daysAgo),
	});
	await tx.audit_logs.createMany({
		data: [
			entry(60, "organization.created", ["organization", ORGANIZATION_ID], owner, null),
			...shops.map((shop) => entry(60, "store.created", ["store", shop.storeId], owner, shop.storeId)),
			...shops.map((shop) => entry(59, "store.verified", ["store", shop.storeId], owner, shop.storeId)),
			entry(59, "agreement.signed", ["organization", ORGANIZATION_ID], owner, null),
			entry(58, "device.registered", ["device", seedId("izakaya:device:0")]),
			entry(57, "store.hours_changed", ["store", first.storeId], manager),
			entry(55, "payment_policy.published", ["payment_policy", seedId("izakaya:policy:コースの予約")]),
			entry(50, "store.published", ["store", first.storeId]),
			entry(20, "menu.published", ["menu", seedId("izakaya:menu:グランドメニュー")], manager),
			entry(3, "store.calendar_changed", ["store", first.storeId], manager),
		],
	});
}
