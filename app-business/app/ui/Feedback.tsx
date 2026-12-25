import { Check } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { isApiError } from "../lib/api";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { Button } from "./Button";
import { uiMessages } from "./messages";
import { FRAME, useSurface } from "./surface";

/** 何も無いとき。«ここに何が出るか» と «次に押すもの 1 つ» だけを書く。絵は置かない */
export function EmptyState({
	title,
	body,
	action,
	className,
}: {
	title: string;
	body?: ReactNode;
	action?: ReactNode;
	className?: string;
}) {
	const isOnPage = useSurface() === "page";
	return (
		<div
			className={cx(
				"flex flex-col items-center gap-1.5 px-4 text-center",
				isOnPage ? cx(FRAME, "py-14") : "mx-auto max-w-[440px] py-12",
				className,
			)}>
			<p className="text-section font-bold text-ink-strong">{title}</p>
			{body && <p className="max-w-[440px] text-body text-ink-3">{body}</p>}
			{action && <div className="pt-2.5">{action}</div>}
		</div>
	);
}

/**
 * 読み込み中。0.3 秒を超えたときだけ、出てくる物と同じ形の灰の面を出す
 * （すぐ終わるのに光ると、遅く感じる）。形は className で決める。
 */
export function Skeleton({ className }: { className?: string }) {
	const [isVisible, setIsVisible] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsVisible(true), 300);
		return () => clearTimeout(timer);
	}, []);
	return <div aria-hidden className={cx("rounded-s", isVisible ? "bg-surface-2" : "bg-transparent", className)} />;
}

export function SkeletonRows({ count = 6 }: { count?: number }) {
	const t = useT(uiMessages);
	const isOnPage = useSurface() === "page";
	return (
		<div
			role="status"
			aria-label={t("loading")}
			className={cx("flex flex-col", isOnPage && cx(FRAME, "px-[18px] py-1.5 max-md:px-4"))}>
			{Array.from({ length: count }, (_, index) => (
				<div key={index} className="flex h-[49px] items-center border-t border-line-row first:border-t-0">
					<Skeleton className={cx("h-3.5", ["w-3/4", "w-1/2", "w-2/3"][index % 3])} />
				</div>
			))}
		</div>
	);
}

/** 読み込めなかった画面。題に «できないこと»、本文に次の操作を書く */
export function ErrorState({
	error,
	onRetry,
	title,
}: {
	error: unknown;
	onRetry?: () => void;
	/** 何が表示できないか。省くと、画面全体を指す文にする */
	title?: string;
}) {
	const t = useT(uiMessages);
	const isOffline = isApiError(error) && error.kind === "offline";
	const isServer =
		isApiError(error) && (error.kind === "server" || error.kind === "timeout" || error.kind === "maintenance");
	return (
		<EmptyState
			title={title ?? t("errorTitle")}
			body={
				isOffline
					? t("errorOffline")
					: isServer
						? t("errorServer")
						: t("errorUnknown", { id: (isApiError(error) && error.requestId) || "—" })
			}
			action={onRetry && <Button onClick={onRetry}>{t("retry")}</Button>}
		/>
	);
}

/** 直接 URL で来た人へ。メニューには最初から出していないので、頼む相手まで書く */
export function NoPermission({ permissionLabel }: { permissionLabel: string }) {
	const t = useT(uiMessages);
	return <EmptyState title={t("noPermissionTitle")} body={t("noPermissionBody", { permission: permissionLabel })} />;
}

/** 決済・外部連携・電話・練習用の店など、本物につながっていない所に必ず出す */
export function DemoBadge() {
	const t = useT(uiMessages);
	return (
		<span className="inline-flex shrink-0 items-center rounded-s border border-warn-line px-1.5 py-0.5 text-sub font-bold whitespace-nowrap text-warn">
			{t("demo")}
		</span>
	);
}

/** 文の中に置く注意。全周の 1px の枠（左だけの色の棒にしない） */
export function Notice({
	tone = "neutral",
	title,
	children,
	action,
}: {
	tone?: "neutral" | "warn" | "danger" | "ok";
	title?: string;
	children?: ReactNode;
	action?: ReactNode;
}) {
	const tones = {
		neutral: "border-line bg-surface text-ink",
		warn: "border-caution-line bg-warn-tint text-warn",
		danger: "border-alert-line bg-danger-tint text-danger",
		// 完了や公開中は、対応の要らない知らせ。面に色を付けず、緑のアイコンだけで示す
		ok: "border-line bg-surface text-ink",
	};
	// 対応の要らない知らせを白い面の中に置くときは、枠を付けない（枠が二重になる）
	const isInPanel = useSurface() === "panel";
	const frame = cx("rounded-m border px-3.5 py-3", tones[tone]);
	const inPanel = { neutral: "rounded-m bg-surface-2 px-3.5 py-3 text-ink", ok: "", warn: frame, danger: frame };
	return (
		<div className={cx("flex flex-wrap items-start justify-between gap-3", isInPanel ? inPanel[tone] : frame)}>
			{/* 幅が足りなければ、文を縮めずにボタンを下へ送る */}
			<div className="flex min-w-[min(100%,14rem)] flex-1 gap-2 text-body">
				{tone === "ok" && <Check aria-hidden className="mt-[3px] size-4 shrink-0 text-ok" />}
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					{title && <p className="font-bold">{title}</p>}
					{children}
				</div>
			</div>
			{action}
		</div>
	);
}
