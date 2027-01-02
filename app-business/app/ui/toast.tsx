import { AlertTriangle, X } from "lucide-react";
import { useEffect } from "react";
import { cx } from "../lib/cx";
import { createExternalStore, useExternalStore } from "../lib/externalStore";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";

/**
 * 画面の下に出る 1 本の知らせ。
 *
 * 【設計】2 本目が来たら入れ替える（積み重ねると、操作の邪魔になり誰も読まない）。
 * 成功は 4 秒、«元に戻す» つきは 8 秒で消す。失敗は消さず、次の一手を付ける。
 */
export type ToastInput = {
	message: string;
	tone?: "done" | "failed";
	/** 失敗の知らせを、アイコンと色でも成功と見分けられるようにする */
	isMarked?: boolean;
	action?: { label: string; onPress: () => void };
	/** 消えるまでの時間。null なら閉じるまで残す */
	durationMs?: number | null;
};
type ToastState = (ToastInput & { id: number }) | null;

const store = createExternalStore<ToastState>(null);
let nextId = 1;

export function showToast(input: ToastInput): void {
	store.set({ ...input, id: nextId++ });
}
export const dismissToast = () => store.set(null);
/** «元に戻す» の対象が無くなったときに、その通知だけを消す。後から出た別の通知は残す */
export const withdrawToast = (action: NonNullable<ToastInput["action"]>) =>
	store.set((current) => (current?.action === action ? null : current));

export function Toaster() {
	const t = useT(uiMessages);
	const toast = useExternalStore(store);
	const duration =
		toast === null
			? null
			: toast.durationMs !== undefined
				? toast.durationMs
				: toast.tone === "failed"
					? null
					: toast.action
						? 8_000
						: 4_000;
	useEffect(() => {
		if (toast === null || duration === null) return;
		const timer = setTimeout(() => store.set((current) => (current?.id === toast.id ? null : current)), duration);
		return () => clearTimeout(timer);
	}, [toast, duration]);
	return (
		<div
			// 読み上げの場所は、知らせが無い間も置いておく（後から足すと読まれない）
			role="status"
			aria-live={toast?.tone === "failed" ? "assertive" : "polite"}
			className={cx(
				"no-print pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-4",
				"bottom-[calc(20px+var(--action-bar-h,0px)+env(safe-area-inset-bottom))]",
				"max-md:bottom-[calc(68px+var(--action-bar-h,0px)+env(safe-area-inset-bottom))]",
				"toast-clear-of-actions",
			)}>
			{toast && (
				<div
					key={toast.id}
					data-testid="toast"
					// 通知の文と操作の文言が長い場合は、操作を次の行に送る。横に並べると、スマートフォンでは文が縦に長く折り返す。
					// 文の幅の下限は min-width で決める。flex-basis で決めると、枠の幅の計算に入らず、短い文でも閉じるボタンが次の行に送られる
					className={cx(
						"pointer-events-auto flex max-w-[560px] animate-sheet-up flex-wrap items-center justify-end gap-x-1 rounded-m py-1 pr-1 pl-4 shadow-e2",
						toast.isMarked ? "border border-danger bg-danger-tint text-ink" : "bg-toast text-on-toast",
					)}>
					{toast.isMarked && <AlertTriangle aria-hidden className="mr-1.5 size-5 shrink-0 text-danger" />}
					<p className="min-w-44 flex-1 py-2 text-body">{toast.message}</p>
					<span className="flex shrink-0 items-center gap-1">
						{toast.action && (
							<button
								type="button"
								onClick={() => {
									const { onPress } = toast.action!;
									dismissToast();
									onPress();
								}}
								className="min-h-tap shrink-0 rounded-m px-3 text-body font-bold whitespace-nowrap text-toast-action">
								{toast.action.label}
							</button>
						)}
						<button
							type="button"
							aria-label={t("close")}
							onClick={dismissToast}
							className="flex size-tap shrink-0 items-center justify-center rounded-m">
							<X aria-hidden className="size-5" />
						</button>
					</span>
				</div>
			)}
		</div>
	);
}
