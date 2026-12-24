import type { MetaFunction } from "react-router";
import { ApplyForm } from "../../features/lp/ApplyForm";
import { APPLY_PATH, DEMO_PATH, FULL_DEMO_PATH, PLANNED_FEATURES } from "../../features/lp/config";
import { HeroBoard } from "../../features/lp/demo/HeroBoard";
import { ctaClass, Photo, Section, Shot, subCtaClass, textLinkClass } from "../../features/lp/parts";
import { lpMeta } from "../../features/lp/seo";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () =>
	lpMeta({
		path: "/",
		description:
			"電話・来店・ネットの予約を1つの画面で管理する、飲食店向けの予約台帳です。予約が入るたびに席を割り当て直します。登録せずに、見本の台帳を操作できます。",
	});

const SCENES = [
	["電話を受けながら、ノートで空席を探す", "日付・人数・時刻を選択すると、予約を受けられるかどうかを表示します"],
	["4名席に2名の予約があり、6名の予約を断る", "先に入っている予約の席を変更して、6名の席を確保します"],
	["ネットで受けた予約を、ノートに書き写す", "予約ページとアプリで受けた予約が、台帳に登録されます"],
] as const;

const POINTS = [
	{
		title: "電話中に、受けられる時刻を案内できる",
		body: "人数と時刻を選択すると、空席の有無を表示します。満席の場合は、受けられる前後の時刻と、短い滞在時間での受付を提案します。",
		image: {
			src: "/lp/booking.webp",
			width: 1104,
			height: 1088,
			alt: "予約の登録画面。6名・19時30分は満席で、代わりに19時、20時、20時15分、20時30分を提案している",
		},
	},
	{
		title: "席の変更を、一覧で確認できる",
		body: "予約が入るたびに席を割り当て直し、変更した予約を理由と一緒に一覧で表示します。変更は1件ずつ元に戻せます。席を固定した予約は変更しません。",
		image: {
			src: "/lp/seating-phone.webp",
			width: 780,
			height: 1040,
			alt: "席割りの変更点の一覧。移動した予約と取り消した予約が、変更前と変更後の卓と一緒に並んでいる",
		},
	},
	{
		title: "お客様の情報を、予約と一緒に確認できる",
		body: "アレルギー、要望、これまでの来店が、予約の画面に表示されます。担当者が替わっても、同じ情報を確認しながら対応できます。",
		image: {
			src: "/lp/detail.webp",
			width: 760,
			height: 744,
			alt: "予約の内容。えび・かにのアレルギーと、時刻、人数、卓が表示されている",
		},
	},
	{
		title: "通信が切れても、予約を登録できる",
		body: "オフラインの間も、台帳の確認と予約の登録を続けられます。ほかの受付と重なる可能性があるため、電話での案内のしかたも表示します。接続が戻ると、自動で送信します。",
		image: {
			src: "/lp/offline.webp",
			width: 956,
			height: 1184,
			alt: "オフラインでの予約の登録画面。仮で受けられることと、お客様への伝え方が表示されている",
			fill: "bottom",
		},
	},
] as const;

const VIEWS = [
	["タイムライン", "卓ごとに、時刻の順で確認する"],
	["リスト", "来店の順に、予約を確認する"],
	["フロア", "店舗の配置図で、空席を確認する"],
	["カレンダー", "月ごとに、予約の件数を確認する"],
] as const;

const STEPS = [
	["アカウントを登録し、店舗を選択する", "掲載済みの店舗は、店名と電話番号で検索できます。"],
	["営業時間と卓を登録する", "卓の数、席数、フロアの配置を登録します。"],
	["今後の予約を登録する", "使用中の台帳を見ながら、これから来店する予約を登録します。"],
	["使用中の台帳と並行して試用する", "使用中の台帳を残したまま、店舗の業務に合うかどうかを確認できます。"],
] as const;

const AFTER_APPLY = [
	"担当者が、申込みの内容を確認します。",
	"入力したメールアドレス宛てに、導入の条件と時期を案内します。",
	"導入が決まった後に、アカウントの登録方法を案内します。",
] as const;

