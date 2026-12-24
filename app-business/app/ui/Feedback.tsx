import { useEffect, useState, type ReactNode } from "react";
import { isApiError } from "../lib/api";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { Button } from "./Button";
import { uiMessages } from "./messages";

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
	return (
		<div className={cx("mx-auto flex max-w-[420px] flex-col items-center gap-2 px-4 py-12 text-center", className)}>
			<p className="text-section font-bold">{title}</p>
			{body && <p className="text-body text-ink-3">{body}</p>}
			{action && <div className="pt-2">{action}</div>}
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
	return (
		<div role="status" aria-label={t("loading")} className="flex flex-col gap-3 py-2">
			{Array.from({ length: count }, (_, index) => (
				<Skeleton key={index} className="h-11" />
			))}
		</div>
	);
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
	const t = useT(uiMessages);
	const isOffline = isApiError(error) && error.kind === "offline";
	const isServer =
		isApiError(error) && (error.kind === "server" || error.kind === "timeout" || error.kind === "maintenance");
	return (
		<EmptyState
			title={t("errorTitle")}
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
		neutral: "border-line-strong bg-surface-2 text-ink",
		warn: "border-warn-line bg-warn-tint text-warn",
		danger: "border-danger bg-danger-tint text-danger",
		ok: "border-ok bg-ok-tint text-ok",
	};
	return (
		<div className={cx("flex flex-wrap items-start justify-between gap-3 rounded-m border px-3.5 py-3", tones[tone])}>
			{/* 幅が足りなければ、文を縮めずにボタンを下へ送る */}
			<div className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-0.5 text-body">
				{title && <p className="font-bold">{title}</p>}
				{children}
			</div>
			{action}
		</div>
	);
}
