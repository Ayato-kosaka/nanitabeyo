import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "利用規約 | なに食べよ お店のかたへ" },
	{ name: "description", content: "規約の本文は、公開の前にこのページに載せます。" },
];

export default function LpTerms() {
	return (
		<LpFrame>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h1 className="text-h2 font-heavy">利用規約</h1>
				<p className="mt-3 max-w-read">規約の本文は、公開の前にこのページに載せます。</p>
			</div>
		</LpFrame>
	);
}
