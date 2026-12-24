import type { MetaFunction } from "react-router";
import { ApplyForm } from "../../features/lp/ApplyForm";
import { APPLY_PATH, DEMO_PATH, FULL_DEMO_PATH, PLANNED_FEATURES } from "../../features/lp/config";
import { apply, initialBoard, movesBetween } from "../../features/lp/demo/board";
import { DemoBoard } from "../../features/lp/demo/DemoBoard";
import { ctaClass, Photo, Section, Shot, subCtaClass, textLinkClass } from "../../features/lp/parts";
import type { RouteHandle } from "../../root";
import { LpFrame } from "./frame";

export const handle: RouteHandle = { face: "lp-b", isStatic: true };
export const meta: MetaFunction = () => [
	{ title: "なに食べよ 予約台帳 | 飲食店の予約と席の管理" },
	{
		name: "description",
		content:
			"電話・来店・ネットの予約を1つの画面で管理する、飲食店向けの予約台帳です。予約が入るたびに席を割り当て直します。登録せずに、見本の台帳を操作できます。",
	},
];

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
			phone: { src: "/lp/booking-phone.webp", width: 780, height: 1208 },
			alt: "予約の登録画面。6名・19時30分は満席で、代わりに19時、20時、20時15分、20時30分を提案している",
		},
	},
	{
		title: "席の変更を、一覧で確認できる",
		body: "予約が入るたびに席を割り当て直し、変更した予約を理由と一緒に一覧で表示します。変更は1件ずつ元に戻せます。席を固定した予約は変更しません。",
		image: {
			src: "/lp/seating.webp",
			width: 1280,
			height: 742,
			phone: { src: "/lp/seating-phone.webp", width: 780, height: 1040 },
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
			alt: "予約の内容。えび・かにのアレルギーと、子ども椅子の要望が表示されている",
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
		},
	},
] as const;

const STEPS = [
	["アカウントを登録し、店舗を選択する", "掲載済みの店舗は、店名と電話番号で検索できます。"],
	["営業時間と卓を登録する", "卓の数、席数、フロアの配置を登録します。"],
	["今後の予約を登録する", "使用中の台帳を見ながら、これから来店する予約を登録します。"],
	["使用中の台帳と並行して試用する", "使用中の台帳を残したまま、店舗の業務に合うかどうかを確認できます。"],
] as const;

const QUESTIONS = [
	[
		"利用に必要なものは何ですか",
		"インターネットに接続できる iPad またはパソコンです。スマートフォンでも利用できます。専用の機器は必要ありません。",
	],
	[
		"席が自動で変更され、困ることはありませんか",
		"席を固定した予約と、来店中のお客様の席は変更しません。変更した場合は一覧に表示し、1件ずつ元に戻せます。",
	],
	[
		"インターネットの接続が切れた場合は、どうなりますか",
		"台帳の確認と予約の登録を続けられます。接続が戻ると自動で送信し、ほかの予約と重なった場合はお知らせします。",
	],
	[
		"使用中のグルメサイトの予約も反映されますか",
		"現在は反映されません。グルメサイトとの連携は準備中です。それまでは、グルメサイトで受けた予約を台帳に登録していただく必要があります。",
	],
	[
		"レジと連携できますか",
		"現在は連携できません。レジとの連携は準備中です。レジと連携しなくても、台帳の機能は利用できます。",
	],
	[
		"お客様の情報は、ほかの店舗や一般の利用者に表示されますか",
		"表示されません。店舗の中でも、お客様の情報を確認できる担当者を、役割ごとに設定できます。",
	],
	["料金はいくらですか", "料金は、提供開始までにこのサイトに掲載します。見本の台帳は、無料で操作できます。"],
] as const;

// 事前に HTML にするときに 1 回だけ計算する（この結果を画像にして置くと、席割りの規則を変えた日から古くなる）
const sample = apply(initialBoard(), "book", 1);

