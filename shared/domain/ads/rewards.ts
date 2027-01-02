/**
 * #2197 投稿の募集の成果の判定と、報酬の分配（正本）。
 *
 * 【設計】
 * - 整数だけで計算し、率は 1/10000。同じ入力なら必ず同じ結果になる（端数は最大剰余法、同点は投稿 ID の順）。
 * - 成果にするのは «地図を開いた・予約した・来店した»。表示や «いいね» は、操作で増やせるので使わない。
 * - 除外した成果は消さずに理由を付けて返す。投稿者に «なぜ数に入らないか» を説明できるようにする。
 * - 投稿者 1 人の上限を超えた分は、上限に達していないほかの投稿者へ、成果に応じて配分し直す。
 *   対象が残らないときの残額だけを店舗へ返す。運営が受け取る額には加えない（#2280 の決定）。
 */
import { applyRate, mulDiv } from "../money";

export const REWARD_KINDS = ["map_open", "reservation", "visit"] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];
export type RewardWeights = Readonly<Record<RewardKind, number>>;

export type RewardRule = {
	creatorRateBp: number;
	surchargeBp: number;
	weights: RewardWeights;
	capPerOutcomeMinor: number | null;
	capPerCreatorBp: number | null;
};

/** 規則の版の `weights`。書かれていない種類は 0 点（成果にしない） */
export function parseWeights(value: unknown): RewardWeights {
	const found = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
	const weightOf = (kind: RewardKind) => {
		const weight = found[kind];
		return typeof weight === "number" && Number.isSafeInteger(weight) && weight > 0 ? weight : 0;
	};
	return { map_open: weightOf("map_open"), reservation: weightOf("reservation"), visit: weightOf("visit") };
}

/** 店舗が支払う額。予算に、サービス利用料の率を足す */
export const chargeOf = (budgetMinor: number, rule: Pick<RewardRule, "surchargeBp">): number =>
	budgetMinor + applyRate(budgetMinor, rule.surchargeBp, "ceil");
/** 投稿者への報酬の総額の上限 */
export const poolOf = (budgetMinor: number, rule: Pick<RewardRule, "creatorRateBp">): number =>
	applyRate(budgetMinor, rule.creatorRateBp);

export const INVALID_REASONS = [
	"self",
	"own_store",
	"repeat",
	"new_account",
	"burst",
	"cancelled",
	"operator",
] as const;
export type InvalidReason = (typeof INVALID_REASONS)[number];

export type Outcome = {
	id: string;
	kind: RewardKind;
	postId: string;
	creatorUserId: string;
	/** 同じ人かを見分ける値（利用者か顧客の ID）。分からなければ null */
	actorKey: string | null;
	/** その人が、募集した店舗の関係者か */
	isStoreMember: boolean;
	/** 登録していない利用者で、その端末の利用開始から 1 日以内 */
	isNewAccount: boolean;
	atMs: number;
	/** 店舗の時刻での日付 */
	date: string;
	/** 記録の側で既に付いている理由（取り消し・運営の判断） */
	invalidReason: string | null;
};
export type JudgedOutcome = Outcome & { reason: InvalidReason | null };
/** 判定の済んだ成果のうち、分配と画面に使う項目。確定した後は、確定時に保存した内容から作る */
export type CountedOutcome = Pick<JudgedOutcome, "id" | "kind" | "postId" | "creatorUserId" | "atMs" | "reason">;

/** 登録していない新しい利用者の «地図» が、1 つの投稿に 1 日でこれを超えたら、その日の分をすべて除く */
export const MAX_NEW_ACCOUNTS_PER_DAY = 3;
/** 1 つの投稿の «地図» が、10 分の間にこれを超えた分は除く */
export const BURST = { minutes: 10, count: 10 } as const;

/** 数えてよい成果かどうかを、時刻の順に決める */
export function judgeOutcomes(outcomes: readonly Outcome[]): JudgedOutcome[] {
	const sorted = [...outcomes].sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : 1));
	const newPerDay = new Map<string, number>();
	const dayKey = (outcome: Outcome) => `${outcome.postId}:${outcome.date}`;
	for (const outcome of sorted) {
		if (outcome.kind !== "map_open" || !outcome.isNewAccount) continue;
		newPerDay.set(dayKey(outcome), (newPerDay.get(dayKey(outcome)) ?? 0) + 1);
	}
	const seen = new Set<string>();
	const recent = new Map<string, number[]>();
	const reasonOf = (outcome: Outcome): InvalidReason | null => {
		if (outcome.invalidReason !== null && outcome.invalidReason !== "operator") {
			return outcome.invalidReason === "own_store" ? "own_store" : "cancelled";
		}
		if (outcome.actorKey !== null && outcome.actorKey === outcome.creatorUserId) return "self";
		if (outcome.isStoreMember) return "own_store";
		if (outcome.actorKey !== null) {
			const key = `${outcome.kind}:${outcome.actorKey}:${outcome.date}`;
			if (seen.has(key)) return "repeat";
			seen.add(key);
		}
		if (outcome.kind !== "map_open") return null;
		if (outcome.isNewAccount && (newPerDay.get(dayKey(outcome)) ?? 0) > MAX_NEW_ACCOUNTS_PER_DAY) return "new_account";
		const times = (recent.get(outcome.postId) ?? []).filter((at) => outcome.atMs - at < BURST.minutes * 60_000);
		if (times.length >= BURST.count) return "burst";
		recent.set(outcome.postId, [...times, outcome.atMs]);
		return null;
	};
	// 運営が除いた成果も、ほかの成果の判定には数える。数えないと、除いた人の同じ日の 2 回目や、集中した分が有効になる
	return sorted.map((outcome) => {
		const reason = reasonOf(outcome);
		return { ...outcome, reason: outcome.invalidReason === "operator" ? "operator" : reason };
	});
}

