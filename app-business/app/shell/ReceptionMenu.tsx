import { ChevronDown } from "lucide-react";
import { toInstant } from "@shared/domain/serviceDate";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { formatTime } from "../lib/time";
import { useLedgerDay, useNow, useReasonText, useSubmit, useToday } from "../offline";
import { Menu, showToast } from "../ui";
import { uiMessages } from "../ui/messages";
import { shellMessages } from "./messages";

/** 上の帯に出す «ネット受付» の状態。混んだら、画面を移らずに止められる */
export function ReceptionMenu() {
	const t = useT(shellMessages);
	const ui = useT(uiMessages);
	const { store, can } = useStore();
	const today = useToday();
	const now = useNow();
	const { state } = useLedgerDay(today);
	const submit = useSubmit();
	const reasonText = useReasonText();
	if (!state) return null;
	const { webPausedUntilMs } = state.settings;
	// 閉店した店舗は、設定が受付中のままでも、予約を受け付けない
	const webEnabled = state.settings.webEnabled && store.status !== "closed";
	const isPaused = webEnabled && webPausedUntilMs !== null && webPausedUntilMs > now;
	const label = !webEnabled
		? t("receptionOff")
		: isPaused
			? t("receptionUntil", { time: formatTime(webPausedUntilMs, store.timeZone, store.dayEndHour) })
			: t("receptionOn");
	const mark = (
		<span
			aria-hidden
			className={cx("size-2 shrink-0 rounded-full", isPaused ? "bg-warn-line" : webEnabled ? "bg-ok" : "bg-line-input")}
		/>
	);
	const text = <span className="text-note font-semibold whitespace-nowrap">{label}</span>;
	if (!webEnabled || !can("reception:pause")) {
		return (
			<span className="flex shrink-0 items-center gap-1.5 px-2 max-md:hidden">
				{mark}
				{text}
			</span>
		);
	}
	const pause = async (untilMs: number | null) => {
		const previous = webPausedUntilMs;
		const result = await submit({ type: "reception.pause", untilMs }, today);
		if (!result) return;
		if (!result.ok) {
			showToast({ message: reasonText(result.reason, state), tone: "failed" });
			return;
		}
		showToast({
			message: t(untilMs === null ? "resumed" : "paused"),
			action: {
				label: ui("undo"),
				onPress: () => void submit({ type: "reception.pause", untilMs: isPaused ? previous : null }, today),
			},
		});
	};
	const closeMs = toInstant(today, store.dayEndHour * 60, store.timeZone).getTime();
	return (
		<Menu
			label={t("receptionTitle")}
			align="end"
			groups={[
				{
					heading: t("receptionNote"),
					items: isPaused
						? [{ key: "resume", label: t("resume"), onSelect: () => void pause(null) }]
						: [
								{ key: "30", label: t("pause30"), onSelect: () => void pause(now + 30 * 60_000) },
								{ key: "60", label: t("pause60"), onSelect: () => void pause(now + 60 * 60_000) },
								{ key: "today", label: t("pauseToday"), onSelect: () => void pause(closeMs) },
							],
				},
			]}
			trigger={
				<button
					type="button"
					aria-label={`${t("receptionTitle")} ${label}`}
					className="flex min-h-tap shrink-0 items-center gap-1.5 rounded-m px-2 hover-fine:bg-surface-2">
					{mark}
					<span className="max-md:sr-only">{text}</span>
					<ChevronDown aria-hidden className="size-4 text-ink-3" />
				</button>
			}
		/>
	);
}
