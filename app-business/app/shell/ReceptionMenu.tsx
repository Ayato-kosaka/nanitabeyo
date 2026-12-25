import { toInstant } from "@shared/domain/serviceDate";
import { Link } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { formatTime } from "../lib/time";
import { useLedgerDay, useNow, useReasonText, useSubmit, useToday } from "../offline";
import { Menu, showToast, Triangle } from "../ui";
import { uiMessages } from "../ui/messages";
import { shellMessages } from "./messages";

const RESUME =
	"relative ml-1.5 inline-flex h-8 shrink-0 items-center rounded-m border border-line-btn bg-surface px-3 text-sub font-bold whitespace-nowrap text-ink after:absolute after:inset-x-0 after:-inset-y-1.5 hover-fine:bg-quiet pointer-coarse:h-9";

/** 上の帯に出す «ネット予約» の受付の状態。混んだら、画面を移らずに止められる */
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
	const { webEnabled, webPausedUntilMs } = state.settings;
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
	const text = <span className="text-note whitespace-nowrap text-ink-2">{label}</span>;
	if (!webEnabled || !can("reception:pause")) {
		const canResume = !webEnabled && can("booking_settings:write");
		return (
			<span className="flex shrink-0 items-center gap-1.5 px-2 max-md:px-1">
				{mark}
				<span className={canResume ? "max-md:sr-only" : undefined}>{text}</span>
				{canResume && (
					<span aria-hidden className="text-note whitespace-nowrap text-ink-2 md:hidden">
						{t("receptionOffShort")}
					</span>
				)}
				{/* 止めたまま忘れると予約を逃す。設定を変えられる人には、再開する所への入口を並べる */}
				{canResume && (
					<Link to={`/app/${store.id}/settings/reception`} className={RESUME}>
						{t("resumeReception")}
					</Link>
				)}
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
	if (isPaused) {
		return (
			<span className="flex shrink-0 items-center gap-1.5 px-2">
				{mark}
				<span className="max-md:sr-only max-lg:group-has-[[data-bar-slot]>*]/bar:sr-only">{text}</span>
				<button type="button" onClick={() => void pause(null)} className={RESUME}>
					{t("resumeReception")}
				</button>
			</span>
		);
	}
	const closeMs = toInstant(today, store.dayEndHour * 60, store.timeZone).getTime();
	return (
		<Menu
			label={t("receptionTitle")}
			align="end"
			groups={[
				{
					heading: t("receptionNote"),
					items: [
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
					<span className="md:max-lg:group-has-[[data-bar-slot]>*]/bar:hidden">{text}</span>
					<span className="hidden text-note whitespace-nowrap text-ink-2 md:max-lg:group-has-[[data-bar-slot]>*]/bar:inline">
						{t("receptionOnShort")}
					</span>
					<Triangle className="max-md:hidden" />
				</button>
			}
		/>
	);
}
