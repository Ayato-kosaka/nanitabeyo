import type { GuestBookingPage, GuestCourse } from "@shared/contracts/guestBooking";
import { coursesForParty } from "@shared/domain/guestBooking";
import { RadioGroup } from "radix-ui";
import { useId, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { Button, ChipGroup } from "../../ui";
import { Block } from "./Block";
import { BottomBar } from "./BottomBar";
import { useGuestFormat, useGuestT, type GuestFormat } from "./format";

const NONE = "none";

export function coursePrice(course: GuestCourse, format: GuestFormat, t: ReturnType<typeof useGuestT>): string | null {
	if (course.priceAmount === null) return null;
	const price = format.money(course.priceAmount, course.priceCurrency);
	return t(course.priceUnit === "person" ? "pricePerson" : "priceGroup", { price });
}

/** コースと席。どちらも «選ばない» が最初から選ばれていて、そのまま次へ進める */
export function CourseStep({
	page,
	partySize,
	courseId,
	seatTypeId,
	onCourse,
	onSeatType,
	onNext,
	onOtherTime,
	problem,
	isTimeProblem,
	isBusy,
	isBlocked,
}: {
	page: GuestBookingPage;
	partySize: number;
	courseId: string | null;
	seatTypeId: string | null;
	onCourse: (courseId: string | null) => void;
	onSeatType: (seatTypeId: string | null) => void;
	onNext: () => void;
	onOtherTime: () => void;
	problem: ReactNode;
	/** そのコースや席だと時刻が合わない。時刻を選び直す道を出す */
	isTimeProblem: boolean;
	isBusy: boolean;
	isBlocked: boolean;
}) {
	const t = useGuestT();
	const format = useGuestFormat();
	const id = useId();
	const courses = coursesForParty(page.courses, partySize);
	const options: { id: string; name: string; notes: (string | null)[]; image: string | null }[] = [
		{ id: NONE, name: t("courseNone"), notes: [t("courseNoneNote")], image: null },
		...courses.map((course) => ({
			id: course.id,
			name: course.name,
			notes: [
				[
					coursePrice(course, format, t),
					course.durationMinutes ? t("courseMinutes", { n: course.durationMinutes }) : null,
				]
					.filter(Boolean)
					.join(t("listSeparator")),
				course.description,
			],
			image: course.imageUrls[0] ?? null,
		})),
	];
	return (
		<>
			{courses.length > 0 && (
				<RadioGroup.Root
					aria-label={t("courseTitle")}
					value={courseId ?? NONE}
					onValueChange={(next) => onCourse(next === NONE ? null : next)}
					className="flex flex-col divide-y divide-line border-y border-line">
					{options.map((option) => (
						<label
							key={option.id}
							htmlFor={`${id}-${option.id}`}
							className="flex cursor-pointer items-start gap-3 py-3.5">
							<RadioGroup.Item
								id={`${id}-${option.id}`}
								value={option.id}
								className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-line-input bg-surface data-[state=checked]:border-2 data-[state=checked]:border-ink">
								<RadioGroup.Indicator className="size-3 rounded-full bg-ink" />
							</RadioGroup.Item>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="font-semibold">{option.name}</span>
								{option.notes.filter(Boolean).map((note, index) => (
									<span key={index} className={cx("text-note", index === 0 ? "text-ink-2" : "line-clamp-4 text-ink-3")}>
										{note}
									</span>
								))}
							</span>
							{option.image && (
								<img
									src={option.image}
									alt=""
									width={72}
									height={72}
									loading="lazy"
									decoding="async"
									className="size-18 shrink-0 rounded-m bg-surface-2 object-cover"
								/>
							)}
						</label>
					))}
				</RadioGroup.Root>
			)}
			{page.seatTypes.length > 1 && (
				<Block title={t("seat")}>
					<ChipGroup
						label={t("seat")}
						value={seatTypeId ?? NONE}
						onChange={(next) => onSeatType(next === NONE ? null : next)}
						options={[
							{ value: NONE, label: t("seatAny") },
							...page.seatTypes.map((seat) => ({ value: seat.id, label: seat.name })),
						]}
					/>
				</Block>
			)}
			<BottomBar
				notice={
					problem && (
						<>
							{problem}
							{isTimeProblem && (
								<Button size="l" onClick={onOtherTime}>
									{t("otherTime")}
								</Button>
							)}
						</>
					)
				}>
				<Button
					variant="primary"
					size="l"
					isFullWidth
					isBusy={isBusy}
					disabledReason={isBlocked ? t("holdOverTitle") : null}
					onClick={onNext}>
					{t("next")}
				</Button>
			</BottomBar>
		</>
	);
}
