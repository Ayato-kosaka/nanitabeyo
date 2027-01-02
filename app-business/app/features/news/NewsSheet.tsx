import { NEWS_BODY_MAX, NEWS_MAX_DAYS, NEWS_TITLE_MAX, type StoreNews } from "@shared/contracts/storeNews";
import { useState } from "react";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Button,
	ConfirmDialog,
	DateField,
	Field,
	FormStack,
	Input,
	Notice,
	Sheet,
	showToast,
	Switch,
	Textarea,
	TimeField,
} from "../../ui";
import { TranslationsField } from "../menus/TranslationsField";
import { ImageField } from "../photos/ImageField";
import {
	fromFieldTranslations,
	newDraft,
	periodError,
	toBody,
	toDraft,
	toFieldTranslations,
	toMoment,
	type Moment,
	type NewsDraft,
} from "./draft";
import { newsMessages } from "./messages";
import type { News } from "./useNews";

/** お知らせ 1 件の作成と編集 */
export function NewsSheet({ news, api, onClose }: { news: StoreNews | null; api: News; onClose: () => void }) {
	const t = useT(newsMessages);
	const { store } = useStore();
	const zone = store.timeZone;
	const [nowMs] = useState(() => Date.now());
	const [first] = useState(() => (news ? toDraft(news, zone) : newDraft(nowMs, zone)));
	const [draft, setDraft] = useState(first);
	// 送り直しても 2 件にならないよう、開いている間は同じ ID を使う
	const [id] = useState(() => news?.id ?? crypto.randomUUID());
	const [hasTried, setHasTried] = useState(false);
	const [asking, setAsking] = useState<"remove" | "leave" | null>(null);
	const set = (part: Partial<NewsDraft>) => setDraft((current) => ({ ...current, ...part }));
	const isDirty = JSON.stringify(draft) !== JSON.stringify(first);
	const isTitleMissing = draft.title.trim() === "";
	const period = periodError(draft, zone);
	const today = toMoment(nowMs, zone).date;

	const save = async () => {
		setHasTried(true);
		if (isTitleMissing || period) return focusFirstInvalid("[role=dialog]");
		const body = toBody(draft, zone);
		const result = news
			? await api.send("PATCH", `/news/${id}`, { ...body, lockNo: news.lockNo })
			: await api.send("POST", "/news", { ...body, id });
		if (!result.ok) return;
		showToast({ message: t("saved") });
		onClose();
	};
	const remove = async () => {
		setAsking(null);
		if (!(await api.send("DELETE", `/news/${id}`)).ok) return;
		showToast({ message: t("removed") });
		onClose();
	};
	const moment = (key: "starts" | "ends") => {
		const isEnd = key === "ends";
		const change = (part: Partial<Moment>) => set({ [key]: { ...draft[key], ...part } });
		return (
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="w-20 text-body font-semibold">{t(key)}</span>
				<DateField value={draft[key].date} today={today} onChange={(date) => change({ date })} />
				<div className="w-28">
					<TimeField
						aria-label={t(isEnd ? "endTime" : "startTime")}
						value={draft[key].minute}
						from={isEnd ? 30 : 0}
						to={isEnd ? 1440 : 1410}
						step={30}
						onChange={(minute) => change({ minute })}
					/>
				</div>
			</div>
		);
	};
	return (
		<Sheet
			isOpen
			onClose={() => (isDirty ? setAsking("leave") : onClose())}
			title={t(news ? "editTitle" : "newTitle")}
			footer={
				<>
					{news && (
						<Button variant="quiet" className="mr-auto text-danger" onClick={() => setAsking("remove")}>
							{t("remove")}
						</Button>
					)}
					<Button variant="primary" isBusy={api.isBusy} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<Field
					label={t("subject")}
					hint={t("subjectHint")}
					isRequired
					error={hasTried && isTitleMissing ? t("needSubject") : null}>
					<Input
						value={draft.title}
						maxLength={NEWS_TITLE_MAX}
						onChange={(event) => set({ title: event.target.value })}
					/>
				</Field>
				<Field label={t("body")} hint={t("counter", { n: draft.body.length, max: NEWS_BODY_MAX })}>
					<Textarea
						className="min-h-36"
						value={draft.body}
						maxLength={NEWS_BODY_MAX}
						onChange={(event) => set({ body: event.target.value })}
					/>
				</Field>
				<ImageField label={t("image")} image={draft.image} onChange={(image) => set({ image })} />
				<div
					role="group"
					aria-label={t("periodTitle")}
					tabIndex={-1}
					data-invalid={Boolean(period)}
					className="flex flex-col gap-1.5 outline-none">
					<span className="text-body font-semibold">{t("periodTitle")}</span>
					<p className="text-note text-ink-3">{t("periodHint")}</p>
					{moment("starts")}
					{moment("ends")}
					{period && (
						<p role="alert" className="text-note font-semibold text-danger">
							{t(period === "order" ? "orderError" : "lengthError", { n: NEWS_MAX_DAYS })}
						</p>
					)}
					{news && news.endsMs <= nowMs && !isDirty && <Notice>{t("endedNote")}</Notice>}
				</div>
				<div className="divide-y divide-line border-y border-line">
					<Switch
						label={t("published")}
						description={t("publishedBody")}
						checked={draft.isPublished}
						onChange={(isPublished) => set({ isPublished })}
					/>
					<Switch
						label={t("showsOnBooking")}
						description={t("showsOnBookingBody")}
						checked={draft.showsOnBooking}
						onChange={(showsOnBooking) => set({ showsOnBooking })}
					/>
				</div>
				<TranslationsField
					value={toFieldTranslations(draft.translations)}
					onChange={(translations) => set({ translations: fromFieldTranslations(translations) })}
					source={{ name: draft.title, description: draft.body }}
					labels={{ name: "langTitle", description: "langBody" }}
				/>
			</FormStack>
			<ConfirmDialog
				isOpen={asking === "remove"}
				onClose={() => setAsking(null)}
				onConfirm={() => void remove()}
				title={t("removeTitle")}
				body={t("removeBody")}
				confirmLabel={t("remove")}
			/>
			<ConfirmDialog
				isOpen={asking === "leave"}
				onClose={() => setAsking(null)}
				onConfirm={onClose}
				title={t("leaveTitle")}
				body={t("leaveBody")}
				confirmLabel={t("leaveConfirm")}
			/>
		</Sheet>
	);
}
