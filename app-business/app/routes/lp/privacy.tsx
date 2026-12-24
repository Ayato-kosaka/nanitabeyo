import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "個人情報の扱い | なに食べよ お店のかたへ" },
	{ name: "description", content: "お預かりする情報と使い道は、公開の前にこのページに載せます。" },
];

export default function LpPrivacy() {
	return (
		<LpFrame>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h1 className="text-h2 font-heavy">個人情報の扱い</h1>
				<p className="mt-3 max-w-read">お預かりする情報と使い道は、公開の前にこのページに載せます。</p>
				<ul className="mt-10 divide-y divide-line border-y border-line">
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">端末に残るもの</h2>
						<p>共用の端末には、前日から 3 日先までの予約だけを暗号にして残します。</p>
					</li>
				</ul>
			</div>
		</LpFrame>
	);
}
