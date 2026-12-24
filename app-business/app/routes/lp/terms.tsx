import type { MetaFunction } from "react-router";
import { PageHead } from "../../features/lp/parts";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "利用規約 | なに食べよ 予約台帳" },
	{ name: "description", content: "予約台帳の利用規約を掲載するページです。" },
	{ name: "robots", content: "noindex" },
];

export default function LpTerms() {
	return (
		<LpFrame>
			<PageHead
				title="利用規約"
				lead="利用規約は準備中です。提供開始までに、このページに掲載します。見本の台帳は、規約への同意なしで操作できます。"
			/>
			<div className="pb-section" />
		</LpFrame>
	);
}
