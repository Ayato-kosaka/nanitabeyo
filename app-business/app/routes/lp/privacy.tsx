import { LEAD_PRIVACY_VERSION, LEAD_RETENTION_DAYS } from "@shared/contracts/leads";
import type { MetaFunction } from "react-router";
import { DraftNotice, LegalRows } from "../../features/lp/Legal";
import { draftOf, PRIVACY } from "../../features/lp/legal.server";
import { PageHead } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import type { Route } from "./+types/privacy";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/privacy",
		title: "個人情報の取扱い",
		description: "導入の申込みで入力した情報の利用目的、保存期間、削除の方法と、台帳に登録した情報の取扱いです。",
	});
export const loader = () => ({ draft: draftOf(PRIVACY) });

const [year, month, day] = LEAD_PRIVACY_VERSION.split("-").map(Number);
/** 「申込み」の節を変えたら shared/contracts/leads.ts の LEAD_PRIVACY_VERSION も変える。同意の記録がこの版を指す */
const SECTIONS = [
	{
		title: "導入の申込みで入力した情報",
		rows: [
			[
				"対象の情報",
				"店舗名、お名前、メールアドレス、電話番号、ご相談の内容。申込みの日時と、参照元のサイト名も記録します。",
			],
			["利用目的", "申込みへの回答、導入の相談、導入の案内。ほかの目的には利用しません。"],
			["保存期間", `受付から${LEAD_RETENTION_DAYS}日。期間を過ぎた情報は削除します。`],
			["第三者への提供", "法令に基づく場合を除き、同意なく第三者に提供しません。"],
			["確認・訂正・削除", "申込みへの返信メールで依頼できます。申し込んだ本人であることを確認した後に対応します。"],
		],
	},
	{
		title: "台帳に登録した、お客様の情報",
		rows: [
			["利用目的", "店舗の予約の受付、席の管理、お客様への連絡。"],
			[
				"確認できる範囲",
				"登録した店舗の担当者。役割ごとに、確認できる情報の範囲を設定できます。ほかの店舗には表示されません。",
			],
			[
				"端末に保存する情報",
				"オフラインで利用するため、予約の一部を暗号化して端末に保存します。ログアウトしたときと、利用を停止したときに削除します。",
			],
		],
	},
	{
		title: "このサイトの閲覧の記録",
		rows: [
			[
				"記録する情報",
				"閲覧したページと箇所、選択したボタンの種類、表示にかかった時間、参照元のサイト名、画面の大きさの区分。見本の台帳では、選択した操作の種類を記録します。入力した内容は記録しません。",
			],
			["利用目的", "サイトの内容と表示の速さの改善。"],
			[
				"閲覧者の識別",
				"Cookie と端末の識別子は使用しません。この記録に IP アドレスは含めません。ただし、不正な通信への対策のため、サーバーの通信の記録には IP アドレスが残ります。",
			],
		],
	},
] as const;

export default function LpPrivacy({ loaderData: { draft } }: Route.ComponentProps) {
	return (
		<LpFrame>
			<PageHead title="個人情報の取扱い" lead={`${year}年${month}月${day}日 改定`} />
			<div className="mx-auto grid max-w-wrap gap-12 px-gutter pt-10 pb-section">
				{SECTIONS.map((section) => (
					<section key={section.title}>
						<h2 className="mb-3 text-h3 font-bold">{section.title}</h2>
						<LegalRows rows={section.rows} />
					</section>
				))}
				{draft && (
					<div className="grid gap-12 border-t border-line-strong pt-12">
						<div>
							<h2 className="text-h2 leading-title font-heavy">提供開始までに加える項目</h2>
							<DraftNotice />
						</div>
						{draft.map((section) => (
							<section key={section.title}>
								<h3 className="mb-3 text-h3 font-bold">{section.title}</h3>
								<LegalRows rows={section.rows} />
							</section>
						))}
					</div>
				)}
			</div>
		</LpFrame>
	);
}
