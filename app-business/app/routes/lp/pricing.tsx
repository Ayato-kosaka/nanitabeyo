import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "料金 | なに食べよ お店のかたへ" },
	{ name: "description", content: "料金は、決まりしだいこのページに載せます。" },
];

export default function LpPricing() {
	return (
		<LpFrame>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h1 className="text-h2 font-heavy">料金</h1>
				<p className="mt-3 max-w-read">料金は、決まりしだいこのページに載せます。</p>
				<ul className="mt-10 divide-y divide-line border-y border-line">
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">いま無料で試せるもの</h2>
						<p>お試しの台帳は、登録もカードも要りません。</p>
					</li>
				</ul>
			</div>
		</LpFrame>
	);
}
