/** #2197 カードの決まりと、予約ごとの決済の記録。すべて provider = mock（本物のお金は動かない） */
import { createHash } from "node:crypto";
import { buildTerms, type CancellationPolicy, termsToJson, tiersToJson } from "@shared/domain/cancellationFee";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import {
	ANY_BOOKING,
	choosePolicy,
	conditionsToJson,
	POLICY_DEFAULTS,
	type PolicyConditions,
	policyTextLines,
} from "@shared/domain/paymentPolicy";
import type { Prisma } from "../../../shared/prisma/client";
import type { Tx } from "../../../api/src/core/business";
import { textOf } from "../../../api/src/v1/business/payments/booking-payments";
import { FakeGateway } from "../../../api/src/v1/business/payments/gateway/fake.gateway";
import { TIME_ZONE } from "./days";
import { MEMBERS, ORGANIZATION_ID, seedId } from "./ids";
import type { Shop } from "./shops";

const DAY = 86_400_000;
const ACCOUNT = "acct_mock_seed";
/** 模擬の決済事業者で必ず承認されるカード。番号の下 4 桁は CARDS（fake.gateway.ts）と同じ */
const CARDS = [
	{ testCard: "success", brand: "visa", last4: "0003" },
	{ testCard: "success_jcb", brand: "jcb", last4: "0000" },
] as const;

type ProviderObject = Parameters<FakeGateway["write"]>[1];
type ProviderIntent = Extract<ProviderObject, { type: "intent" }>;

/**
 * 模擬の決済事業者の側にある記録（口座・支払い・カード）。これが無いと、口座は接続解除と表示され、
 * 登録済みのカードへの請求と返金も失敗する。行の形は FakeGateway に作らせ、書き込みだけをまとめる。
 */
async function writeProviderObjects(tx: Tx, objects: readonly (readonly [string, ProviderObject])[]): Promise<void> {
	const rows: Prisma.provider_eventsCreateManyInput[] = [];
	const collector = {
		provider_events: {
			upsert: async (row: { create: Prisma.provider_eventsCreateManyInput }) => rows.push(row.create),
		},
	} as unknown as Tx;
	const gateway = new FakeGateway(undefined as never);
	for (const [id, object] of objects) await gateway.write(id, object, collector);
	await tx.provider_events.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
	await tx.provider_events.createMany({ data: rows });
}

type SeedPolicy = {
	id: string;
	name: string;
	priority: number;
	conditions: PolicyConditions;
	policy: CancellationPolicy;
};

function policiesOf(shop: Shop): SeedPolicy[] {
	const base = { amountMinor: null, amountPer: "person" as const, averageSpendMinor: null, basisNote: null };
	const course = (name: string) => shop.courses.find((item) => item.name === name)!.id;
	const rule = (name: string, conditions: Partial<PolicyConditions>, policy: CancellationPolicy) => ({
		id: seedId(`${shop.key}:policy:${name}`),
		name,
		conditions: { ...ANY_BOOKING, ...conditions },
		policy,
	});
	const guarantee = { ...base, ...POLICY_DEFAULTS.course, kind: "card_guarantee" as const };
	const rules = {
		izakaya: () => [rule("コースの予約", { target: "course" }, guarantee)],
		bistro: () => [
			rule(
				"記念日のコース（先払い）",
				{ target: "course", courseIds: [course("記念日のコース")] },
				{ ...guarantee, kind: "prepay" },
			),
			rule("コースの予約", { target: "course" }, guarantee),
			rule(
				"席だけの予約（4 名から）",
				{ target: "seat", minParty: 4 },
				{
					...base,
					...POLICY_DEFAULTS.seat,
					kind: "card_guarantee",
					averageSpendMinor: shop.budget.dinner,
					basisNote: "直近 3 か月の夜の平均",
				},
			),
		],
		hall: () => [rule("10 名からの宴会", { target: "course", minParty: 10 }, guarantee)],
	} satisfies Record<Shop["key"], () => Omit<SeedPolicy, "priority">[]>;
	return rules[shop.key]().map((item, priority) => ({ ...item, priority }));
}

export async function writePaymentAccount(tx: Tx, shops: readonly Shop[], nowMs: number): Promise<void> {
	const id = seedId("payment-account");
	const state = {
		onboarding_status: "active",
		can_charge: true,
		can_payout: true,
		payout_schedule: "monthly",
		synced_at: new Date(nowMs),
	};
	await tx.accounts.upsert({
		where: { id },
		create: { id, organization_id: ORGANIZATION_ID, provider: "mock", provider_account_id: ACCOUNT, ...state },
		update: state,
		select: { id: true },
	});
	await writeProviderObjects(tx, [
		[
			ACCOUNT,
			{
				type: "account",
				id: ACCOUNT,
				isLive: false,
				state: "active",
				canCharge: true,
				canPayout: true,
				requirements: [],
				dueMs: null,
			},
		],
	]);
	await tx.store_accounts.createMany({
		data: shops.map(({ storeId }) => ({ store_id: storeId, account_id: id })),
		skipDuplicates: true,
	});
}

