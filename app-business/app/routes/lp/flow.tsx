import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "使い始めるまで | なに食べよ お店のかたへ" },
	{ name: "description", content: "登録した日から、練習用の台帳が使えます。" },
];

export default function LpFlow() {
	return (
		<LpFrame>
			<div className="mx-auto max-w-wrap px-gutter py-section">
				<h1 className="text-h2 font-heavy">使い始めるまで</h1>
				<p className="mt-3 max-w-read">登録した日から、練習用の台帳が使えます。</p>
				<ul className="mt-10 divide-y divide-line border-y border-line">
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">1. 登録</h2>
						<p>店をさがして選ぶと、住所と営業時間が入ります。</p>
					</li>
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">2. 練習</h2>
						<p>いまの台帳と並べて、練習用の店で試せます。</p>
					</li>
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">3. 店の本人確認</h2>
						<p>店の電話に自動音声で番号をお伝えします。</p>
					</li>
					<li className="grid gap-1 py-5 md:grid-cols-[240px_1fr] md:gap-8">
						<h2 className="text-h3 font-bold">4. 切り替え</h2>
						<p>予約と顧客を取り込んで、始める日を決めます。</p>
					</li>
				</ul>
			</div>
		</LpFrame>
	);
}
