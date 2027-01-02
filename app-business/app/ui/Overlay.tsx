import { X } from "lucide-react";
import { AlertDialog, Dialog as RadixDialog } from "radix-ui";
import { useRef, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { trackActionBar } from "./actionBar";
import { Button, IconButton } from "./Button";
import { uiMessages } from "./messages";
import { useScrollFocus } from "./scrollFocus";
import { SurfaceContext } from "./surface";

/**
 * 開いたら面そのものに合わせ、閉じたら押した所へ戻す。
 *
 * 【設計】× に合わせると枠だけが目立ち、欄に合わせるとスマホでキーボードが出て中身が隠れる。
 * 戻す所は自分で覚える（radix は Trigger を置いた窓でしか戻さず、キーボードの人が画面の先頭へ飛ぶ）。
 */
function useFocusReturn() {
	const opener = useRef<HTMLElement | null>(null);
	const remember = () => {
		opener.current = document.activeElement as HTMLElement | null;
	};
	return {
		remember,
		focusPanel: (event: Event) => {
			remember();
			event.preventDefault();
			(event.currentTarget as HTMLElement).focus();
		},
		restore: (event: Event) => {
			event.preventDefault();
			if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
		},
	};
}

/** 窓の本文。高さが足りない画面では、題とボタンを残して、本文だけをスクロールする */
function ScrollBody({ className, children }: { className: string; children: ReactNode }) {
	return (
		<div
			{...useScrollFocus()}
			className={cx("overflow-y-auto overscroll-contain focus-visible:-outline-offset-2", className)}>
			{children}
		</div>
	);
}

/**
 * 横から出る面（スマホでは下から）。一覧を見たまま 1 件を直すのに使う。
 * 開いている間も後ろの台帳を触らせたいときは isModal={false}。
 */
export function Sheet({
	isOpen,
	onClose,
	title,
	description,
	children,
	footer,
	isModal = true,
	headerAside,
}: {
	isOpen: boolean;
	onClose: () => void;
	title: ReactNode;
	description?: ReactNode;
	children: ReactNode;
	/** 下に固定するボタン。主は右 */
	footer?: ReactNode;
	isModal?: boolean;
	headerAside?: ReactNode;
}) {
	const t = useT(uiMessages);
	const focus = useFocusReturn();
	return (
		<RadixDialog.Root open={isOpen} modal={isModal} onOpenChange={(open) => !open && onClose()}>
			<RadixDialog.Portal>
				{isModal && <RadixDialog.Overlay className="fixed inset-0 z-40 animate-fade-in bg-scrim" />}
				<RadixDialog.Content
					// 外を押しても閉じない（打ちかけの予約が消える）
					onInteractOutside={(event) => event.preventDefault()}
					onOpenAutoFocus={focus.focusPanel}
					onCloseAutoFocus={focus.restore}
					aria-describedby={undefined}
					className={cx(
						"fixed z-40 flex flex-col bg-surface shadow-e2 outline-none",
						"inset-y-0 right-0 w-[min(480px,100vw)] animate-sheet-in border-l border-line",
						"max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:max-h-[92dvh] max-md:w-full max-md:animate-sheet-up max-md:rounded-t-xl max-md:border-l-0 max-md:border-t",
					)}>
					<header className="flex items-start gap-2 border-b border-line py-2 pr-2 pl-4">
						<div className="flex min-h-tap min-w-0 flex-1 flex-col justify-center">
							<RadixDialog.Title className="text-title leading-title font-bold">{title}</RadixDialog.Title>
							{description && <p className="text-note text-ink-3">{description}</p>}
						</div>
						{headerAside}
						<RadixDialog.Close asChild>
							<IconButton label={t("close")}>
								<X aria-hidden className="size-5" />
							</IconButton>
						</RadixDialog.Close>
					</header>
					<ScrollBody className="min-h-0 flex-1 p-4">
						<SurfaceContext value="plain">{children}</SurfaceContext>
					</ScrollBody>
					{footer && (
						<footer
							ref={trackActionBar}
							className="flex flex-wrap items-start justify-end gap-2 border-t border-line p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
							{footer}
						</footer>
					)}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}

/**
 * 【設計】高さが足りない画面（スマートフォンの横向き・拡大表示）では本文だけをスクロールする。全体をスクロールすると、
 * 実行するボタンが画面の外に切れ、ボタンがあることも分からない。
 */
const panel =
	"fixed top-1/2 left-1/2 z-50 flex max-h-[88dvh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col rounded-l bg-surface shadow-e2 outline-none";
const panelHead = "flex items-start justify-between gap-2 px-5 pt-5";
const panelBody = "flex min-h-0 flex-col gap-4 px-5 pt-4 pb-5";
const panelFoot = "flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3";

/** 中央の窓。短い入力や選択に使う。長い入力は Sheet */
export function Dialog({
	isOpen,
	onClose,
	title,
	children,
	footer,
	isLocked,
}: {
	isOpen: boolean;
	onClose: () => void;
	title: string;
	children: ReactNode;
	/** 下に固定するボタン。主は右 */
	footer?: ReactNode;
	/** 送信の結果を待つ間など、閉じると結果を確認できない間は true。× も無効になる。理由は footer か本文に書く */
	isLocked?: boolean;
}) {
	const t = useT(uiMessages);
	const focus = useFocusReturn();
	return (
		<RadixDialog.Root open={isOpen} onOpenChange={(open) => !open && !isLocked && onClose()}>
			<RadixDialog.Portal>
				<RadixDialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-scrim" />
				<RadixDialog.Content
					aria-describedby={undefined}
					onOpenAutoFocus={focus.focusPanel}
					onCloseAutoFocus={focus.restore}
					className={panel}>
					<div className={panelHead}>
						<RadixDialog.Title className="pt-2 text-title leading-title font-bold">{title}</RadixDialog.Title>
						<RadixDialog.Close asChild>
							<IconButton label={t("close")} disabled={isLocked} className="-mt-0.5 -mr-2">
								<X aria-hidden className="size-5" />
							</IconButton>
						</RadixDialog.Close>
					</div>
					<ScrollBody className={panelBody}>
						<SurfaceContext value="plain">{children}</SurfaceContext>
					</ScrollBody>
					{footer && <div className={panelFoot}>{footer}</div>}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}

/**
 * 取り消せない操作の前にだけ出す確認。取り消せる操作は窓を出さず «元に戻す» を出す。
 * title に対象の名前、confirmLabel に動詞を書く（«はい / いいえ» にしない）。
 */
export function ConfirmDialog({
	isOpen,
	onClose,
	onConfirm,
	title,
	body,
	confirmLabel,
	cancelLabel,
	isDanger = true,
	isPlain = false,
	isBusy,
}: {
	isOpen: boolean;
	onClose: () => void;
	onConfirm: () => void;
	title: string;
	body: ReactNode;
	confirmLabel: string;
	/** 操作を行わずに閉じるボタン。省略すると «戻る» */
	cancelLabel?: string;
	isDanger?: boolean;
	/** 削除でも、画面の主な操作でもない場合。標準のボタンで示す */
	isPlain?: boolean;
	isBusy?: boolean;
}) {
	const t = useT(uiMessages);
	const focus = useFocusReturn();
	return (
		<AlertDialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
			<AlertDialog.Portal>
				<AlertDialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-scrim" />
				<AlertDialog.Content onOpenAutoFocus={focus.remember} onCloseAutoFocus={focus.restore} className={panel}>
					<div className={panelHead}>
						<AlertDialog.Title className="text-title leading-title font-bold">{title}</AlertDialog.Title>
					</div>
					<ScrollBody className={panelBody}>
						<AlertDialog.Description asChild>
							<div className="text-body text-ink-2">{body}</div>
						</AlertDialog.Description>
					</ScrollBody>
					<div className={panelFoot}>
						<AlertDialog.Cancel asChild>
							<Button>{cancelLabel ?? t("back")}</Button>
						</AlertDialog.Cancel>
						<Button
							variant={isPlain ? "secondary" : isDanger ? "danger" : "primary"}
							isBusy={isBusy}
							onClick={onConfirm}>
							{confirmLabel}
						</Button>
					</div>
				</AlertDialog.Content>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
