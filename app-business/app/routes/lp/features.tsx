import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "できること | なに食べよ お店のかたへ" },
	{ name: "description", content: "台帳・店ページ・受付箱が、1 つの画面でつながっています。" },
];

export default function LpFeatures() {
	return (
		<LpFrame>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h1 className="text-h2 font-heavy">できること</h1>
				<p className="mt-3 max-w-read">台帳・店ページ・受付箱が、1 つの画面でつながっています。</p>
				<ul className="mt-10 divide-y divide-line border-y border-line">
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">台帳</h2>
						<p>タイムライン・リスト・フロア・カレンダー。長押しで動かし、間違えたら元に戻せます。</p>
					</li>
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">切れても使える</h2>
						<p>通信が切れても予約を入れられます。つながったときに、ぶつかった 1 件だけを確かめます。</p>
					</li>
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">店ページ</h2>
						<p>営業時間とメニューは 1 回直すだけ。なに食べよの表示と予約の受付の両方に効きます。</p>
					</li>
				</ul>
			</div>
		</LpFrame>
	);
}
