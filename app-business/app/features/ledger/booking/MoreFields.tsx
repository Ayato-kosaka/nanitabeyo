import type { LedgerState } from "@shared/domain/ledger/types";
import { ChevronDown, X } from "lucide-react";
import { useId, useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { ChipGroup, Field, IconButton, Input, Select, Stepper, Textarea } from "../../../ui";
import type { BookingDraft } from "./draft";
import { bookingMessages } from "./messages";
import { WordPicker } from "./WordPicker";

const ANY = "any";
const COMMON_TAGS = ["常連", "VIP", "接待", "要電話連絡"];

type Props = { state: LedgerState; draft: BookingDraft; onChange: (patch: Partial<BookingDraft>) => void };

/** 聞かれたときだけ開く欄。最初から全部並べると、電話の間に目で探すことになる */
export function MoreFields({ isOpen: isInitiallyOpen = false, ...props }: Props & { isOpen?: boolean }) {
	const t = useT(bookingMessages);
	const id = useId();
	const [isOpen, setIsOpen] = useState(isInitiallyOpen);
	const { draft } = props;
	const filled = [
		draft.courses.length > 0,
		draft.childCount > 0,
		draft.seatTypeId !== null,
		draft.occasion !== "",
		draft.guestRequest !== "",
		draft.staffNote !== "",
		draft.tags.length > 0,
	].filter(Boolean).length;
	return (
		<div className="border-t border-line">
			<button
				type="button"
				aria-expanded={isOpen}
				aria-controls={id}
				onClick={() => setIsOpen(!isOpen)}
				className="flex min-h-12 w-full items-center gap-2 text-left font-semibold">
				<span className="min-w-0 flex-1">
					{t("more")}
					{!isOpen && filled > 0 && (
						<span className="ml-2 text-note font-normal text-ink-3">{t("moreCount", { n: filled })}</span>
					)}
				</span>
				<ChevronDown aria-hidden className={cx("size-5 shrink-0 text-ink-3", isOpen && "rotate-180")} />
			</button>
			<div id={id} hidden={!isOpen} className="pt-2">
				<DetailFields {...props} />
			</div>
		</div>
	);
}

/** `isNotesHidden`: 閲覧の権限がない要望・メモの欄を出さない。空欄に見えると、登録済みの内容を上書きする */
export function DetailFields({ state, draft, onChange, isNotesHidden = false }: Props & { isNotesHidden?: boolean }) {
	const t = useT(bookingMessages);
	const seatTypes = [...state.seatTypes].sort((a, b) => a.sortOrder - b.sortOrder);
	return (
		<div className="flex flex-col gap-5">
			<CourseField state={state} draft={draft} onChange={onChange} />
			{seatTypes.length > 1 && (
				<Field label={t("seatType")}>
					<ChipGroup
						label={t("seatType")}
						value={draft.seatTypeId ?? ANY}
						onChange={(next) => onChange({ seatTypeId: next === ANY ? null : next, tableId: null })}
						options={[
							{ value: ANY, label: t("anySeat") },
							...seatTypes.map((type) => ({ value: type.id, label: type.name })),
						]}
					/>
				</Field>
			)}
			<Field label={t("children")} hint={t("childrenHint")}>
				<Stepper
					value={draft.childCount}
					onChange={(childCount) => onChange({ childCount })}
					min={0}
					max={draft.partySize}
					unit={t("peopleCount")}
				/>
			</Field>
			<Field label={t("occasion")} hint={t("occasionHint")}>
				<Input value={draft.occasion} onChange={(event) => onChange({ occasion: event.target.value })} />
			</Field>
			{!isNotesHidden && (
				<>
					<Field label={t("request")}>
						<Textarea value={draft.guestRequest} onChange={(event) => onChange({ guestRequest: event.target.value })} />
					</Field>
					<Field label={t("staffNote")} hint={t("staffNoteHint")}>
						<Textarea value={draft.staffNote} onChange={(event) => onChange({ staffNote: event.target.value })} />
					</Field>
				</>
			)}
			<Field label={t("tags")}>
				<WordPicker
					label={t("tags")}
					common={COMMON_TAGS}
					value={draft.tags}
					onChange={(tags) => onChange({ tags })}
					otherLabel={t("otherTag")}
				/>
			</Field>
		</div>
	);
}

function CourseField({ state, draft, onChange }: Props) {
	const t = useT(bookingMessages);
	const weekday = new Date(`${state.serviceDate}T00:00:00Z`).getUTCDay();
	const courses = Object.values(state.courses)
		.filter((course) => course.isActive)
		.filter((course) => course.daysOfWeek.length === 0 || course.daysOfWeek.includes(weekday))
		.sort((a, b) => a.sortOrder - b.sortOrder);
	const chosen = new Set(draft.courses.map((order) => order.courseId));
	const rest = courses.filter((course) => !chosen.has(course.id));
	if (courses.length === 0 && draft.courses.length === 0) return null;
	return (
		<Field label={t("course")}>
			<div className="flex flex-col gap-2">
				{draft.courses.length > 0 && (
					<ul className="flex flex-col divide-y divide-line border-y border-line">
						{draft.courses.map((order) => {
							const name = state.courses[order.courseId]?.name ?? "";
							const setQuantity = (quantity: number) =>
								onChange({
									courses: draft.courses.map((other) =>
										other.courseId === order.courseId ? { ...other, quantity } : other,
									),
								});
							return (
								<li key={order.courseId} className="flex flex-wrap items-center gap-2 py-2">
									<span className="min-w-32 flex-1">{name}</span>
									<Stepper
										label={t("courseQuantity", { name })}
										value={order.quantity}
										onChange={setQuantity}
										min={1}
										max={99}
									/>
									<IconButton
										label={t("remove", { name })}
										onClick={() =>
											onChange({ courses: draft.courses.filter((other) => other.courseId !== order.courseId) })
										}>
										<X aria-hidden className="size-5" />
									</IconButton>
								</li>
							);
						})}
					</ul>
				)}
				{rest.length > 0 && (
					<Select
						aria-label={t("addCourse")}
						value={null}
						placeholder={t("addCourse")}
						onChange={(courseId) => onChange({ courses: [...draft.courses, { courseId, quantity: draft.partySize }] })}
						options={rest.map((course) => ({ value: course.id, label: course.name }))}
					/>
				)}
			</div>
		</Field>
	);
}
