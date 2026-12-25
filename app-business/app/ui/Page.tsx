import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useBlocker } from "react-router";
import { cx } from "../lib/cx";
import { focusFirstInvalid } from "../lib/focusInvalid";
import { useT } from "../lib/i18n";
import { trackActionBar } from "./actionBar";
import { Button } from "./Button";
import { DemoBadge } from "./Feedback";
import { ConfirmDialog } from "./Overlay";
import { uiMessages } from "./messages";

/**
 * 管理画面の 1 枚の骨組み。台帳以外の全画面がこれを使う（題の位置・余白・幅を画面ごとに決めない）。
 *
 * ```tsx
 * <Page title="顧客" actions={<Button variant="primary">顧客を足す</Button>}>…</Page>
 * ```
 */
export function Page({
	title,
	lead,
	backTo,
	actions,
	isDemo,
	width = "wide",
	toolbar,
	children,
}: {
	title: string;
	lead?: ReactNode;
	/** 上の階層。題の左に «戻る» が出る */
	backTo?: { to: string; label: string };
	/** 主ボタンは 1 つだけ。右端に置く */
	actions?: ReactNode;
	/** 本物につながっていない画面 */
	isDemo?: boolean;
	/** form = 入力の画面（640）、wide = 一覧と表 */
	width?: "form" | "wide";
	/** 題の下の帯（タブ・絞り込み） */
	toolbar?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="flex min-h-full flex-col">
			<header className="border-b border-line bg-surface px-gutter pt-3">
				{backTo && (
					<Link
						to={backTo.to}
						className="relative -ml-1 inline-flex min-h-8 items-center gap-0.5 pr-2 text-note font-semibold text-ink-3 after:absolute after:-inset-y-1.5 after:inset-x-0 hover-fine:text-ink">
						<ChevronLeft aria-hidden className="size-4" />
						{backTo.label}
					</Link>
				)}
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3">
					{/* スマートフォンで操作のボタンが広いときは、題を縮めずにボタンを下へ送る */}
					<div className="flex min-w-[min(100%,14rem)] flex-1 flex-col">
						<div className="flex min-h-tap items-center gap-2.5">
							<h1 className="text-title leading-title font-bold">{title}</h1>
							{isDemo && <DemoBadge />}
						</div>
						{lead && <p className="max-w-[60ch] text-body text-ink-3">{lead}</p>}
					</div>
					{actions && <div className="flex items-start gap-2">{actions}</div>}
				</div>
				{toolbar}
			</header>
			<div className={cx("w-full flex-1 px-gutter py-5 pb-24", width === "form" && "max-w-[672px]")}>{children}</div>
		</div>
	);
}

/**
 * 画面の中のひとまとまり。枠で囲まず、見出しと余白で分ける。
 * id を付けると、ほかの画面から `#id` 付きのリンクでこの項目を開ける。中身は読み込んだ後に現れるため、
 * ブラウザーの標準の動作では先頭が表示されたままになる。現れたときに、この項目の位置まで動かす
 */
export function Section({
	id,
	title,
	description,
	aside,
	children,
	className,
}: {
	id?: string;
	title?: string;
	description?: ReactNode;
	aside?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	const section = useRef<HTMLElement>(null);
	useEffect(() => {
		if (id && window.location.hash === `#${id}`) section.current?.scrollIntoView({ block: "start" });
	}, [id]);
	return (
		<section id={id} ref={section} className={cx("flex scroll-mt-24 flex-col gap-3 pb-8", className)}>
			{(title || aside) && (
				<div className="flex flex-wrap items-end justify-between gap-3">
					<div className="min-w-[min(100%,14rem)] flex-1">
						{title && <h2 className="text-section font-bold">{title}</h2>}
						{description && <p className="text-note text-ink-3">{description}</p>}
					</div>
					{aside}
				</div>
			)}
			{children}
		</section>
	);
}

/** 入力欄を縦に並べる */
export const FormStack = ({ children }: { children: ReactNode }) => (
	<div className="flex flex-col gap-5">{children}</div>
);

/**
 * 保存の帯。変更があるときだけ画面の下に出る。直す所があれば件数を出し、押すと最初の欄へ動く。
 * 保存していない変更を持ったまま離れようとしたら止める。
 */
export function SaveBar({
	isDirty,
	isSaving,
	errorCount = 0,
	onSave,
	onDiscard,
	saveLabel,
}: {
	isDirty: boolean;
	isSaving?: boolean;
	errorCount?: number;
	onSave: () => void;
	onDiscard: () => void;
	saveLabel?: string;
}) {
	const t = useT(uiMessages);
	const blocker = useBlocker(isDirty && !isSaving);
	useEffect(() => {
		if (!isDirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		addEventListener("beforeunload", warn);
		return () => removeEventListener("beforeunload", warn);
	}, [isDirty]);
	return (
		<>
			{isDirty && (
				<div
					ref={trackActionBar}
					className="fixed inset-x-0 bottom-0 z-30 flex animate-sheet-up items-center justify-end gap-2 border-t border-line bg-surface px-gutter py-2.5 shadow-e2 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
					<p className="flex-1 text-body text-ink-2" aria-live="polite">
						{errorCount > 0 ? (
							<button
								type="button"
								onClick={() => focusFirstInvalid("main")}
								className="min-h-tap text-left font-semibold text-danger underline underline-offset-4">
								{t("fixErrors", { n: errorCount })}
							</button>
						) : (
							<span className="max-md:sr-only">{t("unsaved")}</span>
						)}
					</p>
					<Button variant="quiet" onClick={onDiscard}>
						{t("discard")}
					</Button>
					<Button variant="primary" isBusy={isSaving} onClick={onSave}>
						{isSaving ? t("saving") : (saveLabel ?? t("save"))}
					</Button>
				</div>
			)}
			<ConfirmDialog
				isOpen={blocker.state === "blocked"}
				onClose={() => blocker.reset?.()}
				onConfirm={() => blocker.proceed?.()}
				title={t("unsaved")}
				body={null}
				confirmLabel={t("discard")}
			/>
		</>
	);
}
