import type { ReactNode } from "react";
import { APPLY_HASH, FULL_DEMO_PATH } from "../config";
import { fillPrice, type PriceText } from "../pricing";
import { IMAGES, type ImageName } from "./images";
import { type FeatureId, isPreparing, PREPARING_TAG } from "./preparing";

/** pc は幅 1024px 以上、sp はそれより狭い画面。もう一方は display: none になり、読み上げの対象からも外れる */
export type Width = "pc" | "sp";
export const WIDTHS = ["pc", "sp"] as const;
/** price は、料金の設定が無い場合に null */
export type BlockProps = { d: Width; price: PriceText | null };

/** 提供の準備中の機能に付ける札。準備中でなければ、何も表示しない */
export const SoonTag = ({ of }: { of: FeatureId }) =>
	isPreparing(of) && <span className="tag is-soon">{PREPARING_TAG}</span>;

/** 改行（|）・強調（*…*）・途中で改行しない範囲（~…~）を含む文 */
export function Rich({ text, price }: { text: string; price?: PriceText | null }): ReactNode {
	const filled = price ? fillPrice(text, price) : text;
	return filled
		.split(/(\*[^*]+\*|~[^~]+~|\|)/)
		.filter(Boolean)
		.map((part, index) => {
			if (part === "|") return <br key={index} />;
			if (/^\*.+\*$/.test(part))
				return (
					<em key={index}>
						<Rich text={part.slice(1, -1)} />
					</em>
				);
			if (/^~.+~$/.test(part))
				return (
					<span key={index} className="nowrap">
						{part.slice(1, -1)}
					</span>
				);
			return part;
		});
}

/** もう一方の幅で、画像を取得しないための指定（1px の空の画像） */
const OTHER_WIDTH = { sp: "(min-width: 1024px)", pc: "(max-width: 1023px)" } as const;
const EMPTY = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

/** 最初の画面に入る画像だけ、その幅を firstAt に指定する。ほかは、近くまでスクロールした時に読み込む */
export function Pic({
	name,
	className,
	firstAt,
	isDecorative,
}: {
	name: ImageName;
	className?: string;
	firstAt?: Width;
	/** 同じ内容が、すぐ近くの文に書いてある画像 */
	isDecorative?: boolean;
}) {
	const image: { file: string; width: number; height: number; source: string; alt?: string } = IMAGES[name];
	const img = (
		<img
			src={`/lp/${image.file}`}
			alt={isDecorative ? "" : (image.alt ?? "")}
			width={image.width}
			height={image.height}
			className={className}
			loading={firstAt ? undefined : "lazy"}
			decoding={firstAt ? undefined : "async"}
			fetchPriority={firstAt && image.source !== "person" ? "high" : undefined}
			data-media={image.source === "app" && name !== "search" ? "dish" : undefined}
		/>
	);
	if (!firstAt) return img;
	return (
		<picture>
			<source media={OTHER_WIDTH[firstAt]} srcSet={EMPTY} />
			{img}
		</picture>
	);
}
type FrameProps = { name: ImageName; firstAt?: Width };
export const Phone = ({ name, firstAt, className = "" }: FrameProps & { className?: string }) => (
	<div className={`phone ${className}`}>
		<Pic name={name} firstAt={firstAt} />
	</div>
);
export const Tablet = ({ name, firstAt }: FrameProps) => (
	<div className="tablet">
		<Pic name={name} firstAt={firstAt} />
	</div>
);

/** 申込みフォームの「ご用件」。public/lp.js が、選択されたリンクの種別をフォームに設定する */
export const LEAD_TYPES = {
	ask: "お問い合わせ",
	estimate: "見積もりの依頼",
	apply: "予約台帳の申し込み",
	pos: "POS連携の相談",
	doc: "資料の請求",
} as const;
export type LeadType = keyof typeof LEAD_TYPES;
/** 行き先。値は、計測（public/lp-measure.js）に記録する名前 */
const PATHS = { signup: "/login?mode=signup", login: "/login", "full-demo": FULL_DEMO_PATH, sim: "#sim" } as const;
export type Target = LeadType | keyof typeof PATHS;
const isLead = (to: Target): to is LeadType => to in LEAD_TYPES;

/** place は、節の外（ヘッダーなど）にあるリンクの、計測の名前の先頭に付ける */
export function linkTo(to: Target, { place, isHome = true }: { place?: string; isHome?: boolean } = {}) {
	return {
		href: isLead(to) ? (isHome ? APPLY_HASH : `/?type=${to}${APPLY_HASH}`) : PATHS[to],
		"data-lead-type": isLead(to) ? to : undefined,
		"data-lp": "cta_click",
		"data-lp-id": place ? `${place}-${to}` : to,
	};
}
export const Button = ({
	to,
	kind = "btn-sub",
	href,
	children,
}: {
	to: Target;
	kind?: "btn-main" | "btn-sub";
	/** 幅によって、移動する位置が異なる場合だけ指定する */
	href?: `#${string}`;
	children: ReactNode;
}) => (
	<a className={`btn ${kind}`} {...linkTo(to)} {...(href && { href })}>
		{children}
		<i />
	</a>
);
export const TextLink = ({ to, children }: { to: Target; children: ReactNode }) => (
	<a className="text-link" {...linkTo(to)}>
		{children}
		<i />
	</a>
);

/** スマートフォンで、条件・一覧などの詳しい内容を折りたたむ欄 */
export const Fold = ({ id, title, children }: { id?: string; title: ReactNode; children: ReactNode }) => (
	<details className="fold" id={id}>
		<summary>
			<span>{title}</span>
			<i />
		</summary>
		<div>{children}</div>
	</details>
);

/** 節の境目の曲線。色は、隣の節の色 */
export const Wave = ({ at, color }: { at: "top" | "bottom"; color: "coral" | "sand" | "white" | "peach" }) => (
	<svg className={`wave at-${at}`} viewBox="0 0 1440 150" preserveAspectRatio="none" aria-hidden>
		<path
			className={`fill-lp-${color}`}
			d={
				at === "top"
					? "M0 0H1440V40C1260 130 1010 140 740 84S220 10 0 70Z"
					: "M0 74C190 116 420 150 640 146C900 142 1110 60 1440 22V150H0Z"
			}
		/>
	</svg>
);
