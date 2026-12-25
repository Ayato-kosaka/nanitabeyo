import type { MemoKey } from "@shared/domain/bookingMemo";
import { Mic, NotebookPen, Square } from "lucide-react";
import { MAX_RECORDING_SECONDS } from "@shared/contracts/bookingMemo";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMinute } from "../../../lib/time";
import { useSyncStatus } from "../../../offline";
import { Button, ChipGroup, DemoBadge, Field, Notice, Textarea } from "../../../ui";
import { SeatWays } from "../booking/SeatResult";
import type { NewBooking } from "../booking/useNewBooking";
import { memoMessages } from "./messages";
import { phoneText, type MemoValue, type ReviewRead } from "./patch";
import type { BookingMemoControl } from "./useBookingMemo";
import type { MemoRecording } from "./useMemoServer";
import type { VoiceMemo, VoiceMemoProblem } from "./useVoiceMemo";

/** #2282 予約の入力欄の上に置く «メモから入力»。電話を受けながら片手で押せる大きさにする */
export function MemoInput({ memo, booking }: { memo: BookingMemoControl; booking: NewBooking }) {
	const t = useT(memoMessages);
	const { voice } = memo;
	if (!memo.isOpen) {
		return (
			<Button
				size="l"
				isFullWidth
				icon={<NotebookPen aria-hidden className="size-5" />}
				onClick={memo.open}
				title={t("openHint")}>
				{t("open")}
			</Button>
		);
	}
	const isRecording = voice.state.phase === "recording";
	return (
		<section
			ref={memo.sectionRef}
			tabIndex={-1}
			aria-label={t("open")}
			className="flex flex-col gap-3 rounded-m border border-line-strong p-3 outline-none">
			<Field label={t("text")} hint={t("notKept")}>
				<Textarea
					autoFocus
					rows={2}
					value={memo.text}
					placeholder={t("example")}
					maxLength={1000}
					onChange={(event) => memo.write(event.target.value)}
				/>
			</Field>
			<VoiceStatus voice={voice} isSample={memo.recording === "sample"} />
			{!isRecording && (
				<div className="flex flex-wrap items-start gap-2 *:flex-1">
					{memo.recording !== "off" && <RecordButton voice={voice} recording={memo.recording} />}
					<Button
						size="l"
						onClick={memo.read}
						disabledReason={memo.text.trim() === "" ? t("empty") : memo.canRead ? null : t("loadingDay")}>
						{t("read")}
					</Button>
				</div>
			)}
			{memo.isUnsettled && !isRecording && <Unsettled memo={memo} />}
			{memo.isCut && <Notice tone="warn">{t("cut")}</Notice>}
			<MemoResult memo={memo} booking={booking} />
		</section>
	);
}

/** 入力欄に反映していないメモがあること。読み取るか、反映しないかを選択するまで登録できない */
function Unsettled({ memo }: { memo: BookingMemoControl }) {
	const t = useT(memoMessages);
	return (
		<Notice
			tone={memo.result ? "warn" : "neutral"}
			title={t(memo.result ? "changedBlock" : "unreadBlock")}
			action={<Button onClick={memo.skip}>{t("skip")}</Button>}>
			{t("unsettledBody")}
		</Notice>
	);
}

function RecordButton({ voice, recording }: { voice: VoiceMemo; recording: MemoRecording }) {
	const t = useT(memoMessages);
	const { connection } = useSyncStatus();
	return (
		<Button
			size="l"
			icon={<Mic aria-hidden className="size-5" />}
			isBusy={voice.state.phase === "asking" || voice.state.phase === "converting"}
			disabledReason={
				connection !== "online" ? t("recordOffline") : recording === "unknown" ? t("recordUnknown") : null
			}
			onClick={voice.start}>
			{t("record")}
		</Button>
	);
}

const NEXT_STEP = {
	denied: "deniedBody",
	noMicrophone: "noMicrophoneBody",
	unsupported: "unsupportedBody",
	unheard: "unheardBody",
	unsent: "unsentBody",
	limit: "limitBody",
	failed: "failedBody",
} as const satisfies Record<VoiceMemoProblem, string>;

