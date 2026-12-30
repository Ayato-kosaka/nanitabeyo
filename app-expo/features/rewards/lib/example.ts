import type { RewardRules } from "@shared/contracts/rewards";
import { applyRate, mulDiv } from "@shared/domain/money";

/** 計算の方法に載せる例。応援 1 件を、投稿 2 件で分ける。成果は、どの店舗でも数える «地図を開いた人» だけ */
const PEOPLE = [6, 4];

export function rewardExample({ creatorRateBp, points, exampleSupportMinor: supportMinor }: RewardRules) {
	const poolMinor = applyRate(supportMinor, creatorRateBp);
	const rows = PEOPLE.map((count, index) => ({
		name: String.fromCharCode(65 + index),
		count,
		points: count * points.map_open,
	}));
	const totalPoints = rows.reduce((sum, row) => sum + row.points, 0);
	return {
		supportMinor,
		poolMinor,
		totalPoints,
		posts: rows.map((row) => ({ ...row, amountMinor: mulDiv([poolMinor, row.points], totalPoints) })),
	};
}
