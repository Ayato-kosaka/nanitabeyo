/**
 * #2197 投稿の募集の成果の判定と、報酬の分配（正本）。
 *
 * 【設計】
 * - 整数だけで計算し、率は 1/10000。同じ入力なら必ず同じ結果になる（端数は最大剰余法、同点は投稿 ID の順）。
 * - 成果にするのは «地図を開いた・予約した・来店した»。表示や «いいね» は、操作で増やせるので使わない。
 * - 除外した成果は消さずに理由を付けて返す。投稿者に «なぜ数に入らないか» を説明できるようにする。
 * - 上限で余った額は、ほかの投稿者へ回さずに店舗へ返す。回すと、上限の意味が無くなる。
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

/** 登録していない新しい利用者の «地図» が、1 つの投稿に 1 日でこれを超えたら、その日の分をすべて除く */
export const MAX_NEW_ACCOUNTS_PER_DAY = 3;
/** 1 つの投稿の «地図» が、10 分の間にこれを超えた分は除く */
export const BURST = { minutes: 10, count: 10 } as const;

const fromRecord = (reason: string): InvalidReason =>
	reason === "own_store" || reason === "operator" ? reason : "cancelled";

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
		if (outcome.invalidReason !== null) return fromRecord(outcome.invalidReason);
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
	return sorted.map((outcome) => ({ ...outcome, reason: reasonOf(outcome) }));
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
	/** 店舗へ返す額。成果が 0 件なら支払った全額、上限で余ったらその差 */
	refundMinor: number;
	posts: PostReward[];
};

export function settle(input: {
	budgetMinor: number;
	chargeMinor: number;
	rule: RewardRule;
	outcomes: readonly JudgedOutcome[];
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
	const shares = splitByWeight(
		poolMinor,
		rows.map(({ postId, points }) => ({ id: postId, weight: points })),
	);
	for (const row of rows) {
		const count = REWARD_KINDS.reduce((all, kind) => all + row.counts[kind], 0);
		const share = shares.get(row.postId) ?? 0;
		row.amountMinor = rule.capPerOutcomeMinor === null ? share : Math.min(share, rule.capPerOutcomeMinor * count);
	}
	if (rule.capPerCreatorBp !== null) {
		const cap = applyRate(poolMinor, rule.capPerCreatorBp);
		for (const creator of new Set(rows.map(({ creatorUserId }) => creatorUserId))) {
			const own = rows.filter(({ creatorUserId }) => creatorUserId === creator);
			if (own.reduce((all, { amountMinor }) => all + amountMinor, 0) <= cap) continue;
			const limited = splitByWeight(
				cap,
				own.map(({ postId, amountMinor }) => ({ id: postId, weight: amountMinor })),
			);
			for (const row of own) row.amountMinor = limited.get(row.postId) ?? 0;
		}
	}
	const distributedMinor = rows.reduce((all, { amountMinor }) => all + amountMinor, 0);
	return {
		poolMinor,
		distributedMinor,
		refundMinor: distributedMinor === 0 ? chargeMinor : poolMinor - distributedMinor,
		posts: rows,
	};
}