type Paid = { payment: Prisma.paymentsCreateManyInput; refund?: Prisma.refundsCreateManyInput };

export async function writePayments(tx: Tx, shop: Shop, days: readonly LedgerState[], nowMs: number): Promise<void> {
	const { storeId } = shop;
	const rules = policiesOf(shop);
	await tx.reservation_policies.createMany({
		data: rules.map(({ id, name, priority, conditions, policy }) => ({
			id,
			store_id: storeId,
			policy_key: seedId(`${shop.key}:policy-key:${name}`),
			name,
			kind: policy.kind,
			conditions: conditionsToJson(conditions),
			amount_minor: policy.amountMinor,
			amount_per: policy.amountPer,
			cancel_tiers: tiersToJson(policy.tiers),
			no_show_rate_bp: policy.noShowRateBp,
			average_spend_minor: policy.averageSpendMinor,
			basis_note: policy.basisNote,
			priority,
			published_at: new Date(nowMs - 60 * DAY),
		})),
	});

	const paid: Paid[] = [];
	const objects: [string, ProviderObject][] = [];
	const statuses = new Map<string, string>();
	const inbox: Prisma.inbox_itemsCreateManyInput[] = [];
	const seen = new Set<string>();
	/** 来なかった予約の順。いちばん新しいものは 「請求するか決めてください」 のまま残す */
	let noShows = 0;
	for (const state of [...days].reverse()) {
		for (const r of Object.values(state.reservations)) {
			if (seen.has(r.id)) continue;
			seen.add(r.id);
			const lines = state.courseLines[r.id] ?? [];
			const isBookedAhead =
				["store_page", "phone", "staff"].includes(r.source) && r.status !== "hold" && r.status !== "requested";
			const rule = isBookedAhead
				? choosePolicy(rules, {
						serviceDate: r.serviceDate,
						partySize: r.partySize,
						courseIds: lines.flatMap(({ courseId }) => (courseId ? [courseId] : [])),
					})
				: null;
			const total = lines.reduce((sum, line) => sum + (line.unitAmount ?? 0) * line.quantity, 0);
			const terms =
				rule && buildTerms(rule.policy, { partySize: r.partySize, courseTotalMinor: total || null, currency: "JPY" });
			if (rule && terms) record(r, rule, terms);
		}
	}
	const [mains, fees] = [
		paid.filter(({ payment }) => !payment.parent_payment_id),
		paid.filter(({ payment }) => payment.parent_payment_id),
	];
	await tx.payments.createMany({ data: [...mains, ...fees].map(({ payment }) => payment) });
	await tx.refunds.createMany({ data: paid.flatMap(({ refund }) => refund ?? []) });
	await tx.inbox_items.createMany({ data: inbox });
	await writeProviderObjects(tx, objects);
	for (const status of new Set(statuses.values())) {
		await tx.reservations.updateMany({
			where: { id: { in: [...statuses].filter(([, value]) => value === status).map(([id]) => id) } },
			data: { payment_status: status },
		});
	}

	function record(r: Reservation, rule: SeedPolicy, terms: NonNullable<ReturnType<typeof buildTerms>>): void {
		const isPrepay = rule.policy.kind === "prepay";
		const bookedAt = new Date(r.createdMs + 60_000);
		const id = seedId(`payment:${r.id}`);
		const isRefunded = isPrepay && r.status === "cancelled";
		const card = CARDS[Number.parseInt(id[0], 16) % 4 === 0 ? 1 : 0];
		const [customerId, paymentMethodId] = [`cus_mock_${id.slice(0, 12)}`, `pm_mock_${id.slice(0, 12)}`];
		const intentId = `${isPrepay ? "pi" : "seti"}_mock_${id.slice(0, 12)}`;
		const intent = (
			over: Partial<ProviderIntent> & Pick<ProviderIntent, "id" | "paymentId">,
		): [string, ProviderObject] => [
			over.id,
			{
				type: "intent",
				accountId: ACCOUNT,
				kind: "payment",
				state: "succeeded",
				amountMinor: 0,
				capturedMinor: 0,
				refundedMinor: 0,
				feeMinor: 0,
				clientSecret: `${over.id}_secret_mock`,
				customerId,
				paymentMethodId,
				card: { brand: card.brand, last4: card.last4 },
				captureBeforeMs: null,
				failureCode: null,
				refunds: [],
				isManualCapture: false,
				testCard: card.testCard,
				doneKeys: [],
				...over,
			},
		];
		const shown = policyTextLines(
			textOf(
				{
					...rule.policy,
					conditions: {
						...rule.conditions,
						courseIds: [...rule.conditions.courseIds],
						daysOfWeek: [...rule.conditions.daysOfWeek],
					},
				},
				terms,
				{
					storeName: shop.name,
					locale: "ja",
					visit: {
						startMs: r.startMs,
						serviceDate: r.serviceDate,
						timeZone: TIME_ZONE,
						dayEndHour: days[0].settings.dayEndHour,
					},
				},
			),
		).join("\n");
		const agreement = {
			...termsToJson(terms),
			version: 1,
			shown_text: shown,
			shown_text_sha256: createHash("sha256").update(shown).digest("hex"),
			locale: "ja",
			agreed_at: bookedAt.toISOString(),
		};
		const common = {
			store_id: storeId,
			ref_id: r.id,
			account_id: seedId("payment-account"),
			policy_id: rule.id,
			provider: "mock",
			provider_customer_id: customerId,
			provider_payment_method_id: paymentMethodId,
			card_brand: card.brand,
			card_last4: card.last4,
			currency: "JPY",
			terms_snapshot: agreement,
		};
		paid.push({
			payment: {
				...common,
				id,
				purpose: isPrepay ? "reservation_prepay" : "card_guarantee",
				status: isPrepay ? "succeeded" : r.status === "cancelled" ? "released" : "card_saved",
				amount_minor: isPrepay ? terms.baseMinor : 0,
				captured_minor: isPrepay ? terms.baseMinor : 0,
				refunded_minor: isRefunded ? terms.baseMinor : 0,
				...(isPrepay ? { provider_payment_id: intentId } : { provider_setup_id: intentId }),
				agreed_at: bookedAt,
				idempotency_key: `main:${r.id}:1`,
				created_at: bookedAt,
			},
			refund: isRefunded
				? {
						id: seedId(`refund:${r.id}`),
						payment_id: id,
						provider_refund_id: `re_mock_${id.slice(0, 12)}`,
						amount_minor: terms.baseMinor,
						status: "succeeded",
						reason: "guest_cancelled",
						idempotency_key: `seed-refund:${r.id}`,
						created_at: new Date(r.cancelledMs ?? r.createdMs),
					}
				: undefined,
		});
		const refund = {
			id: `re_mock_${id.slice(0, 12)}`,
			refundId: seedId(`refund:${r.id}`),
			amountMinor: terms.baseMinor,
			status: "succeeded",
		} as const;
		objects.push(
			intent({
				id: intentId,
				paymentId: id,
				...(isPrepay
					? { amountMinor: terms.baseMinor, capturedMinor: terms.baseMinor }
					: { kind: "setup", state: "card_saved" }),
				...(isRefunded ? { refundedMinor: terms.baseMinor, refunds: [refund] } : {}),
			}),
			[
				paymentMethodId,
				{ type: "card", testCard: card.testCard, isDetached: !isPrepay && r.status === "cancelled", attempts: 0 },
			],
		);
		statuses.set(
			r.id,
			isRefunded ? "refunded" : isPrepay ? "captured" : r.status === "cancelled" ? "released" : "card_saved",
		);
		if (r.status !== "no_show" || isPrepay) return;
		noShows++;
		if (noShows === 1) {
			statuses.set(r.id, "fee_pending");
			inbox.push({
				id: seedId(`inbox:fee:${r.id}`),
				store_id: storeId,
				kind: "payment",
				reservation_id: r.id,
				payload: {
					code: "fee_decision",
					amountMinor: terms.maxFeeMinor,
					currency: "JPY",
					untilMs: r.startMs + 30 * DAY,
				},
				created_at: new Date(Math.min(nowMs, r.startMs + 14 * 3_600_000)),
			});
			return;
		}
		const isWaived = noShows === 3;
		const at = new Date(r.startMs + 20 * 3_600_000);
		const feeId = seedId(`fee:${r.id}`);
		const feeIntentId = `pi_mock_${feeId.slice(0, 12)}`;
		statuses.set(r.id, isWaived ? "waived" : "fee_paid");
		if (!isWaived) {
			const charged = { amountMinor: terms.maxFeeMinor, capturedMinor: terms.maxFeeMinor };
			objects.push(intent({ id: feeIntentId, paymentId: feeId, ...charged }));
		}
		paid.push({
			payment: {
				...common,
				id: feeId,
				purpose: "cancellation_fee",
				parent_payment_id: id,
				status: isWaived ? "cancelled" : "succeeded",
				amount_minor: terms.maxFeeMinor,
				captured_minor: isWaived ? 0 : terms.maxFeeMinor,
				failure_code: isWaived ? "waived" : null,
				...(isWaived
					? {
							terms_snapshot: {
								...agreement,
								waived_by: MEMBERS[0].userId,
								waived_reason: "体調不良とお電話があったため",
							},
						}
					: { provider_payment_id: feeIntentId }),
				idempotency_key: `fee:${r.id}:1`,
				created_at: at,
				updated_at: at,
			},
		});
	}
}
