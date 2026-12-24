import type { MetaFunction } from "react-router";
import type { RouteHandle } from "../../root";
import { ctaClass, LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "なに食べよ お店のかたへ | 予約台帳と店ページ" },
	{
		name: "description",
		content:
			"電話・ネット・グルメサイトの予約を 1 枚の台帳に。通信が切れても使えます。登録せずに、いますぐ触って確かめられます。",
	},
];

export default function LpHome() {
	return (
		<LpFrame>
			<section className="mx-auto grid max-w-wrap gap-8 px-gutter py-section">
				<h1 className="max-w-[18em] text-hero leading-tight font-heavy">電話を受けながら、片手で入る予約台帳。</h1>
				<p className="max-w-read">
					電話・ネット・グルメサイトの予約が 1
					枚に並びます。通信が切れても、入れる・動かす・お通しするはそのまま。つながると自動で送ります。
				</p>
				<div className="flex flex-wrap items-center gap-x-6 gap-y-3">
					<a href="/app/demo/ledger" className={ctaClass}>
						登録せずに台帳を触る
					</a>
					<a
						href="/login?mode=signup"
						className="inline-flex min-h-tap items-center font-bold underline underline-offset-4">
						お店を登録する
					</a>
				</div>
			</section>
		</LpFrame>
	);
}
