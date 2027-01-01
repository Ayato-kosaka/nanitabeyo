import type { StoreCourse } from "@shared/contracts/courses";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { CourseSheet } from "../../../features/courses/CourseSheet";
import { courseMessages } from "../../../features/courses/messages";
import { courseFacts, priceText } from "../../../features/courses/text";
import { useCourses } from "../../../features/courses/useCourses";
import { StorePicture } from "../../../features/photos/StorePicture";
import { isApiError } from "../../../lib/api";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	IconButton,
	List,
	Menu,
	type MenuItem,
	Page,
	Section,
	showToast,
	SkeletonRows,
} from "../../../ui";

export default function CoursesScreen() {
	const t = useT(courseMessages);
	const courses = useCourses();
	/** null = 閉じている、"new" = 足す、ほかは直すコースの id */
	const [opened, setOpened] = useState<string | null>(null);
	const list = courses.data;
	const addButton = <Button onClick={() => setOpened("new")}>{t("add")}</Button>;
	const editing = list?.courses.find((course) => course.id === opened) ?? null;
	const groups = [
		{ key: "selling", isActive: true },
		{ key: "paused", isActive: false },
	] as const;
	return (
		<Page title={t("title")} lead={t("lead")} actions={list && list.courses.length > 0 && addButton}>
			{courses.error && !list ? (
				<ErrorState error={courses.error} onRetry={() => void courses.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : list.courses.length === 0 ? (
				<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={addButton} />
			) : (
				<div className="flex flex-col gap-5">
					{groups.map(({ key, isActive }) => {
						const rows = list.courses.filter((course) => course.isActive === isActive);
						if (rows.length === 0) return null;
						return (
							<Section key={key} title={t(key)} description={isActive ? undefined : t("pausedBody")}>
								<List>
									{rows.map((course) => (
										<CourseRow
											key={course.id}
											course={course}
											rows={rows}
											all={list.courses}
											courses={courses}
											onOpen={() => setOpened(course.id)}
										/>
									))}
								</List>
							</Section>
						);
					})}
				</div>
			)}
			{list && (editing || opened === "new") && (
				<CourseSheet key={opened} course={editing} list={list} courses={courses} onClose={() => setOpened(null)} />
			)}
		</Page>
	);
}

function CourseRow({
	course,
	rows,
	all,
	courses,
	onOpen,
}: {
	course: StoreCourse;
	/** 同じ見出しの中の並び */
	rows: readonly StoreCourse[];
	all: readonly StoreCourse[];
	courses: ReturnType<typeof useCourses>;
	onOpen: () => void;
}) {
	const t = useT(courseMessages);
	const [asking, setAsking] = useState<"remove" | "inUse" | null>(null);
	const { id, name } = course;
	const index = rows.indexOf(course);
	const setActive = async (isActive: boolean, lockNo = course.lockNo) => {
		const result = await courses.send("PATCH", `/courses/${id}`, { isActive, lockNo });
		if (!result.ok) return;
		showToast({
			message: t(isActive ? "resumedToast" : "pausedToast", { name }),
			action: { label: t("undo"), onPress: () => void setActive(!isActive, lockNo + 1) },
		});
	};
	const swapWith = (other: StoreCourse) =>
		void courses.send("PUT", "/courses/order", {
			ids: all.map((row) => (row.id === id ? other.id : row.id === other.id ? id : row.id)),
		});
	const remove = async () => {
		const result = await courses.send("DELETE", `/courses/${id}`, undefined, ["COURSE_IN_USE"]);
		if (result.ok) return showToast({ message: t("removed", { name }) });
		setAsking(isApiError(result.error) && result.error.code === "COURSE_IN_USE" ? "inUse" : null);
	};
	const operations: (MenuItem | false)[] = [
		{
			key: "active",
			label: t(course.isActive ? "pause" : "resume"),
			description: course.isActive ? t("pausedBody") : undefined,
			onSelect: () => void setActive(!course.isActive),
		},
		{
			key: "copy",
			label: t("copy"),
			onSelect: () =>
				void courses
					.send("POST", `/courses/${id}/copy`, { id: crypto.randomUUID() })
					.then((result) => result.ok && showToast({ message: t("copied") })),
		},
		index > 0 && { key: "up", label: t("moveUp"), onSelect: () => swapWith(rows[index - 1]) },
		index < rows.length - 1 && { key: "down", label: t("moveDown"), onSelect: () => swapWith(rows[index + 1]) },
		{ key: "remove", label: t("remove"), isDanger: true, onSelect: () => setAsking("remove") },
	];
	const picture = course.images[0];
	return (
		<li className="relative flex items-center gap-3 py-3 hover-fine:bg-surface-2">
			{picture && (
				<StorePicture
					image={picture}
					className={cx("size-16 shrink-0 self-start rounded-m sm:size-20", !course.isActive && "opacity-50")}
				/>
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<button
					type="button"
					onClick={onOpen}
					className="text-left text-section font-bold after:absolute after:inset-0 after:content-['']">
					{name}
				</button>
				<span className="text-body">{priceText(course, t)}</span>
				<span className="text-note text-ink-3">{courseFacts(course, t).join(" ／ ")}</span>
				{/* お客様が選択できないコースは、予約の画面に表示しない */}
				{course.isActive && course.isWebVisible && (
					<span className="text-note [overflow-wrap:anywhere] text-ink-3">
						{course.dishNames.length > 0 ? t("dishesRow", { names: course.dishNames.join("、") }) : t("dishesRowNone")}
					</span>
				)}
				{(course.upcomingCount > 0 || !course.isWebVisible) && (
					<span className="flex flex-wrap gap-1.5 pt-0.5">
						{course.upcomingCount > 0 && <Badge>{t("upcoming", { n: course.upcomingCount })}</Badge>}
						{!course.isWebVisible && <Badge>{t("staffOnly")}</Badge>}
					</span>
				)}
			</div>
			<div className="relative z-1">
				<Menu
					label={t("more", { name })}
					align="end"
					trigger={
						<IconButton label={t("more", { name })}>
							<MoreHorizontal aria-hidden className="size-5" />
						</IconButton>
					}
					groups={[{ items: operations.filter((item): item is MenuItem => item !== false) }]}
				/>
			</div>
			<ConfirmDialog
				isOpen={asking === "remove"}
				onClose={() => setAsking(null)}
				onConfirm={() => void remove()}
				title={t("removeTitle", { name })}
				body={t("removeBody")}
				confirmLabel={t("remove")}
				isDanger
				isBusy={courses.isBusy}
			/>
			<ConfirmDialog
				isOpen={asking === "inUse"}
				onClose={() => setAsking(null)}
				onConfirm={() => {
					setAsking(null);
					if (course.isActive) void setActive(false);
				}}
				title={t("inUseTitle", { name })}
				body={t("inUseBody")}
				confirmLabel={t("pause")}
			/>
		</li>
	);
}
