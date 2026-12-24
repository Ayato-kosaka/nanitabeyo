import type { ReactNode } from "react";

/**
 * 店向けの紹介ページの枠。JS を載せないので、リンクは普通の <a>（react-router の Link を使わない）。
 */
const NAV = [
	["/features", "できること"],
	["/pricing", "料金"],
	["/flow", "使い始めるまで"],
] as const;
const link = "inline-flex min-h-tap min-w-tap items-center justify-center";

export function LpFrame({ children }: { children: ReactNode }) {
	return (
		<>
			<header className="border-b border-line">
				<div className="mx-auto flex max-w-wrap flex-wrap items-center gap-x-6 px-gutter py-2">
					<a href="/" className={`${link} gap-2 font-bold`}>
						<img src="/icons/icon-192.png" alt="" width={32} height={32} className="rounded-s" />
						なに食べよ <span className="font-normal">お店のかたへ</span>
					</a>
					<nav aria-label="紹介の中の移動" className="flex gap-x-4 max-md:order-last max-md:w-full max-md:text-note">
						{NAV.map(([href, label]) => (
							<a key={href} href={href} className={link}>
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
				<div className="mx-auto flex max-w-wrap flex-wrap gap-x-6 px-gutter py-6 text-note">
					<a href="/terms" className={link}>
						利用規約
					</a>
					<a href="/privacy" className={link}>
						個人情報の扱い
					</a>
					<a href="/login" className={link}>
						ログイン
					</a>
				</div>
			</footer>
		</>
	);
}

export const ctaClass =
	"inline-flex min-h-[52px] items-center justify-center rounded-m bg-cta px-6 text-section font-bold text-on-cta hover-fine:bg-cta-press";