/** `total` を重みで分ける。端数は余りの大きい順（同じなら ID の順）に 1 ずつ足し、合計を必ず `total` にする */
export function splitByWeight(total: number, parts: readonly { id: string; weight: number }[]): Map<string, number> {
	const sum = parts.reduce((all, { weight }) => all + weight, 0);
	const result = new Map(parts.map(({ id }) => [id, 0]));
	if (sum === 0 || total === 0) return result;
	const rows = parts.map(({ id, weight }) => ({
		id,
		amount: mulDiv([total, weight], sum),
		rest: (BigInt(total) * BigInt(weight)) % BigInt(sum),
	}));
	let left = total - rows.reduce((all, { amount }) => all + amount, 0);
	rows.sort((a, b) => (a.rest === b.rest ? (a.id < b.id ? -1 : 1) : a.rest > b.rest ? -1 : 1));
	for (const row of rows) {
		const isExtra = left > 0 && row.rest > 0n;
		if (isExtra) left -= 1;
		result.set(row.id, row.amount + (isExtra ? 1 : 0));
	}
	return result;
}

export type PostReward = {
	postId: string;
	creatorUserId: string;
	counts: Record<RewardKind, number>;
	points: number;
	amountMinor: number;
};
export type Settlement = {
	poolMinor: number;
	distributedMinor: number;
	/** 店舗へ返す額。分配する相手がいなければ支払った全額、配分し直しても残った分があればその額 */
	refundMinor: number;
	posts: PostReward[];
};

type Part = { id: string; weight: number; limit: number };
/** `total` を重みで分ける。上限を超えた分は、上限に達していない相手へ配分し直す。相手が残らなければ、その分は余る */
function splitWithin(total: number, parts: readonly Part[]): Map<string, number> {
	const result = new Map(parts.map(({ id }) => [id, 0]));
	let [left, open] = [total, parts];
	for (;;) {
		const shares = splitByWeight(left, open);
		const isOver = ({ id, limit }: Part) => (shares.get(id) ?? 0) > limit;
		const over = open.filter(isOver);
		if (over.length === 0) {
			for (const [id, amount] of shares) result.set(id, amount);
			return result;
		}
		for (const { id, limit } of over) {
			result.set(id, limit);
			left -= limit;
		}
		open = open.filter((part) => !isOver(part));
	}
}
const sumOf = (values: readonly number[]) => values.reduce((all, value) => all + value, 0);

export function settle(input: {
	budgetMinor: number;
	chargeMinor: number;
	rule: RewardRule;
	outcomes: readonly Pick<CountedOutcome, "kind" | "postId" | "creatorUserId" | "reason">[];
}): Settlement {
	const { budgetMinor, chargeMinor, rule, outcomes } = input;
	const poolMinor = poolOf(budgetMinor, rule);
	const posts = new Map<string, PostReward>();
	for (const { reason, postId, creatorUserId, kind } of outcomes) {
		if (reason !== null || rule.weights[kind] === 0) continue;
		const post = posts.get(postId) ?? {
			postId,
			creatorUserId,
			counts: { map_open: 0, reservation: 0, visit: 0 },
			points: 0,
			amountMinor: 0,
		};
		post.counts[kind] += 1;
		post.points += rule.weights[kind];
		posts.set(postId, post);
	}
	const rows = [...posts.values()].sort((a, b) => (a.postId < b.postId ? -1 : 1));
	// 投稿者ごとに分けてから、その人の投稿ごとに分ける。上限は «1 人» に掛かる
	const capMinor = rule.capPerCreatorBp === null ? poolMinor : applyRate(poolMinor, rule.capPerCreatorBp);
	const creators = [...new Set(rows.map(({ creatorUserId }) => creatorUserId))].map((id) => {
		const own = rows
			.filter(({ creatorUserId }) => creatorUserId === id)
			.map(({ postId, points, counts }) => ({
				id: postId,
				weight: points,
				limit: rule.capPerOutcomeMinor === null ? poolMinor : rule.capPerOutcomeMinor * sumOf(Object.values(counts)),
			}));
		return {
			id,
			own,
			weight: sumOf(own.map(({ weight }) => weight)),
			limit: Math.min(capMinor, sumOf(own.map(({ limit }) => limit))),
		};
	});
	const shares = splitWithin(poolMinor, creators);
	const amounts = new Map(creators.flatMap(({ id, own }) => [...splitWithin(shares.get(id) ?? 0, own)]));
	for (const row of rows) row.amountMinor = amounts.get(row.postId) ?? 0;
	const distributedMinor = sumOf(rows.map(({ amountMinor }) => amountMinor));
	return {
		poolMinor,
		distributedMinor,
		refundMinor: distributedMinor === 0 ? chargeMinor : poolMinor - distributedMinor,
		posts: rows,
	};
}
