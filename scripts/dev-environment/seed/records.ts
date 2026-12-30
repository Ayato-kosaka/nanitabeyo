/** #2194 台帳のまわりの記録（知らせ・申し送り・断った予約・クーポン・広告・つなぎ先・監査）。空の画面を作らないための見本 */
import { createHash } from "node:crypto";
import { couponProgress } from "@shared/domain/coupon";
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
import { useColumns } from "../../../api/src/v1/business/coupons/coupon-rows";
import { MEMBERS, ORGANIZATION_ID, seedId } from "./ids";
import { POSTS, postIdOf } from "./insights";
import type { Shop } from "./shops";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 日本時間の日時 */
const jst = (date: string, hour: number, minute = 0) =>
	Date.parse(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+09:00`);
const dateText = (date: Date) => date.toISOString().slice(0, 10);
const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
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
				const isLost = kind === "changed";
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
			// 受付管理に未達として表示するのは、伝わらないと支障がある通知だけ（予約の変更など）。来店前の確認は対象にならない
			const isUpcoming = r.status === "confirmed" && r.startMs > nowMs && r.startMs - DAY <= nowMs;
			if (r.cancelledMs !== null) send("cancelled", r.cancelledMs);
			else send(isUpcoming && failed.length < 2 ? "changed" : "reminder", r.startMs - DAY);
		}
	}
	await tx.messages.createMany({ data: messages });
	await tx.inbox_items.createMany({ data: failed });
}

export async function writeStoreRecords(tx: Tx, shop: Shop, { nowMs, today }: RecordContext): Promise<void> {
	const { storeId, key } = shop;
	const id = (name: string) => seedId(`${key}:${name}`);
	const note = (index: number, date: string, body: string, writtenMs: number, showUntil: string | null = null) => ({
		id: id(`note:${index}`),
		store_id: storeId,
		service_date: new Date(date),
		show_until: showUntil && new Date(showUntil),
		body,
		is_pinned: index === 0,
		author_name: shop.staff[index % shop.staff.length].name,
		created_by: shop.staff[index % shop.staff.length].id,
		created_at: new Date(writtenMs),
		updated_at: new Date(writtenMs),
	});
	const lastNight = (minute: number) => jst(addDays(today, -1), 22, minute);
	await tx.handover_notes.createMany({
		data: [
			note(0, today, "混雑時のウォークインのお客様には、待ち時間をお伝えしてから受け付けてください。", lastNight(50)),
			note(1, today, "生ビールの樽は18時に交換します。予備は1本です。", lastNight(40)),
			note(
				2,
				addDays(today, -1),
				`${dayText(addDays(today, 3))}の仕込みは朝9時に始めます。シフトを確認してください。`,
				lastNight(10),
				addDays(today, 4),
			),
		],
	});

	await tx.calendar_overrides.createMany({
		data: [-2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]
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
export async function writeChannel(tx: Tx, shop: Shop, { nowMs, today }: RecordContext): Promise<void> {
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
				externalId: "482731",
				reason: "full",
				startMs: jst(addDays(today, 1), 19),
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
			title: "最初の1杯をサービス",
			benefit_kind: "item",
			benefit_minor: 500,
			min_spend_minor: 3000,
			audience: "all",
			...dates,
		},
		{
			title: "はじめての方は会計から10%引き",
			benefit_kind: "percent_off",
			percent_bp: 1000,
			min_spend_minor: 4000,
			audience: "first_visit",
			...dates,
		},
		{
			title: "平日のデザート1品",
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
				const coupon = coupons[index % 3 === 2 ? 1 : 0];
				// 利用済みかどうかは、API と同じ規則で決める（見本だけ別の状態にすると、利用の実績が 0 件のままになる）
				const { state, reason } = couponProgress(
					{
						minSpendMinor: coupon.min_spend_minor,
						validFrom: dateText(coupon.valid_from),
						validUntil: dateText(coupon.valid_until),
					},
					{ status: r.status, serviceDate: r.serviceDate, billMinor: r.billAmount },
				);
				const isUsed = state === "used";
				return {
					id: seedId(`redemption:${r.id}`),
					coupon_id: coupon.id,
					store_id: shop.storeId,
					reservation_id: r.id,
					user_id: r.guestId ?? seedId(`user:guest:${r.id}`),
					status: useColumns(state, r.status === "seated"),
					reject_reason: reason,
					verified_by: isUsed ? "staff" : null,
					bill_minor: r.billAmount,
					visited_at: r.seatedMs === null ? null : new Date(r.seatedMs),
					settled_at: isUsed && r.leftMs !== null ? new Date(r.leftMs) : null,
					created_at: new Date(Math.min(nowMs, r.createdMs)),
				};
			}),
	});
}

/** 投稿の募集。結果の数は insights.ts の記録から集計する。配分と金額は、動作確認のための仮の値 */
export async function writeAds(tx: Tx, shop: Shop, { nowMs }: RecordContext): Promise<void> {
	await tx.rule_versions.createMany({
		data: {
			id: seedId("ads:rule:9002"),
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
	// 手元の API が先に同じ版を登録していることがある
	const { id: ruleId } = await tx.rule_versions.findFirstOrThrow({ where: { version: 9002 }, select: { id: true } });
	const posts = POSTS[shop.key].slice(0, 3).map(({ photo }) => postIdOf(shop, photo));
	const campaigns = [
		{
			title: "年末の宴会コースを知ってもらう",
			message: "3人以上の集まりで使える写真をお願いします",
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
