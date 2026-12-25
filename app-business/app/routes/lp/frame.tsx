import type { ReactNode } from "react";
import { APPLY_PATH, DEMO_PATH, LEGAL, PRICING } from "../../features/lp/config";
import { env } from "../../lib/env";

/**
 * 店舗向けサイトの枠。静的なページで使うので、リンクは普通の <a>（react-router の Link を使わない）。
 * data-lp は計測（public/lp-measure.js）が読む。
 */
const NAV = [
	["/features", "機能"],
	...(PRICING.isVisible ? ([["/pricing", "料金"]] as const) : []),
	["/flow", "導入の流れ"],
	["/#faq", "よくある質問"],
] as const;
/** 掲載する内容が無い間は、準備中のページへの入口を出さない */
const hasLegal = LEGAL.isPublished || env.isDevToolsEnabled;
const FOOTER = [
	["サービス", [...NAV.filter(([href]) => href !== "/#faq"), [DEMO_PATH, "見本の台帳"]]],
	[
		"サポート",
		[
			["/#faq", "よくある質問"],
			[APPLY_PATH, "導入の申込み"],
			["/login", "ログイン"],
		],
	],
	[
		"規約",
		[
			...(hasLegal ? [["/terms", "利用規約"]] : []),
			["/privacy", "個人情報の取扱い"],
			...(hasLegal ? [["/tokushoho", "特定商取引法に基づく表記"]] : []),
		],
	],
	["お客様向け", [[env.consumerUrl, "「なに食べよ」アプリ"]]],
] as const;
const link = "inline-flex min-h-tap min-w-tap items-center underline-offset-4 hover-fine:underline";

export function LpFrame({ children }: { children: ReactNode }) {
	return (
		<>
			<a
				href="#main"
				className="absolute top-2 left-4 z-20 -translate-y-20 rounded-m bg-surface px-4 py-3 font-bold focus:translate-y-0">
				本文へ移動する
			</a>
			<header className="sticky top-0 z-10 border-b border-line bg-surface">
				<div className="mx-auto flex h-16 max-w-wrap items-center gap-x-3 px-gutter md:gap-x-8">
					<a href="/" className="flex min-h-tap items-center gap-2 whitespace-nowrap" aria-label="なに食べよ 予約台帳">
						<img src="/icons/icon-192.png" alt="" width={36} height={36} className="rounded-m" />
						<span className="leading-tight font-bold">
							<span className="block text-badge">なに食べよ</span>
							予約台帳
						</span>
					</a>
					<nav aria-label="サイト内のページ" className="hidden gap-x-6 md:flex">
						{NAV.map(([href, label]) => (
							<a key={href} href={href} className={`${link} justify-center`}>
								{label}
							</a>
						))}
					</nav>
					<a href="/login" className={`${link} ml-auto justify-center font-bold max-md:hidden`}>
						ログイン
					</a>
					<a
						href={APPLY_PATH}
						data-lp="cta_click"
						data-lp-id="header-apply"
						className="inline-flex min-h-tap items-center rounded-m bg-cta px-4 font-bold whitespace-nowrap text-on-cta hover-fine:bg-cta-press max-md:ml-auto max-md:px-3">
						導入を申し込む
					</a>
					<details id="menu" className="group relative -mr-2 md:hidden">
						<summary
							aria-label="メニュー"
							className="flex size-tap list-none items-center justify-center rounded-m [&::-webkit-details-marker]:hidden">
							<svg aria-hidden viewBox="0 0 24 24" className="size-6 fill-none stroke-current stroke-2">
								<path d="M4 7h16M4 12h16M4 17h16" className="group-open:hidden" />
								<path d="m6 6 12 12M18 6 6 18" className="not-group-open:hidden" />
							</svg>
						</summary>
						<nav
							aria-label="メニュー"
							className="absolute top-full right-0 mt-2 grid w-60 rounded-m border border-line-strong bg-surface py-2 shadow-e2">
							{[...NAV, [DEMO_PATH, "見本の台帳"], ["/login", "ログイン"]].map(([href, label]) => (
								<a key={href} href={href} className="flex min-h-12 items-center px-4 font-bold">
									{label}
								</a>
							))}
						</nav>
					</details>
				</div>
			</header>
			<main id="main">{children}</main>
			<footer className="border-t border-line bg-surface">
				<div className="mx-auto max-w-wrap px-gutter pt-12 pb-10 text-note text-ink-3">
					<div className="grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-4">
						{FOOTER.map(([title, links]) => (
							<nav key={title} aria-label={title}>
								<p className="font-bold text-ink">{title}</p>
								<ul className="mt-1 text-ink-2">
									{links.map(([href, label]) => (
										<li key={href}>
											<a href={href} className={link}>
												{label}
											</a>
										</li>
									))}
								</ul>
							</nav>
						))}
					</div>
					<p className="mt-8 border-t border-line pt-6">
						写真はイメージです。画面に表示している店舗・予約・お客様の情報は、すべて見本です。
					</p>
				</div>
			</footer>
			<script
				type="module"
				src="/lp-measure.js"
				data-site="business"
				data-endpoint={`${env.apiBaseUrl}/v1/lp/events`}
			/>
		</>
	);
}
