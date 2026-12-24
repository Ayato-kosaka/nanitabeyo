import type { MetaFunction } from "react-router";
import { LEGAL } from "../../features/lp/config";
import { DraftNotice, LegalArticles } from "../../features/lp/Legal";
import { draftOf, TERMS } from "../../features/lp/legal.server";
import { PageHead } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import type { Route } from "./+types/terms";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/terms",
		title: "利用規約",
		description: "飲食店向けの予約台帳の利用条件です。",
		isPublic: LEGAL.isPublished,
	});
export const loader = () => ({ articles: draftOf(TERMS) });

export default function LpTerms({ loaderData: { articles } }: Route.ComponentProps) {
	return (
		<LpFrame>
			<PageHead
				title="利用規約"
				lead={
					articles
						? undefined
						: "利用規約は準備中です。提供開始までに、このページに掲載します。見本の台帳は、規約への同意なしで操作できます。"
				}>
				{articles && <DraftNotice />}
			</PageHead>
			<div className="mx-auto max-w-wrap px-gutter pt-10 pb-section">
				{articles && <LegalArticles articles={articles} />}
			</div>
		</LpFrame>
	);
}
