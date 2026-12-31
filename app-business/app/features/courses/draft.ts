import { courseProblems, type StoreCourse, type UpdateCourseInput } from "@shared/contracts/courses";
import type { StoreImage } from "@shared/domain/storeImage";

/** 締め切りの決め方。画面では 1 つだけ選ばせる（2 つ効くと、店の人にも «結局いつまでか» が分からない） */
export const DEADLINES = ["none", "hours", "days"] as const;
export type Deadline = (typeof DEADLINES)[number];

export type CourseDraft = Omit<
	StoreCourse,
	| "id"
	| "description"
	| "priceCurrency"
	| "images"
	| "sortOrder"
	| "lockNo"
	| "upcomingCount"
	| "dishNames"
	| "payment"
	| "isActive"
> & { description: string; images: readonly StoreImage[] };

export const emptyCourse: CourseDraft = {
	name: "",
	description: "",
	priceAmount: null,
	priceUnit: "person",
	durationMinutes: null,
	minParty: 2,
	maxParty: 10,
	leadMinutes: 0,
	// 仕込みがあるので、«前日の 21 時まで» から始める
	cutoffDays: 1,
	cutoffMinute: 21 * 60,
	dailyLimit: null,
	daysOfWeek: [],
	availableFrom: null,
	availableUntil: null,
	servicePeriodIds: [],
	seatTypeIds: [],
	images: [],
	translations: {},
	isWebVisible: true,
};
export const courseDraftOf = (course: StoreCourse): CourseDraft => {
	const {
		id: _,
		description,
		priceCurrency: __,
		sortOrder: _s,
		lockNo: _l,
		upcomingCount: _u,
		dishNames: _d,
		payment: _p,
		isActive: _a,
		...rest
	} = course;
	return { ...rest, description: description ?? "" };
};

export const deadlineOf = (draft: Pick<CourseDraft, "cutoffDays" | "leadMinutes">): Deadline =>
	draft.cutoffDays !== null ? "days" : draft.leadMinutes > 0 ? "hours" : "none";
export const withDeadline = (kind: Deadline): Pick<CourseDraft, "cutoffDays" | "cutoffMinute" | "leadMinutes"> => ({
	leadMinutes: kind === "hours" ? 180 : 0,
	cutoffDays: kind === "days" ? 1 : null,
	cutoffMinute: kind === "days" ? 21 * 60 : null,
});

const toFields = ({ images, name, description, ...rest }: CourseDraft) => ({
	...rest,
	name: name.trim(),
	description: description.trim() || null,
	imagePaths: images.map((image) => image.path),
});
/** 変えた項目だけ。開いている間にほかの人が直した別の項目を、古い値で戻さない */
export function courseChange(before: CourseDraft, after: CourseDraft): Omit<UpdateCourseInput, "lockNo"> {
	const [was, now] = [toFields(before), toFields(after)];
	return Object.fromEntries(
		Object.entries(now).filter(
			([key, value]) => JSON.stringify(value) !== JSON.stringify(was[key as keyof typeof was]),
		),
	);
}
export const newCourseFields = (draft: CourseDraft) => {
	const { translations, daysOfWeek, servicePeriodIds, seatTypeIds, ...fields } = toFields(draft);
	return {
		...fields,
		translations,
		daysOfWeek: [...daysOfWeek],
		servicePeriodIds: [...servicePeriodIds],
		seatTypeIds: [...seatTypeIds],
	};
};

export function draftProblems(draft: CourseDraft): Partial<Record<"name" | "maxParty" | "availableUntil", true>> {
	const paths = courseProblems({ ...draft, daysOfWeek: [], servicePeriodIds: [], seatTypeIds: [], translations: {} });
	return {
		...(draft.name.trim() === "" && { name: true }),
		...Object.fromEntries(paths.map(({ path }) => [path, true])),
	};
}
