import { MAX_COURSE_IMAGES, type CourseList, type StoreCourse } from "@shared/contracts/courses";
import { useRef, useState } from "react";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatMinute, weekdayNames } from "../../lib/time";
import { useToday } from "../../offline";
import {
	Badge,
	Button,
	Checkbox,
	ChipGroup,
	ChipMultiGroup,
	ConfirmDialog,
	DateField,
	Field,
	FormStack,
	Input,
	LinkButton,
	Sheet,
	showToast,
	Stepper,
	Switch,
	Textarea,
	TimeField,
} from "../../ui";
import { AmountInput } from "../menus/AmountInput";
import { Disclosure } from "../menus/Disclosure";
import { TranslationsField } from "../menus/TranslationsField";
import { hasInvalidAmount, stopAtInvalidAmount } from "../menus/wholeNumber";
import { ImageField } from "../photos/ImageField";
import {
	courseChange,
	courseDraftOf,
	DEADLINES,
	deadlineOf,
	draftProblems,
	emptyCourse,
	newCourseFields,
	withDeadline,
	type CourseDraft,
} from "./draft";
import { courseMessages } from "./messages";
import { paymentText } from "./text";
import type { useCourses } from "./useCourses";

/** コースを足す・直す。値段・人数・時間・締め切りを上に、たまにしか使わない制限はたたむ */
export function CourseSheet({
	course,
	list,
	courses,
	onClose,
}: {
	/** null なら新しいコース */
	course: StoreCourse | null;
	list: CourseList;
	courses: ReturnType<typeof useCourses>;
	onClose: () => void;
}) {
	const t = useT(courseMessages);
	const locale = useLocale();
	const today = useToday();
	const { store, can } = useStore();
	const before = useRef(course ? courseDraftOf(course) : emptyCourse).current;
	const lockNo = useRef(course?.lockNo ?? 0).current;
	const id = useRef(course?.id ?? crypto.randomUUID()).current;
	const [draft, setDraft] = useState<CourseDraft>(before);
	const [hasTried, setHasTried] = useState(false);
	const [isLeaving, setIsLeaving] = useState(false);
	const set = (part: Partial<CourseDraft>) => setDraft((current) => ({ ...current, ...part }));
	const problems = draftProblems(draft);
	const change = courseChange(before, draft);
	const isDirty = Object.keys(change).length > 0;
	const close = () => (isDirty || hasInvalidAmount() ? setIsLeaving(true) : onClose());

	const save = async () => {
		if (stopAtInvalidAmount()) return;
		setHasTried(true);
		if (Object.keys(problems).length > 0) {
			focusFirstInvalid("[role=dialog]");
			return;
		}
		if (course && !isDirty) return onClose();
		const result = course
			? await courses.send("PATCH", `/courses/${id}`, { ...change, lockNo })
			: await courses.send("POST", "/courses", { ...newCourseFields(draft), id });
		if (!result.ok) return;
		showToast({ message: t("saved", { name: draft.name.trim() }) });
		onClose();
	};
	const deadline = deadlineOf(draft);
	const weekdays = weekdayNames(locale).map((label, index) => ({ value: String(index), label }));
	const hasLimits =
		draft.daysOfWeek.length + draft.servicePeriodIds.length + draft.seatTypeIds.length > 0 ||
		draft.availableFrom !== null ||
		draft.availableUntil !== null;
	const images = draft.images;
	const day = (key: "availableFrom" | "availableUntil", label: "from" | "until") => (
		<div>
			<Checkbox
				label={t(label)}
				checked={draft[key] !== null}
				onChange={(isSet) => set({ [key]: isSet ? today : null })}
			/>
			{draft[key] !== null && <DateField value={draft[key]} today={today} onChange={(date) => set({ [key]: date })} />}
		</div>
	);
	return (
		<>
			<Sheet
				isOpen
				onClose={close}
				title={t(course ? "edit" : "addTitle")}
				footer={
					<Button variant="primary" isBusy={courses.isBusy} onClick={() => void save()}>
						{t("save")}
					</Button>
				}>
				<FormStack>
					<Field label={t("name")} isRequired error={hasTried && problems.name ? t("needName") : null}>
						<Input value={draft.name} maxLength={100} onChange={(event) => set({ name: event.target.value })} />
					</Field>
					<div className="flex flex-col gap-2">
						<div className="flex flex-wrap items-end gap-3">
							<Field label={t("price")} className="w-40">
								<AmountInput
									unit={t("yen")}
									value={draft.priceAmount}
									onChange={(priceAmount) => set({ priceAmount })}
								/>
							</Field>
							<ChipGroup
								label={t("priceUnit")}
								options={(["person", "group"] as const).map((value) => ({ value, label: t(`unit_${value}`) }))}
								value={draft.priceUnit}
								onChange={(priceUnit) => set({ priceUnit })}
							/>
						</div>
						{draft.priceAmount === null && <p className="text-note text-ink-3">{t("priceHint")}</p>}
					</div>
					<Field label={t("description")} hint={t("descriptionHint")}>
						<Textarea
							value={draft.description}
							maxLength={2000}
							className="min-h-28"
							onChange={(event) => set({ description: event.target.value })}
						/>
					</Field>
					<CourseDishes
						names={course?.dishNames ?? null}
						isStale={draft.name !== before.name || draft.description !== before.description}
					/>
					<div
						role="group"
						aria-label={t("partyRange")}
						tabIndex={-1}
						data-invalid={Boolean(hasTried && problems.maxParty)}
						className="flex flex-col gap-1.5 outline-none">
						<div className="flex flex-wrap gap-x-6 gap-y-3">
							<Field label={t("partyMin")}>
								<Stepper value={draft.minParty} min={1} unit={t("people")} onChange={(minParty) => set({ minParty })} />
							</Field>
							<Field label={t("partyMax")}>
								<Stepper value={draft.maxParty} min={1} unit={t("people")} onChange={(maxParty) => set({ maxParty })} />
							</Field>
						</div>
						{hasTried && problems.maxParty && (
							<p role="alert" className="text-note font-semibold text-danger">
								{t("partyOrder")}
							</p>
						)}
					</div>
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("duration")}</span>
						<ChipGroup
							label={t("duration")}
							options={[
								{ value: "default", label: t("durationDefault") },
								{ value: "own", label: t("durationOwn") },
							]}
							value={draft.durationMinutes === null ? "default" : "own"}
							onChange={(value) => set({ durationMinutes: value === "own" ? 120 : null })}
						/>
						{draft.durationMinutes !== null && (
							<Stepper
								label={t("duration")}
								value={draft.durationMinutes}
								min={15}
								max={720}
								step={15}
								unit={t("minuteUnit")}
								onChange={(durationMinutes) => set({ durationMinutes })}
							/>
						)}
					</div>
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("deadline")}</span>
						<ChipGroup
							label={t("deadline")}
							options={DEADLINES.map((value) => ({ value, label: t(`deadline_${value}`) }))}
							value={deadline}
							onChange={(kind) => set(withDeadline(kind))}
						/>
						{deadline === "hours" && (
							<Stepper
								label={t("deadline_hours")}
								value={Math.max(1, Math.round(draft.leadMinutes / 60))}
								min={1}
								max={720}
								unit={t("hourUnit")}
								onChange={(hours) => set({ leadMinutes: hours * 60 })}
							/>
						)}
						{deadline === "days" && (
							<div className="flex flex-wrap items-center gap-3">
								<Stepper
									label={t("deadline_days")}
									value={draft.cutoffDays ?? 0}
									max={60}
									unit={t("dayUnit")}
									onChange={(cutoffDays) => set({ cutoffDays })}
								/>
								<div className="w-28">
									<TimeField
										aria-label={t("deadlineTime")}
										value={draft.cutoffMinute ?? 24 * 60}
										from={0}
										to={24 * 60}
										step={30}
										onChange={(cutoffMinute) => set({ cutoffMinute })}
									/>
								</div>
							</div>
						)}
					</div>
					<div className="flex flex-col gap-1.5">
						<span className="text-body font-semibold">{t("dailyLimit")}</span>
						<ChipGroup
							label={t("dailyLimit")}
							options={[
								{ value: "none", label: t("dailyNone") },
								{ value: "own", label: t("dailyOwn") },
							]}
							value={draft.dailyLimit === null ? "none" : "own"}
							onChange={(value) => set({ dailyLimit: value === "own" ? 20 : null })}
						/>
						{draft.dailyLimit !== null && (
							<>
								<Stepper
									label={t("dailyLimit")}
									value={draft.dailyLimit}
									min={1}
									max={9999}
									unit={t("dailyUnit")}
									onChange={(dailyLimit) => set({ dailyLimit })}
								/>
								<p className="text-note text-ink-3">{t("dailyHint")}</p>
							</>
						)}
					</div>
					<div role="group" aria-label={t("photos")} className="flex flex-col gap-3">
						<p className="-mb-2 text-note text-ink-3">{t("photosHint")}</p>
						{Array.from({ length: Math.min(MAX_COURSE_IMAGES, images.length + 1) }, (_, index) => (
							<ImageField
								// 外したあとに、次の写真の知らせが前の欄へ残らないように
								key={images[index]?.thumbUrl ?? `new-${images.length}`}
								label={t("photoN", { n: index + 1 })}
								image={images[index] ?? null}
								onChange={(image) =>
									set({
										images: image
											? [...images.slice(0, index), image, ...images.slice(index + 1)]
											: images.filter((_, at) => at !== index),
									})
								}
							/>
						))}
					</div>
					<Switch
						label={t("webVisible")}
						description={t("webVisibleBody")}
						checked={draft.isWebVisible}
						onChange={(isWebVisible) => set({ isWebVisible })}
					/>
					{course && (
						<div className="flex flex-col items-start gap-1">
							<span className="text-body font-semibold">{t("payment")}</span>
							<span className="text-body">{paymentText(course, t)}</span>
							<p className="text-note text-ink-3">{t("paymentBody")}</p>
							{can("payment_policy:write") && (
								<LinkButton to={`/app/${store.id}/settings/payments`} variant="quiet" className="-ml-3">
									{t("toPayments")}
								</LinkButton>
							)}
						</div>
					)}
					<div>
						<Disclosure title={t("limits")} summary={t(hasLimits ? "limitsSet" : "limitsHint")}>
							<Choices
								label={t("days")}
								hint={t("daysHint")}
								options={weekdays}
								value={draft.daysOfWeek.map(String)}
								onChange={(days) => set({ daysOfWeek: days.map(Number).sort() })}
							/>
							<Choices
								label={t("when")}
								hint={t("whenHint")}
								options={list.servicePeriods.map((period) => ({
									value: period.id,
									label: `${period.name} ${formatMinute(period.startMinute)}〜${formatMinute(period.endMinute)}`,
								}))}
								value={draft.servicePeriodIds}
								onChange={(servicePeriodIds) => set({ servicePeriodIds })}
							/>
							<Choices
								label={t("seats")}
								hint={t("seatsHint")}
								options={list.seatTypes.map((seat) => ({ value: seat.id, label: seat.name }))}
								value={draft.seatTypeIds}
								onChange={(seatTypeIds) => set({ seatTypeIds })}
							/>
							<div
								role="group"
								aria-label={t("period")}
								tabIndex={-1}
								data-invalid={Boolean(hasTried && problems.availableUntil)}
								className="flex flex-col gap-1 outline-none">
								<span className="text-body font-semibold">{t("period")}</span>
								{day("availableFrom", "from")}
								{day("availableUntil", "until")}
								{hasTried && problems.availableUntil && (
									<p role="alert" className="text-note font-semibold text-danger">
										{t("dateOrder")}
									</p>
								)}
							</div>
						</Disclosure>
						<TranslationsField
							value={draft.translations}
							onChange={(translations) => set({ translations })}
							source={draft}
						/>
					</div>
				</FormStack>
			</Sheet>
			<ConfirmDialog
				isOpen={isLeaving}
				onClose={() => setIsLeaving(false)}
				onConfirm={onClose}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("discard")}
			/>
		</>
	);
}

