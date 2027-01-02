import type { MetaFunction } from "react-router";
import { DemoLedger } from "../../features/lp/demo/DemoLedger";
import { PageHead, Section, subCtaClass } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import { linkTo } from "../../features/lp/site/ui";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b" };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/demo",
		title: "見本の台帳",
		description: "予約が入ったときと、来店時刻が変わったときの配席を、登録せずに見本の台帳で確認できます。",
	});

export default function LpDemo() {
	return (
		<LpFrame>
			<PageHead
				title="見本の台帳を操作する"
				lead="金曜日の夜、8卓の店舗を想定した見本です。配席は、実際の台帳と同じ処理で計算しています。登録は必要ありません。"
			/>
			<div className="mx-auto max-w-wrap px-gutter pt-8 pb-section">
				<DemoLedger />
			</div>
			<Section
				isAlt
				id="more"
				title="ほかの画面も操作できます。"
				lead="14卓の店舗を想定した台帳で、予約の登録、配席の確認、フロア図、顧客情報、オフラインでの動作を確認できます。">
				<div className="mt-7 flex flex-col gap-3 md:flex-row">
					<a {...linkTo("full-demo")} className={subCtaClass}>
						すべての画面を操作する
					</a>
					<a {...linkTo("apply", { isHome: false })} className={subCtaClass}>
						予約台帳を申し込む
					</a>
				</div>
			</Section>
		</LpFrame>
	);
}
