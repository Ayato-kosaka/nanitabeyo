import type { MetaFunction } from "react-router";
import { DEMO_PATH, PRICING } from "../../features/lp/config";
import { PageHead, subCtaClass } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/pricing",
		title: "料金",
		description: "予約台帳の料金を掲載するページです。",
		isPublic: PRICING.isVisible,
	});

export default function LpPricing() {
	return (
		<LpFrame>
			<PageHead
				title="料金"
				lead={PRICING.isVisible ? undefined : "料金は準備中です。提供開始までに、このページに掲載します。"}
			/>
			<div className="mx-auto max-w-wrap px-gutter pt-8 pb-section">
				{PRICING.isVisible ? (
					<dl className="border-t border-line-strong">
						{PRICING.rows.map((row) => (
							<div
								key={row.name}
								className="grid gap-1 border-b border-line-strong py-5 md:grid-cols-[280px_1fr] md:gap-8">
								<dt className="font-bold">{row.name}</dt>
								<dd>
									<p className="text-h3 font-bold">{row.price}</p>
									<p className="mt-1 text-ink-2">{row.note}</p>
								</dd>
							</div>
						))}
					</dl>
				) : (
					<a href={DEMO_PATH} data-lp="cta_click" data-lp-id="demo" className={subCtaClass}>
						見本の台帳を無料で操作する
					</a>
				)}
			</div>
		</LpFrame>
	);
}