/** 選べるものが店に無ければ、欄ごと出さない */
function Choices({
	label,
	hint,
	options,
	value,
	onChange,
}: {
	label: string;
	hint: string;
	options: readonly { value: string; label: string }[];
	value: readonly string[];
	onChange: (value: string[]) => void;
}) {
	if (options.length === 0) return null;
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-body font-semibold">{label}</span>
			<ChipMultiGroup label={label} options={options} value={value} onChange={onChange} />
			<p className="text-note text-ink-3">{hint}</p>
		</div>
	);
}

/** 予約の画面で、このコースを先に表示する料理。保存した名前と説明から、API が判定する（入力の途中の内容では判定しない） */
function CourseDishes({
	names,
	isStale,
}: {
	/** null は、保存する前の新しいコース */
	names: readonly string[] | null;
	isStale: boolean;
}) {
	const t = useT(courseMessages);
	return (
		<section aria-label={t("dishes")} className="flex flex-col gap-1.5">
			<h3 className="text-body font-semibold">{t("dishes")}</h3>
			<p className="text-note text-ink-3">
				{t(names === null ? "dishesBodyNew" : names.length > 0 ? "dishesBody" : "dishesBodyNone")}
			</p>
			{names !== null && names.length > 0 && (
				<ul className="flex flex-wrap gap-1.5">
					{names.map((name) => (
						<li key={name} className="max-w-full">
							<Badge>{name}</Badge>
						</li>
					))}
				</ul>
			)}
			{names !== null && isStale && (
				<p role="status" className="text-note font-semibold text-ink-2">
					{t("dishesStale")}
				</p>
			)}
		</section>
	);
}
