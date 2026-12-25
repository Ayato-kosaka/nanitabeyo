import { X } from "lucide-react";
import { AlertDialog, Dialog as RadixDialog } from "radix-ui";
import { useRef, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { Button, IconButton } from "./Button";
import { uiMessages } from "./messages";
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
					<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
						<SurfaceContext value="plain">{children}</SurfaceContext>
					</div>
					{footer && (
						<footer className="flex flex-wrap items-start justify-end gap-2 border-t border-line p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
							{footer}
						</footer>
					)}
				</RadixDialog.Content>
			</RadixDialog.Portal>
		</RadixDialog.Root>
	);
}

const panel =
	"fixed top-1/2 left-1/2 z-50 flex max-h-[88dvh] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-l bg-surface p-5 shadow-e2 outline-none";

/** 中央の窓。短い入力や選択に使う。長い入力は Sheet */
export function Dialog({
	isOpen,
	onClose,
	title,
	children,
	footer,
}: {
	isOpen: boolean;
	onClose: () => void;
	title: string;
	children: ReactNode;
	footer?: ReactNode;
}) {
	const t = useT(uiMessages);
	const focus = useFocusReturn();
	return (
		<RadixDialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
			<RadixDialog.Portal>
				<RadixDialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-scrim" />
				<RadixDialog.Content
					aria-describedby={undefined}
					onOpenAutoFocus={focus.focusPanel}
					onCloseAutoFocus={focus.restore}
					className={panel}>
					<div className="flex items-start justify-between gap-2">
						<RadixDialog.Title className="pt-2 text-title leading-title font-bold">{title}</RadixDialog.Title>
						<RadixDialog.Close asChild>
							<IconButton label={t("close")} className="-mt-0.5 -mr-2">
								<X aria-hidden className="size-5" />
							</IconButton>
						</RadixDialog.Close>
					</div>
					<SurfaceContext value="plain">{children}</SurfaceContext>
					{footer && <div className="flex flex-wrap justify-end gap-2 pt-1">{footer}</div>}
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
	isDanger = true,
	isBusy,
}: {
	isOpen: boolean;
	onClose: () => void;
	onConfirm: () => void;
	title: string;
	body: ReactNode;
	confirmLabel: string;
	isDanger?: boolean;
	isBusy?: boolean;
}) {
	const t = useT(uiMessages);
	const focus = useFocusReturn();
	return (
		<AlertDialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
			<AlertDialog.Portal>
				<AlertDialog.Overlay className="fixed inset-0 z-50 animate-fade-in bg-scrim" />
				<AlertDialog.Content onOpenAutoFocus={focus.remember} onCloseAutoFocus={focus.restore} className={panel}>
					<AlertDialog.Title className="text-title leading-title font-bold">{title}</AlertDialog.Title>
					<AlertDialog.Description asChild>
						<div className="text-body text-ink-2">{body}</div>
					</AlertDialog.Description>
					<div className="flex flex-wrap justify-end gap-2 pt-1">
						<AlertDialog.Cancel asChild>
							<Button>{t("back")}</Button>
						</AlertDialog.Cancel>
						<Button variant={isDanger ? "danger" : "primary"} isBusy={isBusy} onClick={onConfirm}>
							{confirmLabel}
						</Button>
					</div>
				</AlertDialog.Content>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
