import { ChevronLeft } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link, useBlocker } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { Button } from "./Button";
import { DemoBadge } from "./Feedback";
import { ConfirmDialog } from "./Overlay";
import { uiMessages } from "./messages";
import { FormPageContext, SurfaceContext, usePageFrame, type PageFrame } from "./surface";

/**
 * 管理画面の 1 枚の骨組み。台帳以外の全画面がこれを使う（題の位置・余白・幅を画面ごとに決めない）。
 * 上から、上の階層 → 題と 1 文 → 区分のタブ → 条件 → 中身。
 *
 * ```tsx
 * <Page title="顧客" actions={<Button variant="primary">顧客を登録する</Button>}>…</Page>
 * ```
 */
export function Page({
	title,
	crumb,
	lead,
	backTo,
	actions,
	updated,
	isDemo,
	width = "wide",
	toolbar,
	children,
}: {
	title: string;
	/** 階層の末尾の名前。題と違うときだけ */
	crumb?: string;
	/** 題の下の 1 文。件数など、いまの状態を書く */
	lead?: ReactNode;
	/** 1 つ上の画面 */
	backTo?: { to: string; label: string };
	/** 主ボタンは 1 つだけ。右端に置く */
	actions?: ReactNode;
	/** 値を取得した日時 */
	updated?: string;
	/** 本物につながっていない画面 */
	isDemo?: boolean;
	/** form = 入力の画面（面の中を、見出しと入力の 2 列に分ける）、wide = 一覧と表。どちらも本文の幅は同じ */
	width?: "form" | "wide";
	/** 題の下の行（タブ・絞り込み） */
	toolbar?: ReactNode;
	children: ReactNode;
}) {
	const t = useT(uiMessages);
	const frame = usePageFrame();
	return (
		<div className="mx-auto flex min-h-full w-full max-w-[calc(1160px+2*var(--gutter))] flex-col px-gutter pt-[25px] pb-24 max-md:pt-3">
			<Breadcrumb frame={frame} current={crumb ?? title} backTo={backTo} />
			<header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 pb-4 max-md:pb-3">
				{/* スマートフォンで操作のボタンが広いときは、題を縮めずにボタンを下へ送る */}
				<div className="min-w-[min(100%,16rem)] flex-1">
					<div className="flex items-center gap-2.5">
						<h1 className="text-page leading-[36px] font-bold text-ink-strong max-md:leading-[30px]">{title}</h1>
						{isDemo && <DemoBadge />}
					</div>
					{(lead || updated) && (
						<p className={cx("mt-[3px] max-w-[72ch] text-data text-ink-3", !lead && "md:hidden")}>
							{lead}
							{/* スマートフォンでは、操作のボタンの下に 1 行を足さず、説明文の末尾に書く */}
							{updated && (
								<span className="text-sub whitespace-nowrap md:hidden">
									{lead && " "}
									{t("updated")} {updated}
								</span>
							)}
						</p>
					)}
				</div>
				{(actions || updated) && (
					<div
						className={cx(
							"flex max-w-full flex-col items-end gap-1.5 max-md:w-full max-md:items-stretch",
							!actions && "max-md:hidden",
						)}>
						{actions && <div className="flex max-w-full flex-wrap items-start gap-2">{actions}</div>}
						{updated && (
							<p className="text-sub whitespace-nowrap text-ink-3 max-md:hidden">
								{t("updated")} <span className="text-ink-2">{updated}</span>
							</p>
						)}
					</div>
				)}
			</header>
			{frame?.tabs}
			{toolbar && <div className="pb-4 empty:hidden">{toolbar}</div>}
			<SurfaceContext value="page">
				<FormPageContext value={width === "form"}>
					<div className="flex w-full min-w-0 flex-1 flex-col gap-5">{children}</div>
				</FormPageContext>
			</SurfaceContext>
		</div>
	);
}

function Breadcrumb({
	frame,
	current,
	backTo,
}: {
	frame: PageFrame | null;
	current: string;
	backTo?: { to: string; label: string };
}) {
	const t = useT(uiMessages);
	// 区分の先頭の画面は、区分と同じ題を持つ。同じ語と同じ行き先を 2 つ並べない
	const pathOf = (to?: string) => to?.split("?")[0];
	const above = (frame?.crumbs ?? []).filter(({ to }) => !backTo || pathOf(to) !== pathOf(backTo.to));
	const crumbs = [...above, ...(backTo ? [backTo] : [])].filter(({ label }) => label !== current);
	return (
		<>
			{backTo && (
				<Link
					to={backTo.to}
					className={cx(
						"no-print -ml-1.5 inline-flex min-h-tap items-center gap-0.5 self-start pr-2 text-note font-semibold text-link",
						frame && "md:hidden",
					)}>
					<ChevronLeft aria-hidden className="size-4" />
					{backTo.label}
				</Link>
			)}
			{frame && (
				<nav aria-label={t("breadcrumb")} className="no-print pb-[7px] text-sub leading-[18px] max-md:hidden">
					<ol className="flex flex-wrap items-center gap-x-1.5">
						{crumbs.map((crumb) => (
							<li key={crumb.label} className="flex items-center gap-1.5 text-ink-3">
								{crumb.to ? (
									<Link
										to={crumb.to}
										className="relative after:absolute after:-inset-x-1 after:-inset-y-2 pointer-coarse:after:-inset-y-3.5 hover-fine:text-link">
										{crumb.label}
									</Link>
								) : (
									crumb.label
								)}
								<span aria-hidden className="text-line-strong">
									/
								</span>
							</li>
						))}
						<li aria-current="page" className="text-ink-2">
							{current}
						</li>
					</ol>
				</nav>
			)}
		</>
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
				<div className="fixed inset-x-0 bottom-0 z-30 flex animate-sheet-up items-center justify-end gap-2 border-t border-line bg-surface px-gutter py-2.5 shadow-e2 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
					<p className="flex-1 text-body text-ink-2" aria-live="polite">
						{errorCount > 0 ? (
							<button
								type="button"
								onClick={() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus()}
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
