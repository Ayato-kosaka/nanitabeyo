import type { ReactNode } from "react";
import { PRICING } from "../../features/lp/config";
import { env } from "../../lib/env";

/**
 * 店舗向けサイトの枠。静的なページで使うので、リンクは普通の <a>（react-router の Link を使わない）。
 */
const NAV = [
	["/features", "機能"],
	...(PRICING.isVisible ? ([["/pricing", "料金"]] as const) : []),
	["/flow", "導入の流れ"],
	["/#faq", "よくある質問"],
] as const;
const link = "inline-flex min-h-tap min-w-tap items-center hover-fine:underline underline-offset-4";

export function LpFrame({ children }: { children: ReactNode }) {
	return (
		<>
			<header className="border-b border-line">
				<div className="mx-auto flex max-w-wrap flex-wrap items-center gap-x-8 px-gutter py-2">
					<a href="/" className={`${link} gap-2 font-bold whitespace-nowrap`}>
						<img src="/icons/icon-192.png" alt="" width={32} height={32} className="rounded-s" />
						なに食べよ 予約台帳
					</a>
					<nav
						aria-label="サイト内のページ"
						className="flex gap-x-4 max-md:-mx-2 max-md:order-last max-md:w-full max-md:text-note">
						{NAV.map(([href, label]) => (
							<a key={href} href={href} className={`${link} justify-center`}>
								{label}
							</a>
						))}
					</nav>
					<a href="/login" className={`${link} ml-auto font-bold`}>
						ログイン
					</a>
				</div>
			</header>
			<main id="main">{children}</main>
			<footer className="border-t border-line bg-canvas-alt">
				<div className="mx-auto max-w-wrap px-gutter py-8 text-note text-ink-3">
					<ul className="flex flex-wrap gap-x-6 text-ink">
						{[
							["/terms", "利用規約"],
							["/privacy", "個人情報の取扱い"],
							[env.consumerUrl, "「なに食べよ」アプリ（お客様向け）"],
						].map(([href, label]) => (
							<li key={href}>
								<a href={href} className={link}>
									{label}
								</a>
							</li>
						))}
					</ul>
					<p className="mt-4">写真はイメージです。画面に表示している店舗・予約・お客様の情報は、すべて見本です。</p>
				</div>
			</footer>
		</>
	);
}