function VoiceStatus({ voice, isSample }: { voice: VoiceMemo; isSample: boolean }) {
	const t = useT(memoMessages);
	const { state } = voice;
	if (state.phase === "recording") {
		return (
			<div className="flex flex-col gap-2">
				<p className="text-section font-bold tabular-nums">
					{t("recordingFor", { time: formatMinute(state.seconds) })}
				</p>
				<p aria-live="polite" className="text-note text-ink-2">
					{state.isQuiet ? t("quiet") : t("recordHint", { n: MAX_RECORDING_SECONDS })}
				</p>
				{isSample && <SampleNote />}
				<Button size="l" isFullWidth icon={<Square aria-hidden className="size-4 fill-current" />} onClick={voice.stop}>
					{t("stop")}
				</Button>
			</div>
		);
	}
	if (state.phase === "failed") {
		return (
			<Notice
				tone="warn"
				title={t(state.problem)}
				action={
					state.problem === "unsent" && (
						<span className="flex flex-wrap gap-2">
							<Button onClick={voice.resend}>{t("resend")}</Button>
							<Button onClick={voice.discard}>{t("discard")}</Button>
						</span>
					)
				}>
				{t(NEXT_STEP[state.problem])}
			</Notice>
		);
	}
	const isWaiting = state.phase === "asking" || state.phase === "converting";
	return (
		<div aria-live="polite" className="empty:hidden">
			{isWaiting && <p className="text-note text-ink-2">{t(state.phase)}</p>}
			{isSample && !isWaiting && <SampleNote />}
		</div>
	);
}

function SampleNote() {
	const t = useT(memoMessages);
	return (
		<p className="flex flex-wrap items-center gap-2 text-note text-ink-3">
			<DemoBadge />
			{t("sample")}
		</p>
	);
}

function MemoResult({ memo, booking }: { memo: BookingMemoControl; booking: NewBooking }) {
	const t = useT(memoMessages);
	const texts = useValueTexts(booking);
	const { result, groups } = memo;
	if (!result || !groups) return null;
	const { pending, read, missing } = groups;
	const filled = pending.filter((key) => key !== "purpose" && result[key].state !== "missing").length + read.length;
	const whyOf = (key: MemoKey) => {
		const item = result[key];
		return item.state === "missing" ? item.why : null;
	};
	const notes = missing.map((key) => {
		const why = whyOf(key);
		return why ? `${t(key)}（${t(why)}）` : t(key);
	});
	const currentText = (key: MemoKey) => {
		const item = result[key];
		const current = texts.currentOf(key);
		if (item.state === "missing") return current ?? "";
		// 入力欄が表示されていない間と、入力欄では空になる «アレルギーなし» は、読み取った値を示す
		const isNone = key === "allergies" && (item.value as readonly string[]).length === 0;
		return current === null || (current === "" && isNone) ? texts.textOf(key, item.value as never) : current;
	};
	return (
		<div ref={memo.resultRef} tabIndex={-1} data-testid="memo-result" className="flex flex-col gap-3 outline-none">
			<p role="status" className="font-semibold">
				{filled === 0
					? t("nothing")
					: pending.length > 0
						? t("donePending", { n: filled, m: pending.length })
						: t("doneAll", { n: filled })}
			</p>
			{pending.length > 0 && (
				<section aria-label={t("pending")} className="rounded-m border border-warn-line">
					<h3 className="border-b border-warn-line bg-warn-tint px-3 py-2 font-bold text-warn">{t("pending")}</h3>
					<ul className="divide-y divide-line">
						{pending.map((key) => (
							<PendingItem key={key} itemKey={key} memo={memo} item={result[key]} texts={texts} />
						))}
					</ul>
				</section>
			)}
			{booking.day.error && !booking.day.state && (
				<Notice tone="warn" title={t("noLedger")}>
					{t("noLedgerBody")}
				</Notice>
			)}
			{filled > 0 && <NoSeat booking={booking} />}
			<dl className="flex flex-col gap-2 text-note">
				{read.length > 0 && <Line label={t("read_")}>{read.map(currentText).filter(Boolean).join("・")}</Line>}
				{result.rest.length > 0 && <Line label={t("rest")}>{result.rest.join("・")}</Line>}
				{notes.length > 0 && <Line label={t("missing")}>{notes.join("・")}</Line>}
			</dl>
		</div>
	);
}