const QUESTIONS = [
	[
		"devices",
		"利用に必要なものは何ですか",
		"インターネットに接続できる iPad またはパソコンです。スマートフォンでも利用できます。専用の機器は必要ありません。",
	],
	[
		"auto-move",
		"席が自動で変更され、困ることはありませんか",
		"席を固定した予約と、来店中のお客様の席は変更しません。変更した場合は一覧に表示し、1件ずつ元に戻せます。",
	],
	[
		"offline",
		"インターネットの接続が切れた場合は、どうなりますか",
		"台帳の確認と予約の登録を続けられます。接続が戻ると自動で送信し、ほかの予約と重なった場合はお知らせします。",
	],
	[
		"gourmet",
		"使用中のグルメサイトの予約も反映されますか",
		"現在は反映されません。グルメサイトとの連携は準備中です。それまでは、グルメサイトで受けた予約を台帳に登録していただく必要があります。",
	],
	[
		"pos",
		"レジと連携できますか",
		"現在は連携できません。レジとの連携は準備中です。レジと連携しなくても、台帳の機能は利用できます。",
	],
	[
		"guest-data",
		"お客様の情報は、ほかの店舗や一般の利用者に表示されますか",
		"表示されません。店舗の中でも、お客様の情報を確認できる担当者を、役割ごとに設定できます。",
	],
	["price", "料金はいくらですか", "料金は、提供開始までにこのサイトに掲載します。見本の台帳は、無料で操作できます。"],
] as const;

