import type { ReactNode } from "react";
import { env } from "../../../lib/env";
import { LEGAL } from "../config";
import { CONTACT, DEMO, FOOTER_NOTE } from "./copy";
import { IMAGES } from "./images";
import { linkTo, WIDTHS, type Width } from "./ui";
import "./site.css";

/** 掲載する内容が無い間は、下書きの規約への入口を本番に出さない */
const hasLegal = LEGAL.isPublished || env.isDevToolsEnabled;
type Props = {
	/** ページの中の節へ移動するリンクの前に付ける。トップページでは空 */
	home: "" | "/";
	/** 料金の節があるか */
	hasPrice: boolean;
};
type NavItem = readonly [label: string, section: string];
const NAV: readonly NavItem[] = [
	["できること", "solve"],
	["「なに食べよ」とは", "app"],
	["料金", "price"],
	["よくあるご質問", "faq"],
];
const FOOTER_NAV: readonly NavItem[] = [
	["できること", "solve"],
	["「なに食べよ」とは", "app"],
	["予約台帳のデモ", "demo"],
	["機能一覧", "functions"],
	["料金", "price"],
	["ご利用の流れ", "flow"],
	["よくあるご質問", "faq"],
	["お問い合わせ", "contact"],
];
const linksOf = (items: readonly NavItem[], { home, hasPrice }: Props) =>
	items
		.filter(([, section]) => section !== "price" || hasPrice)
		.map(([label, section]) => (
			<a key={section} href={`${home}#${section}`}>
				{label}
			</a>
		));

const Logo = () => (
	<a className="logo" href="/" aria-label="なに食べよ ビジネス">
		<img src={`/lp/${IMAGES.icon.file}`} alt="" width={IMAGES.icon.width} height={IMAGES.icon.height} />
		<b>なに食べよ</b>
		<span>ビジネス</span>
	</a>
);

function Header({ d, ...props }: Props & { d: Width }) {
	const to = { place: "header", isHome: props.home === "" };
	const contact = { href: `${props.home}#contact`, "data-lp": "cta_click", "data-lp-id": "header-contact" };
	if (d === "pc")
		return (
			<header>
				<Logo />
				<nav aria-label="サイト内のページ">
					{linksOf(NAV, props)}
					<a {...linkTo("login", to)}>ログイン</a>
				</nav>
				<div className="header-actions">
					<a className="btn btn-sub" {...contact}>
						お問い合わせ
					</a>
					<a className="btn btn-main" {...linkTo("signup", to)}>
						無料で掲載する
						<i />
					</a>
				</div>
			</header>
		);
	return (
		<header>
			<Logo />
			<a className="btn btn-sub" {...linkTo("login", to)}>
				ログイン
			</a>
			<details className="menu" id="menu">
				<summary aria-label="メニュー">
					<i />
					<i />
					<i />
				</summary>
				<div role="navigation" aria-label="メニュー">
					{linksOf(NAV, props)}
					<a {...contact}>お問い合わせ</a>
					<a {...linkTo("full-demo", to)}>{DEMO.action}</a>
					<a {...linkTo("doc", to)}>{CONTACT.doc[1]}</a>
				</div>
			</details>
		</header>
	);
}

function Footer({ d, ...props }: Props & { d: Width }) {
	const to = { place: "footer", isHome: props.home === "" };
	const login = <a {...linkTo("login", to)}>ログイン</a>;
	return (
		<footer>
			<Logo />
			{d === "pc" && (
				<nav aria-label="サイト内の項目">
					{linksOf(FOOTER_NAV, props)}
					<a {...linkTo("doc", to)}>{CONTACT.doc[1]}</a>
					{login}
				</nav>
			)}
			<nav className="sub-links" aria-label="規約と関連するサイト">
				{d === "sp" && login}
				<a href="/privacy">個人情報の取扱い</a>
				{hasLegal && <a href="/terms">利用規約</a>}
				{hasLegal && <a href="/tokushoho">特定商取引法に基づく表記</a>}
				<a href={env.consumerUrl}>アプリ「なに食べよ」</a>
			</nav>
			<p>{FOOTER_NOTE}</p>
		</footer>
	);
}

/**
 * 店舗向けサイトの枠。静的なページで使うので、リンクは普通の <a>（react-router の Link を使わない）。
 * data-lp は計測（public/lp-measure.js）が読む。
 */
export function SiteFrame({ children, ...props }: Props & { children: ReactNode }) {
	return (
		<>
			<a
				href="#main"
				className="absolute top-2 left-4 z-60 -translate-y-20 rounded-m bg-surface px-4 py-3 font-bold focus:translate-y-0">
				本文へ移動する
			</a>
			{WIDTHS.map((d) => (
				<div key={d} className={`lp lp-${d}`}>
					<Header d={d} {...props} />
				</div>
			))}
			<main id="main">{children}</main>
			{WIDTHS.map((d) => (
				<div key={d} className={`lp lp-${d}`}>
					<Footer d={d} {...props} />
				</div>
			))}
		</>
	);
}

/** スマートフォンの下部に固定するボタン。表示・非表示は public/lp.js が切り替える */
export const BottomBar = () => (
	<div className="lp lp-sp">
		<div className="bottom-bar" id="bottom-bar">
			<a className="btn btn-sub" {...linkTo("full-demo", { place: "fixed" })}>
				{DEMO.action}
			</a>
			<a className="btn btn-main" {...linkTo("signup", { place: "fixed" })}>
				無料で掲載する
				<i />
			</a>
		</div>
	</div>
);
