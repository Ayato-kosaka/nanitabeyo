import { toInstant } from "@shared/domain/serviceDate";
import { Link } from "react-router";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useStore } from "../lib/store";
import { formatTime } from "../lib/time";
import { useLedgerDay, useNow, useReasonText, useSubmit, useSyncStatus, useToday } from "../offline";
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
	const { state, error } = useLedgerDay(today);
	const submit = useSubmit();
	const reasonText = useReasonText();
	const { connection, syncedMs } = useSyncStatus();
	if (!state) {
		// 読み込み中と取得できない間も場所を空けない。何も出さないと、受付中なのか停止中なのかを確かめられない
		return (
			<span className="flex shrink-0 items-center gap-1.5 px-2 text-note text-ink-3 max-md:hidden">
				<span aria-hidden className="size-2 shrink-0 rounded-full bg-line-input" />
				{t(error ? "receptionUnknown" : "receptionLoading")}
			</span>
		);
	}
	const { webPausedUntilMs } = state.settings;
	// 閉店した店舗は、設定が受付中のままでも、予約を受け付けない
	const webEnabled = state.settings.webEnabled && store.status !== "closed";
	const isPaused = webEnabled && webPausedUntilMs !== null && webPausedUntilMs > now;
	// 接続が切れている間は、最後に受け取った状態しか分からない。その時刻を添え、色を灰にする
	const stale = connection !== "online" && syncedMs !== null;
	const asOf = stale ? t("receptionAsOf", { time: formatTime(syncedMs, store.timeZone, store.dayEndHour) }) : "";
	const until = isPaused ? formatTime(webPausedUntilMs, store.timeZone, store.dayEndHour) : null;
	const label = !webEnabled ? t("receptionOff") : until ? t("receptionUntil", { time: until }) : t("receptionOn");
	// 時刻を指定した停止と、設定による停止を、狭い画面でも区別できるようにする
	const [upper, lower] = !webEnabled
		? [t("receptionTitleShort"), t("receptionOffShort")]
		: until
			? [t("receptionOffShort"), t("receptionUntilShort", { time: until })]
			: [t("receptionTitleShort"), t("receptionOnShort")];
	const mark = (
		<span
			aria-hidden
			className={cx(
				"size-2 shrink-0 rounded-full",
				stale ? "bg-line-input" : isPaused ? "bg-warn-line" : webEnabled ? "bg-ok" : "bg-line-input",
			)}
		/>
	);
	// #2367 1024px 未満・台帳の日付が並ぶ 1100px 未満・並ぶものが多い帯（TopBar の data-tight）では、2 段の短い表記にする。
	// 読み上げは、いつも全文にする。
	// 短い表記と、台帳の日付が並ぶ幅（1280px 未満）では、受信した時刻を省く。通信が切れている間は、すぐ下の帯に同じ時刻が出る
	const text = (
		<>
			<span className="text-note whitespace-nowrap text-ink-2 max-lg:sr-only max-xl:group-data-tight/bar:sr-only max-[1099px]:group-has-[[data-bar-slot]>*]/bar:sr-only">
				{label}
				<span className="lg:max-xl:group-has-[[data-bar-slot]>*]/bar:sr-only">{asOf}</span>
			</span>
			<span
				aria-hidden
				className="hidden flex-col text-left text-sub leading-[15px] whitespace-nowrap text-ink-3 max-lg:flex max-xl:group-data-tight/bar:flex max-[1099px]:group-has-[[data-bar-slot]>*]/bar:flex">
				<span className={cx(until && "font-medium text-ink-2")}>{upper}</span>
				<span className={cx("font-medium text-ink-2", until && "tabular-nums")}>
					{lower}
					<span className="md:hidden">{asOf}</span>
				</span>
			</span>
		</>
	);
	const resume = (
		<>
			<span className="max-lg:hidden lg:max-xl:group-has-[[data-bar-slot]>*]/bar:hidden">{t("resumeReception")}</span>
			<span className="text-left leading-[15px] whitespace-pre lg:hidden lg:max-xl:group-has-[[data-bar-slot]>*]/bar:inline">
				{t("resumeShort")}
			</span>
		</>
	);
	if (!webEnabled || !can("reception:pause")) {
		const canResume = !webEnabled && can("booking_settings:write");
		return (
			<span className="flex shrink-0 items-center gap-1.5 px-2 max-md:px-1">
				{mark}
				{text}
				{/* 止めたまま忘れると予約を逃す。設定を変えられる人には、再開する所への入口を並べる */}
				{canResume && (
					<Link to={`/app/${store.id}/settings/reception`} aria-label={t("resumeReception")} className={RESUME}>
						{resume}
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
			<span className="flex shrink-0 items-center gap-1.5 px-2 max-md:px-1">
				{mark}
				{text}
				<button type="button" aria-label={t("resumeReception")} onClick={() => void pause(null)} className={RESUME}>
					{resume}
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
					{text}
					<Triangle className="max-md:hidden" />
				</button>
			}
		/>
	);
}