export default function LpHome() {
	return (
		<LpFrame>
			<section id="top" className="mx-auto max-w-wrap px-gutter pt-10 pb-section lg:pt-16">
				<div className="grid items-center gap-10 lg:grid-cols-[1fr_minmax(0,578px)] lg:gap-12">
					<div>
						<p className="font-bold text-ink-2">飲食店の予約と席の管理</p>
						<h1 className="mt-3 text-hero leading-tight font-heavy lg:max-[1159px]:text-[34px]">
							<span className="inline-block">予約が入るたび、</span>
							<span className="inline-block">席を組み直す台帳。</span>
						</h1>
						<p className="mt-5 max-w-read text-ink-2">
							電話中に、予約を受けられるかどうかを確認できます。電話・来店・ネットの予約を、1つの画面で管理します。
						</p>
						<div className="mt-8 flex flex-col gap-3 md:flex-row lg:max-[1159px]:flex-col">
							<a href={DEMO_PATH} data-lp="cta_click" data-lp-id="demo" className={ctaClass}>
								見本の台帳を操作する
							</a>
							<a href={APPLY_PATH} data-lp="cta_click" data-lp-id="apply" className={subCtaClass}>
								導入を申し込む
							</a>
						</div>
						<p className="mt-3 text-note text-ink-3">
							見本の操作に、登録は必要ありません。iPad・パソコン・スマートフォンのブラウザで動作します。
						</p>
					</div>
					<HeroBoard />
				</div>
			</section>

			<section id="scene" className="scroll-mt-16 bg-canvas-alt lg:grid lg:grid-cols-2">
				<Photo
					name="phone"
					widths={[768, 1280]}
					width={1280}
					height={853}
					sizes="(min-width: 1024px) 50vw, 100vw"
					alt="開店前のカウンターで、電話の子機を持ちながら、もう片方の手で白紙のノートに書こうとしている手元"
					className="h-full max-h-[320px] rounded-none lg:max-h-none"
				/>
				<div className="px-gutter py-section lg:max-w-[600px] lg:pl-14">
					<h2 className="text-h2 leading-title font-heavy">電話中に、空席を探していませんか。</h2>
					<table className="mt-8 w-full table-fixed border-collapse text-left">
						<thead>
							<tr className="border-b border-line-strong">
								<th scope="col" className="py-3 pr-4 font-bold text-ink-3">
									現在
								</th>
								<th scope="col" className="py-3 pl-4 font-bold">
									導入後
								</th>
							</tr>
						</thead>
						<tbody>
							{SCENES.map(([before, after]) => (
								<tr key={before} className="border-b border-line-strong align-top">
									<td className="py-4 pr-4 text-ink-3">{before}</td>
									<td className="py-4 pl-4 font-bold">{after}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</section>

			<Section id="features" title="予約の受付から当日の席の管理まで、1つの台帳で行えます。">
				<div className="mt-10 grid gap-x-10 gap-y-12 md:grid-cols-2 lg:mt-14 lg:gap-y-16">
					{POINTS.map(({ title, body, image }) => (
						<div key={title}>
							<div className="aspect-square overflow-hidden rounded-l bg-canvas-alt p-5 md:p-8">
								<Shot fill="top" {...image} />
							</div>
							<h3 className="mt-6 text-h3 leading-title font-bold">{title}</h3>
							<p className="mt-2 text-ink-2">{body}</p>
						</div>
					))}
				</div>
			</Section>

			<section id="views" className="scroll-mt-16 bg-canvas-dark text-on-dark">
				<div className="mx-auto max-w-wrap px-gutter py-section">
					<h2 className="max-w-[22em] text-h2 leading-title font-heavy">
						営業中の席と予約を、1つの画面で確認できます。
					</h2>
					<ul className="mt-8 grid grid-cols-2 gap-x-6 gap-y-5 md:grid-cols-4 md:gap-x-8">
						{VIEWS.map(([name, body]) => (
							<li key={name}>
								<p className="font-bold">{name}</p>
								<p className="text-on-dark-2">{body}</p>
							</li>
						))}
					</ul>
					<div className="mt-10">
						<Shot
							src="/lp/ledger-1180.webp"
							srcSet="/lp/ledger-1180.webp 1180w, /lp/ledger-2240.webp 2240w"
							sizes="(min-width: 1200px) 1120px, 95vw"
							width={1180}
							height={820}
							phone={{ src: "/lp/ledger-phone.webp", width: 780, height: 1380 }}
							alt="予約台帳のタイムライン。卓ごとに、時刻の順で予約が並んでいる"
							className="border-0"
						/>
					</div>
					<p className="mt-6">
						<a
							href={FULL_DEMO_PATH}
							data-lp="cta_click"
							data-lp-id="full-demo"
							className="inline-flex min-h-[52px] w-full items-center justify-center rounded-m bg-surface px-6 text-section font-bold text-ink hover-fine:bg-surface-3 md:w-auto">
							すべての画面を操作する
						</a>
					</p>
				</div>
			</section>

			<Section id="booking" title="予約ページとアプリから、予約を受け付けます。">
				<div className="mt-8 grid items-center gap-10 lg:grid-cols-[1fr_360px] lg:gap-24">
					<dl className="border-t border-line-strong">
						{[
							[
								"店舗の予約ページ",
								"店舗ごとに予約ページを用意します。URL と QR コードを、店舗のサイトや店頭で案内できます。日本語・英語・中国語（簡体字・繁体字）・韓国語で表示します。",
							],
							[
								"「なに食べよ」アプリ",
								"食べたい料理の写真から店舗を探せる、お客様向けのアプリです。営業時間・メニュー・写真を登録すると、アプリの店舗ページに表示し、空いている時刻の予約を受け付けます。",
							],
							["台帳への登録", "受け付けた予約は台帳に登録され、席を割り当てます。書き写す必要はありません。"],
						].map(([name, body]) => (
							<div key={name} className="border-b border-line-strong py-6">
								<dt className="text-h3 font-bold">{name}</dt>
								<dd className="mt-2 max-w-read text-ink-2">{body}</dd>
							</div>
						))}
					</dl>
					<div className="mx-auto w-full max-w-[320px] rounded-[36px] border-[6px] border-ink">
						<Shot
							src="/lp/guest.webp"
							width={780}
							height={1380}
							alt="お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"
							className="aspect-[780/1325] rounded-[30px] border-0 object-cover"
						/>
					</div>
				</div>
			</Section>

			<Section isAlt id="flow" title="使用中の台帳を残したまま、試用を始められます。">
				<ol className="mt-10 grid gap-x-8 gap-y-8 md:grid-cols-2 lg:grid-cols-4">
					{STEPS.map(([title, body], index) => (
						<li
							key={title}
							className="grid grid-cols-[2.5rem_1fr] border-t-2 border-ink pt-4 lg:grid-cols-1 lg:content-start">
							<span aria-hidden className="row-span-2 text-h2 leading-tight font-heavy lg:row-span-1">
								{index + 1}
							</span>
							<h3 className="font-bold max-lg:mt-1 lg:mt-2">{title}</h3>
							<p className="mt-1 text-ink-2">{body}</p>
						</li>
					))}
				</ol>
				<p className="mt-8">
					<a href="/flow" className={textLinkClass}>
						導入の流れを確認する
					</a>
				</p>
			</Section>

			<Section
				id="status"
				title="申込みの前に、確認していただきたいこと"
				lead="この台帳を営業で使用している店舗は、まだありません。導入を判断していただくために、実際の画面と、準備中の機能を公開しています。">
				<h3 className="mt-10 text-h3 font-bold">準備中の機能</h3>
				<ul className="mt-3 grid gap-x-14 border-t border-line-strong md:grid-cols-2">
					{PLANNED_FEATURES.map((feature) => (
						<li key={feature.name} className="border-b border-line-strong py-3">
							<p className="font-bold">{feature.name}</p>
							<p className="text-ink-2">{feature.description}</p>
						</li>
					))}
				</ul>
				<p className="mt-5 flex flex-wrap gap-x-8">
					<a href="/features" className={textLinkClass}>
						すべての機能と提供状況を確認する
					</a>
					<a href="/privacy" className={textLinkClass}>
						個人情報の取扱いを確認する
					</a>
				</p>
			</Section>

			<section id="faq" className="scroll-mt-16 bg-canvas-alt">
				<div className="mx-auto grid max-w-wrap gap-6 px-gutter py-section lg:grid-cols-[4fr_8fr] lg:gap-14">
					<h2 className="text-h2 leading-title font-heavy">よくある質問</h2>
					<div className="border-t border-line-strong">
						{QUESTIONS.map(([id, question, answer], index) => (
							<details key={id} id={id} open={index === 0} className="group border-b border-line-strong">
								<summary className="flex min-h-16 list-none items-center justify-between gap-4 py-3 font-bold [&::-webkit-details-marker]:hidden">
									{question}
									<svg
										aria-hidden
										viewBox="0 0 20 20"
										className="size-5 shrink-0 fill-none stroke-current stroke-2 group-open:rotate-180">
										<path d="m5 8 5 5 5-5" />
									</svg>
								</summary>
								<p className="max-w-read pb-5 text-ink-2">{answer}</p>
							</details>
						))}
					</div>
				</div>
			</section>

			<section id="join" className="scroll-mt-16">
				<div className="mx-auto grid max-w-wrap gap-10 px-gutter py-section lg:grid-cols-[5fr_7fr] lg:gap-16">
					<div>
						<h2 className="text-h2 leading-title font-heavy">導入の申込み</h2>
						<p className="mt-4 text-ink-2">最初に導入していただく店舗を募集しています。</p>
						<h3 className="mt-8 font-bold">申込みの後の流れ</h3>
						<ol className="mt-3 grid gap-3 text-ink-2">
							{AFTER_APPLY.map((text, index) => (
								<li key={text} className="grid grid-cols-[1.5rem_1fr]">
									<span aria-hidden className="font-bold text-ink">
										{index + 1}
									</span>
									{text}
								</li>
							))}
						</ol>
						<Photo
							name="counter"
							widths={[560, 1120]}
							width={1120}
							height={1400}
							sizes="(min-width: 1024px) 430px, 100vw"
							alt="店舗のカウンターに置いたタブレットに、予約台帳の画面が表示されている"
							className="mt-10 aspect-[4/3] object-[50%_45%] max-lg:hidden"
						/>
					</div>
					<ApplyForm />
				</div>
			</section>
			<script src="/lp.js" type="module" />
		</LpFrame>
	);
}
