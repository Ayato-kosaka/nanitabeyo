import type { MetaFunction } from "react-router";
import { LEGAL } from "../../features/lp/config";
import { DraftNotice, LegalRows } from "../../features/lp/Legal";
import { draftOf, TOKUSHOHO } from "../../features/lp/legal.server";
import { PageHead } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import type { Route } from "./+types/tokushoho";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/tokushoho",
		title: "特定商取引法に基づく表記",
		description: "飲食店向けの予約台帳の、事業者の情報と取引の条件です。",
		isPublic: LEGAL.isPublished,
	});
export const loader = () => ({ rows: draftOf(TOKUSHOHO) });

export default function LpTokushoho({ loaderData: { rows } }: Route.ComponentProps) {
	return (
		<LpFrame>
			<PageHead
				title="特定商取引法に基づく表記"
				lead={rows ? undefined : "準備中です。提供開始までに、このページに掲載します。"}>
				{rows && <DraftNotice />}
			</PageHead>
			<div className="mx-auto max-w-wrap px-gutter pt-10 pb-section">{rows && <LegalRows rows={rows} />}</div>
		</LpFrame>
	);
}
