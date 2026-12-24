import { useState } from "react";
import type { CalendarDay, CalendarEntry, CalendarImpact, CalendarSaveInput } from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatDateShort, formatTime } from "../../../lib/time";
import {
	Badge,
	Button,
	Checkbox,
	Field,
	FormStack,
	Input,
	List,
	ListRow,
	Notice,
	RadioList,
	Sheet,
	showToast,
	Textarea,
} from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";
import { datesBetween, groupEntries, rangeText } from "./groups";
import { holidayMessages, kindMessages } from "./messages";
import { hasBadWindow, SlotList, type Window } from "./SlotList";

const MAX_DAYS = 186;
type Kind = CalendarEntry["kind"];

/**
 * 1 日か期間を選んで、休み・時間の変更・ネット受付の停止を入れる。
 * もう受けている予約があるときは、保存の前に必ず見せて、連絡が要る組を並べる（黙って休みにしない）。
 */
export function SpecialDaySheet({
	storeId,
	date,
	today,
	timeZone,
	days,
	entries,
	canReadReservations,
	onRemove,
	onClose,
}: {
	storeId: string;
	date: string;
	today: string;
	timeZone: string;
	days: ReadonlyMap<string, CalendarDay>;
	/** この日に入っている予定 */
	entries: readonly CalendarEntry[];
	canReadReservations: boolean;
	onRemove: (entries: readonly CalendarEntry[]) => Promise<boolean>;
	onClose: () => void;
}) {
	const t = useT(holidayMessages);
	const kindLabel = useT(kindMessages);
	const locale = useLocale();
	const { send, isBusy } = useStoreSend(storeId);
	const day = days.get(date);
	const [from, setFrom] = useState(date);
	const [to, setTo] = useState(date);
	// 定休日を押した人は «臨時に開ける» ことが多い
	const [kind, setKind] = useState<Kind>(
		day && day.hours.length === 0 && entries.length === 0 ? "special_hours" : "closed",
	);
	const [isPartial, setIsPartial] = useState(false);
	const [slots, setSlots] = useState<Window[]>(() =>
		day && day.hours.length > 0
			? day.hours.map((slot) => ({ startMinute: slot.openMinute, endMinute: slot.closeMinute }))
			: [{ startMinute: 17 * 60, endMinute: 23 * 60 }],
	);
	const [publicNote, setPublicNote] = useState("");
	const [note, setNote] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [impact, setImpact] = useState<CalendarImpact | null>(null);
	const [isSaved, setIsSaved] = useState(false);

	const dates = datesBetween(from, to);
	const usesSlots = kind === "special_hours" || isPartial;
	const isBadSlots = usesSlots && hasBadWindow(slots);
	const rangeError = dates.length === 0 ? t("badRange") : dates.length > MAX_DAYS ? t("tooLong") : null;
	const change: CalendarSaveInput = {
		dates,
		kind,
		slots: usesSlots ? [...slots].sort((a, b) => a.startMinute - b.startMinute) : [],
		note: note || null,
		publicNote: publicNote || null,
	};
	const reserved = dates.reduce(
		(sum, item) => {
			const row = days.get(item)?.reservations;
			return { count: sum.count + (row?.count ?? 0), covers: sum.covers + (row?.covers ?? 0) };
		},
		{ count: 0, covers: 0 },
	);

	const undo = async (ids: readonly string[]) => {
		await send("POST", "/special-days/remove", { ids });
	};
	const save = async (acknowledgedReservations: number) => {
		const result = await send<{ ids: string[] }>("POST", "/special-days", { ...change, acknowledgedReservations });
		if (!result.ok) {
			// 見せたあとに予約が増えた。もう一度並べ直して見せる
			if (result.code === "RESERVATIONS_AFFECTED") {
				setImpact(null);
				setError(result.error);
			} else setError(result.error);
			return;
		}
		const { ids } = result.data;
		showToast({
			message: t("saved", { what: kindLabel(kind) }),
			action: { label: "元に戻す", onPress: () => void undo(ids) },
		});
		if (acknowledgedReservations > 0) setIsSaved(true);
		else onClose();
	};
	const next = async () => {
		setHasTried(true);
		setError(null);
		if (rangeError || isBadSlots) return;
		const result = await send<CalendarImpact>("POST", "/special-days/impact", change, { isReadOnly: true });
		if (!result.ok) setError(result.error);
		else if (result.data.count === 0) await save(0);
		else setImpact(result.data);
	};

	if (impact) {
		return (
			<Sheet
				isOpen
				onClose={onClose}
				title={isSaved ? t("contactTitle") : t("impactTitle", { n: impact.count })}
				description={rangeText(dates)}
				footer={
					isSaved ? (
						<Button variant="primary" onClick={onClose}>
							{t("done")}
						</Button>
					) : (
						<>
							<Button variant="quiet" onClick={() => setImpact(null)}>
								{t("back")}
							</Button>
							<Button variant="primary" isBusy={isBusy} onClick={() => void save(impact.count)}>
								{t("impactSave", { n: impact.count })}
							</Button>
						</>
					)
				}>
				<FormError text={error} />
				<p className="pb-3 text-body text-ink-2">{isSaved ? t("contactBody") : t("impactBody")}</p>
				<List label={t("contactTitle")}>
					{impact.reservations.map((row) => (
						<ListRow
							key={row.id}
							to={isSaved && canReadReservations ? `/app/${storeId}/reservations/${row.id}` : undefined}
							title={`${row.guestName ? `${row.guestName} 様` : t("noName")}　${t("partyLine", { party: row.partySize })}`}
							description={[
								`${formatDateShort(row.serviceDate, locale)} ${formatTime(row.startMs, timeZone)}`,
								row.phoneTail && t("phoneTail", { tail: row.phoneTail }),
							]
								.filter(Boolean)
								.join("・")}
						/>
					))}
				</List>
				{impact.count > impact.reservations.length && (
					<p className="pt-2 text-note text-ink-3">
						{t("impactMore", { n: impact.count - impact.reservations.length })}
					</p>
				)}
			</Sheet>
		);
	}

	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={formatDate(date, locale)}
			description={day?.holidayName ?? undefined}
			footer={
				<>
					<Button variant="quiet" onClick={onClose}>
						{t("back")}
					</Button>
					<Button variant="primary" isBusy={isBusy} onClick={() => void next()}>
						{isBusy ? t("checking") : t("save")}
					</Button>
				</>
			}>
			<FormError text={error} />
			<FormStack>
				{entries.length > 0 && (
					<CurrentEntries entries={entries} onRemove={async (rows) => (await onRemove(rows)) && onClose()} />
				)}
				<div className="flex flex-col gap-1.5">
					<div className="flex gap-3">
						<Field label={t("from")} className="max-w-44 min-w-0 flex-1">
							<Input
								type="date"
								min={today}
								value={from}
								onChange={(event) => {
									const next = event.target.value;
									if (!next) return;
									// 始まりを後ろへずらしたら、終わりも付いてくる
									if (to < next || to === from) setTo(next);
									setFrom(next);
								}}
							/>
						</Field>
						<Field label={t("to")} className="max-w-44 min-w-0 flex-1" error={hasTried ? rangeError : null}>
							<Input
								type="date"
								min={from}
								value={to}
								onChange={(event) => event.target.value && setTo(event.target.value)}
							/>
						</Field>
					</div>
					<p className="text-note text-ink-3">{dates.length === 1 ? t("oneDay") : t("days", { n: dates.length })}</p>
				</div>
				{reserved.count > 0 && (
					<Notice tone="warn">{t("reserved", { groups: reserved.count, covers: reserved.covers })}</Notice>
				)}
				<Field label={t("what")}>
					<RadioList<Kind>
						label={t("what")}
						value={kind}
						onChange={(next) => {
							setKind(next);
							setIsPartial(false);
						}}
						options={[
							{ value: "closed", label: t("closed"), description: t("closedHint") },
							{ value: "special_hours", label: t("special"), description: t("specialHint") },
							{ value: "web_stop", label: t("webStop"), description: t("webStopHint") },
						]}
					/>
				</Field>
				{kind !== "special_hours" && <Checkbox label={t("partial")} checked={isPartial} onChange={setIsPartial} />}
				{usesSlots && (
					<Field label={t("time")}>
						<SlotList slots={slots} hasError={hasTried && isBadSlots} onChange={setSlots} />
					</Field>
				)}
				<Field label={t("publicNote")} hint={t("publicNoteHint")} showOptional>
					<Input value={publicNote} maxLength={200} onChange={(event) => setPublicNote(event.target.value)} />
				</Field>
				<Field label={t("note")} showOptional>
					<Textarea value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} />
				</Field>
			</FormStack>
		</Sheet>
	);
}

function CurrentEntries({
	entries,
	onRemove,
}: {
	entries: readonly CalendarEntry[];
	onRemove: (entries: readonly CalendarEntry[]) => void;
}) {
	const t = useT(holidayMessages);
	const kindLabel = useT(kindMessages);
	return (
		<div className="flex flex-col gap-2 rounded-m border border-line-strong p-3">
			<p className="text-body font-semibold">{t("current")}</p>
			{groupEntries(entries).map((group) => (
				<div key={group.key} className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 flex-col items-start gap-0.5">
						<Badge>{kindLabel(group.kind)}</Badge>
						<span className="text-body">
							{[group.times.join("、"), group.publicNote, group.note].filter(Boolean).join("・")}
						</span>
					</div>
					<Button onClick={() => onRemove(group.entries)}>
						{group.entries[0]!.seriesId ? t("cancelOne") : t("cancel")}
					</Button>
				</div>
			))}
		</div>
	);
}