/** 空席が無いことと前後の時刻を、入力欄までスクロールしなくても見える所に出す。判定は入力欄（SeatResult）と同じ結果を使う */
function NoSeat({ booking: { view, change } }: { booking: NewBooking }) {
	const t = useT(memoMessages);
	if (!view || view.seatedAt.length > 0 || view.placement.alternatives.length === 0) return null;
	const { state, draft, placement } = view;
	return (
		<section aria-label={t("noSeatTitle")} className="flex flex-col gap-2">
			<Notice tone="warn" title={t("noSeat", { time: formatMinute(draft.minute), n: draft.partySize })} />
			<SeatWays state={state} alternatives={placement.alternatives} onChange={change} />
		</section>
	);
}

function Line({ label, children }: { label: string; children: string }) {
	return (
		<div>
			<dt className="font-semibold text-ink-3">{label}</dt>
			<dd className="[overflow-wrap:anywhere]">{children}</dd>
		</div>
	);
}

function PendingItem<K extends MemoKey>({
	itemKey,
	item,
	memo,
	texts: { textOf, currentOf },
}: {
	itemKey: K;
	item: ReviewRead<unknown>;
	memo: BookingMemoControl;
	texts: ValueTexts;
}) {
	const t = useT(memoMessages);
	const label = t(itemKey);
	const options = item.state === "check" ? (item.options as readonly MemoValue<K>[]) : [];
	const why = item.state === "sure" ? null : item.why;
	const optionText = (option: MemoValue<K>) =>
		why === "guest_released" && (option as string | readonly string[]).length === 0
			? t("notUsed")
			: textOf(itemKey, option);
	return (
		<li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
			<div className="min-w-[min(100%,12rem)] flex-1">
				<p>
					<span className="mr-2 text-note font-semibold text-ink-3">{label}</span>
					{item.state === "check" && <span className="font-bold">{textOf(itemKey, item.value as MemoValue<K>)}</span>}
				</p>
				{item.state === "missing" && <p>{t("notRead", { value: currentOf(itemKey) ?? "" })}</p>}
				{why && <p className="text-note text-ink-2">{t(why)}</p>}
			</div>
			{options.length > 1 && itemKey !== "purpose" ? (
				<ChipGroup
					label={t("candidates", { item: label })}
					value={null}
					onChange={(index) => memo.confirm(itemKey, options[Number(index)])}
					options={options.map((option, index) => ({ value: String(index), label: optionText(option) }))}
				/>
			) : (
				<Button
					aria-label={itemKey === "purpose" ? undefined : t("confirmItem", { item: label })}
					onClick={() => memo.confirm(itemKey)}>
					{t(itemKey === "purpose" ? "asNew" : "confirm")}
				</Button>
			)}
		</li>
	);
}

type ValueTexts = {
	/** 読み取った値 */
	textOf: <K extends MemoKey>(key: K, value: MemoValue<K>) => string;
	/** いま入力欄に入っている値。日付を変更した直後など、入力欄が表示されていない間は null */
	currentOf: (key: MemoKey) => string | null;
};

function useValueTexts({ day, date, view }: NewBooking): ValueTexts {
	const t = useT(memoMessages);
	const locale = useLocale();
	const { state } = day;
	const courseName = (id: string) => state?.courses[id]?.name ?? "";
	const partyText = ({ partySize, childCount }: MemoValue<"party">) =>
		childCount > 0 ? t("partyWithChildren", { n: partySize, m: childCount }) : t("partyValue", { n: partySize });
	const seatName = (id: string | null) => state?.seatTypes.find((type) => type.id === id)?.name ?? "";
	const show: { [K in MemoKey]: (value: MemoValue<K>) => string } = {
		purpose: (value) => t(value),
		date: (value) => formatDate(value, locale),
		minute: formatMinute,
		party: partyText,
		name: (value) => t("nameValue", { name: value }),
		phone: phoneText,
		course: (value) => (value === null ? t("seatOnly") : courseName(value)),
		seatTypeId: seatName,
		allergies: (value) => value.join("、") || t("noAllergies"),
		request: (value) => value,
	};
	const draft = view?.draft;
	const current: Record<MemoKey, string> | null = draft
		? {
				purpose: "",
				date: show.date(date),
				minute: show.minute(draft.minute),
				party: partyText(draft),
				name: draft.name.trim() && show.name(draft.name),
				phone: draft.phone,
				course: draft.courses.map(({ courseId }) => courseName(courseId)).join("、") || t("seatOnly"),
				seatTypeId: seatName(draft.seatTypeId),
				allergies: draft.allergies.join("、"),
				request: draft.guestRequest,
			}
		: null;
	return { textOf: (key, value) => show[key](value), currentOf: (key) => current?.[key] ?? null };
}