export default function LpHome() {
	return (
		<LpFrame>
			<section className="mx-auto max-w-wrap px-gutter pt-10 pb-section lg:pt-16">
				<p className="font-bold text-ink-2">飲食店の予約と席の管理</p>
				<h1 className="mt-2 text-hero leading-tight font-heavy">
					<span className="inline-block">予約が入るたび、</span>
					<span className="inline-block">席を組み直す台帳。</span>
				</h1>
				<p className="mt-5 max-w-read text-ink-2">
					電話中に、予約を受けられるかどうかを確認できます。電話・来店・ネットの予約を、1つの画面で管理します。
				</p>
				<div className="mt-7 flex flex-col gap-3 md:flex-row">
					<a href={DEMO_PATH} className={ctaClass}>
						見本の台帳を操作する
					</a>
					<a href={APPLY_PATH} className={subCtaClass}>
						導入を申し込む
					</a>
				</div>
				<p className="mt-3 text-note text-ink-3">
					見本の操作に、登録は必要ありません。iPad・パソコン・スマートフォンのブラウザで動作します。
				</p>
				<div className="mt-10 lg:mt-12">
					<Shot
						isFirst
						src="/lp/ledger-1180.webp"
						srcSet="/lp/ledger-1180.webp 1180w, /lp/ledger-2240.webp 2240w"
						sizes="(min-width: 1200px) 1120px, 95vw"
						width={1180}
						height={820}
						phone={{ src: "/lp/ledger-phone.webp", width: 780, height: 1380 }}
						alt="予約台帳の画面。卓ごとに、時刻の順で予約が並んでいる"
					/>
				</div>
			</section>

			<Section isAlt title="電話中に、空席を探していませんか。">
				<div className="mt-8 grid gap-8 lg:grid-cols-[7fr_5fr] lg:gap-12">
					<div>
						<table className="w-full table-fixed border-collapse text-left">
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
						<p className="mt-4 text-note text-ink-3">グルメサイトとの連携は準備中です。</p>
					</div>
					<Photo
						name="phone"
						widths={[768, 1280]}
						width={1280}
						height={853}
						sizes="(min-width: 1024px) 450px, 100vw"
						alt="開店前のカウンターで、電話の子機を持ちながら、もう片方の手で白紙のノートに書こうとしている手元"
						className="lg:h-full"
					/>
				</div>
			</Section>

			<Section
				title="6名の予約が入ったときの席割りです。"
				lead="6名が座れる卓に、先に2名の予約が入っている場合の例です。2名の予約を空いている卓へ移し、6名の席を確保します。">
				<div className="mt-8">
					{[
						["md:hidden", 24],
						["max-md:hidden", 42],
					].map(([className, slotWidth]) => (
						<DemoBoard
							key={className}
							state={sample.state}
							moves={movesBetween(sample.before, sample.state)}
							slotWidth={Number(slotWidth)}
							label="席割りの例。林 浩二 様（2名）の予約が T7 から T3 へ移動し、T7 に6名の予約が入っている"
							className={`w-fit max-w-full ${className}`}
						/>
					))}
				</div>
				<div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
					<a href={DEMO_PATH} className={subCtaClass}>
						この見本を操作する
					</a>
					<a href={FULL_DEMO_PATH} className={textLinkClass}>
						すべての画面を操作する
					</a>
				</div>
			</Section>

			<Section isAlt id="features" title="予約の受付から当日の席の管理まで、1つの台帳で行えます。">
				<div className="mt-10 grid gap-14 lg:mt-14 lg:gap-20">
					{POINTS.map(({ title, body, image }) => (
						<div key={title} className="grid items-start gap-5 lg:grid-cols-[5fr_7fr] lg:gap-14">
							<div className="lg:pt-6">
								<h3 className="text-h3 leading-title font-bold">{title}</h3>
								<p className="mt-3 text-ink-2">{body}</p>
							</div>
							<div className={image.width / image.height < 1.2 ? "max-w-[480px]" : undefined}>
								<Shot {...image} />
							</div>
						</div>
					))}
				</div>
			</Section>

			<Section title="予約ページとアプリから、予約を受け付けます。">
				<div className="mt-8 grid items-start gap-8 lg:grid-cols-[7fr_5fr] lg:gap-14">
					<div>
						<p className="max-w-read text-ink-2">
							店舗ごとに予約ページを用意します。URL と QR
							コードを、店舗のサイトや店頭で案内できます。日本語・英語・中国語（簡体字・繁体字）・韓国語で表示します。
						</p>
						<p className="mt-5 max-w-read text-ink-2">
							「なに食べよ」は、食べたい料理の写真から店舗を探せる、お客様向けのアプリです。営業時間・メニュー・写真を登録すると、アプリの店舗ページに表示し、空いている時刻の予約を受け付けます。
						</p>
						<p className="mt-5 max-w-read text-ink-2">受け付けた予約は台帳に登録され、席を割り当てます。</p>
					</div>
					<div className="max-w-[360px]">
						<Shot
							src="/lp/guest.webp"
							width={780}
							height={1380}
							alt="お客様がスマートフォンで開く予約ページ。人数・日付・時刻を選択できる"
						/>
					</div>
				</div>
			</Section>

			<Section
				isAlt
				id="status"
				title="準備中の機能があります。"
				lead="次の機能は、まだ利用できません。提供を開始した時点で、この一覧を更新します。">
				<ul className="mt-8 grid gap-x-14 border-t border-line-strong md:grid-cols-2">
					{PLANNED_FEATURES.map((feature) => (
						<li key={feature.name} className="border-b border-line-strong py-4">
							<p className="font-bold">{feature.name}</p>
							<p className="mt-1 text-ink-2">{feature.description}</p>
						</li>
					))}
				</ul>
				<p className="mt-6">
					<a href="/features" className={textLinkClass}>
						すべての機能と提供状況を確認する
					</a>
				</p>
			</Section>

			<Section
				title="導入事例は、まだありません。"
				lead="この台帳を営業で使用している店舗は、まだありません。導入を判断していただくために、実際の画面と、準備中の機能を公開しています。">
				<ul className="mt-6 grid gap-x-8 md:grid-cols-3">
					{[
						[FULL_DEMO_PATH, "すべての画面を操作する", "見本のデータを使い、登録せずに操作できます。"],
						["#status", "準備中の機能を確認する", "現在は利用できない機能も、一覧に掲載しています。"],
						["/privacy", "情報の取扱いを確認する", "保存する情報と、削除の時期を掲載しています。"],
					].map(([href, label, body]) => (
						<li key={href} className="border-t border-line-strong py-4">
							<a href={href} className={textLinkClass}>
								{label}
							</a>
							<p className="text-ink-2">{body}</p>
						</li>
					))}
				</ul>
			</Section>

			<Section isAlt id="flow" title="使用中の台帳を残したまま、試用を始められます。">
				<div className="mt-8 grid items-start gap-10 lg:grid-cols-[7fr_5fr] lg:gap-14">
					<ol className="border-t border-line-strong">
						{STEPS.map(([title, body], index) => (
							<li key={title} className="grid grid-cols-[2rem_1fr] gap-x-3 border-b border-line-strong py-5">
								<span aria-hidden className="text-h3 font-heavy">
									{index + 1}
								</span>
								<div>
									<h3 className="font-bold">{title}</h3>
									<p className="mt-1 text-ink-2">{body}</p>
								</div>
							</li>
						))}
					</ol>
					<Photo
						name="counter"
						widths={[560, 1120]}
						width={1120}
						height={1400}
						sizes="(min-width: 1024px) 450px, 100vw"
						alt="店舗のカウンターに置いたタブレットに、予約台帳の画面が表示されている"
						className="max-lg:aspect-[4/3]"
					/>
				</div>
				<p className="mt-6">
					<a href="/flow" className={textLinkClass}>
						導入の流れを確認する
					</a>
				</p>
			</Section>

			<Section id="faq" title="よくある質問">
				<div className="mt-6 max-w-[800px] border-t border-line-strong">
					{QUESTIONS.map(([question, answer], index) => (
						<details key={question} open={index === 0} className="group border-b border-line-strong">
							<summary className="flex min-h-14 list-none items-center justify-between gap-4 py-3 font-bold [&::-webkit-details-marker]:hidden">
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
			</Section>

			<Section
				isAlt
				id="join"
				title="導入の申込み"
				lead="最初に導入していただく店舗を募集しています。導入の条件と時期は、担当者からメールで案内します。">
				<ApplyForm />
			</Section>
			<script src="/lp.js" type="module" />
		</LpFrame>
	);
}
