import type { MetaFunction } from "react-router";
import { APPLY_PATH, DEMO_PATH, FEATURE_GROUPS } from "../../features/lp/config";
import { ctaClass, PageHead, StatusLabel, subCtaClass } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/features",
		title: "機能と提供状況",
		description:
			"予約台帳、予約の受付、顧客情報、店舗ページの機能の一覧です。利用できる機能と準備中の機能を掲載しています。",
	});

export default function LpFeatures() {
	return (
		<LpFrame>
			<PageHead
				title="機能と提供状況"
				lead="利用できる機能と、準備中の機能を掲載しています。準備中の機能は、提供を開始した時点で更新します。"
			/>
			<div className="mx-auto grid max-w-wrap gap-14 px-gutter pt-10 pb-section lg:pt-14">
				{FEATURE_GROUPS.map((group) => (
					<section key={group.title} id={group.id} className="scroll-mt-20 gap-x-14 lg:grid lg:grid-cols-[200px_1fr]">
						<h2 className="text-h3 font-bold">{group.title}</h2>
						<ul className="border-t border-line-strong max-lg:mt-3">
							{group.features.map((feature) => (
								<li
									key={feature.name}
									className="grid grid-cols-[1fr_auto] items-start gap-x-4 gap-y-1 border-b border-line-strong py-4 md:grid-cols-[240px_1fr_auto] md:gap-x-8">
									<h3 className="font-bold">{feature.name}</h3>
									<p className="text-ink-2 max-md:order-last max-md:col-span-2">{feature.description}</p>
									<StatusLabel status={feature.status} />
								</li>
							))}
						</ul>
					</section>
				))}
				<div className="flex flex-col gap-3 md:flex-row">
					<a href={DEMO_PATH} data-lp="cta_click" data-lp-id="demo" className={ctaClass}>
						見本の台帳を操作する
					</a>
					<a href={APPLY_PATH} data-lp="cta_click" data-lp-id="apply" className={subCtaClass}>
						導入を申し込む
					</a>
				</div>
			</div>
		</LpFrame>
	);
}
