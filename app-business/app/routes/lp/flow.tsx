import type { MetaFunction } from "react-router";
import { APPLY_PATH, FULL_DEMO_PATH } from "../../features/lp/config";
import { ctaClass, PageHead, Photo, Section, subCtaClass } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/flow",
		title: "導入の流れ",
		description: "アカウントの登録から、店舗の設定、本人確認、ネット予約の公開までの手順です。",
	});

const STEPS = [
	{
		title: "導入を申し込む",
		body: "店舗名、お名前、メールアドレスを入力してください。導入の条件と時期を、担当者からメールで案内します。",
	},
	{
		title: "アカウントを登録し、店舗を選択する",
		body: "店名または電話番号で店舗を検索します。見つからない場合は、店舗の情報を入力して登録を申請できます。",
	},
	{
		title: "店舗の本人確認を行う",
		body: "店舗の関係者であることを、店舗の電話番号、公式サイト、または書類で確認します。",
	},
	{
		title: "営業時間、卓、ネット予約の条件を登録する",
		body: "入力した内容は途中で保存されます。中断しても、続きから再開できます。",
	},
	{
		title: "使用中の台帳と並行して試用する",
		body: "今後の予約を登録し、使用中の台帳を残したまま、店舗の業務に合うかどうかを確認します。",
	},
	{
		title: "ネット予約を公開する",
		body: "予約ページの URL と QR コードを発行します。公開した後も、受付の停止と再開を選択できます。",
	},
] as const;

const PREPARATIONS = [
	["端末", "インターネットに接続できる iPad またはパソコン。スマートフォンでも利用できます。"],
	["卓の情報", "卓の数、席数、フロアの配置。"],
	["営業の情報", "営業時間、定休日、予約を受け付ける人数と時刻。"],
	["今後の予約", "これから来店する予約の日時、人数、お客様のお名前と連絡先。"],
] as const;

export default function LpFlow() {
	return (
		<LpFrame>
			<PageHead title="導入の流れ" lead="申込みから、ネット予約を公開するまでの手順です。" />
			<section id="steps" className="mx-auto max-w-wrap px-gutter pt-10 pb-section lg:pt-14">
				<ol className="max-w-[800px] border-t border-line-strong">
					{STEPS.map(({ title, body }, index) => (
						<li key={title} className="grid grid-cols-[2rem_1fr] gap-x-3 border-b border-line-strong py-6">
							<span aria-hidden className="text-h3 font-heavy">
								{index + 1}
							</span>
							<div>
								<h2 className="text-h3 font-bold">{title}</h2>
								<p className="mt-2 max-w-read text-ink-2">{body}</p>
							</div>
						</li>
					))}
				</ol>
			</section>
			<Section isAlt id="prepare" title="準備していただくもの">
				<div className="mt-8 grid items-start gap-10 lg:grid-cols-[7fr_5fr] lg:gap-14">
					<dl className="border-t border-line-strong">
						{PREPARATIONS.map(([name, body]) => (
							<div key={name} className="grid gap-1 border-b border-line-strong py-4 md:grid-cols-[160px_1fr] md:gap-6">
								<dt className="font-bold">{name}</dt>
								<dd className="text-ink-2">{body}</dd>
							</div>
						))}
					</dl>
					<Photo
						name="tables"
						widths={[800, 1600]}
						width={1600}
						height={900}
						sizes="(min-width: 1024px) 450px, 100vw"
						alt="開店前の飲食店の客席。大きさの違う木の卓が並んでいる"
					/>
				</div>
				<div className="mt-10 flex flex-col gap-3 md:flex-row">
					<a href={APPLY_PATH} data-lp="cta_click" data-lp-id="apply" className={ctaClass}>
						導入を申し込む
					</a>
					<a href={FULL_DEMO_PATH} data-lp="cta_click" data-lp-id="full-demo" className={subCtaClass}>
						登録せずに見本を操作する
					</a>
				</div>
			</Section>
		</LpFrame>
	);
}
