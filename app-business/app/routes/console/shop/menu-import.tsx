import { MAX_ITEMS_PER_REQUEST, MAX_MENU_ITEMS, type MenuCatalog } from "@shared/contracts/menus";
import { useState } from "react";
import { useNavigate } from "react-router";
import { ActionBar } from "../../../features/menus/ActionBar";
import { useMenuAccess, useMenuCatalog, useMenuEditor } from "../../../features/menus/api";
import { listSearch } from "../../../features/menus/listPlace";
import { isWaiting, sectionsOf, toNewItems } from "../../../features/menus/reading/draft";
import { readingMessages } from "../../../features/menus/reading/messages";
import { RegisterSettings } from "../../../features/menus/reading/RegisterSettings";
import { ReviewTable } from "../../../features/menus/reading/ReviewTable";
import { SourceInput } from "../../../features/menus/reading/SourceInput";
import { useReading, type Reading } from "../../../features/menus/reading/useReading";
import { stopAtInvalidAmount } from "../../../features/menus/wholeNumber";
import { focusFirstInvalid } from "../../../lib/focusInvalid";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	LinkButton,
	Notice,
	Page,
	showToast,
	SkeletonRows,
} from "../../../ui";

/** 写真・文章・ファイルから、料理をまとめて登録する */
export default function MenuImportScreen() {
	const t = useT(readingMessages);
	const { store } = useStore();
	const { canEdit, isDemo } = useMenuAccess();
	const { data: catalog, error, refetch } = useMenuCatalog();
	const reading = useReading(catalog);
	const [isDiscarding, setIsDiscarding] = useState(false);
	const list = `/app/${store.id}/menus${listSearch(store.id)}`;
	const { sources, rows, isReading, isSample } = reading;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			backTo={{ to: list, label: t("backToList") }}
			isDemo={isDemo || isSample}
			actions={
				sources.length > 0 &&
				!isReading && (
					<Button variant="quiet" onClick={() => (rows.length > 0 ? setIsDiscarding(true) : reading.reset())}>
						{t("restart")}
					</Button>
				)
			}>
			{!catalog ? (
				error ? (
					<ErrorState error={error} onRetry={() => void refetch()} />
				) : (
					<SkeletonRows />
				)
			) : !catalog.isLinked || !canEdit ? (
				<EmptyState
					title={t("notLinkedTitle")}
					body={t("notLinkedBody")}
					action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}
				/>
			) : (
				<div className="@container flex flex-col gap-4 pb-20">
					{isSample && <Notice tone="warn">{t("sample")}</Notice>}
					<SourceInput reading={reading} tax={catalog.tax} />
					{rows.length > 0 ? (
						<Review reading={reading} catalog={catalog} />
					) : (
						sources.length > 0 && !isReading && <EmptyState title={t("nothing")} body={t("nothingBody")} />
					)}
				</div>
			)}
			<ConfirmDialog
				isOpen={isDiscarding}
				onClose={() => setIsDiscarding(false)}
				onConfirm={() => {
					setIsDiscarding(false);
					reading.reset();
				}}
				title={t("restartTitle")}
				body={t("restartBody")}
				confirmLabel={t("restartConfirm")}
			/>
		</Page>
	);
}

/** 確認の表と登録。見出しを作成してから、500 品ずつ登録する */
function Review({ reading, catalog }: { reading: Reading; catalog: MenuCatalog }) {
	const t = useT(readingMessages);
	const { store } = useStore();
	const navigate = useNavigate();
	const editor = useMenuEditor();
	const [isPublishing, setIsPublishing] = useState(false);
	const [isApplying, setIsApplying] = useState(false);
	const { rows, isReading } = reading;
	const waiting = rows.filter(isWaiting).length;
	const nameless = rows.filter(({ name }) => name.trim() === "").length;
	const undecided = rows.filter(({ category }) => category === null).length;
	const blocked = isReading
		? t("applyReading")
		: waiting > 0
			? t("applyBlocked", { n: waiting })
			: nameless > 0
				? t("applyNames", { n: nameless })
				: catalog.items.length + rows.length > MAX_MENU_ITEMS
					? t("applyTooMany", { max: MAX_MENU_ITEMS, n: catalog.items.length })
					: null;

	const register = async (): Promise<boolean> => {
		const sectionIds = new Map(catalog.sections.map(({ id, name }) => [name, id]));
		for (const name of sectionsOf(rows)) {
			if (sectionIds.has(name)) continue;
			const created = await editor.sections.add(name);
			if (!created.ok) return false;
			sectionIds.set(name, created.data.id);
		}
		const items = toNewItems(rows, sectionIds, isPublishing);
		for (let from = 0; from < items.length; from += MAX_ITEMS_PER_REQUEST) {
			// 途中で失敗しても、再度登録すれば続きから入る（同じ ID の料理は 2 件にならない）
			if (!(await editor.addItems(items.slice(from, from + MAX_ITEMS_PER_REQUEST))).ok) return false;
		}
		const published = items.filter((item) => item.isPublished).length;
		showToast({
			message:
				published > 0 ? t("appliedPublished", { n: items.length, published }) : t("applied", { n: items.length }),
		});
		return true;
	};
	const apply = async () => {
		if (nameless > 0) return focusFirstInvalid("main");
		if (stopAtInvalidAmount()) return;
		setIsApplying(true);
		const isDone = await register();
		setIsApplying(false);
		if (!isDone) return;
		reading.reset();
		// 種類が未確定の料理が残る場合は、続けて設定できるように絞り込んで表示する
		void navigate(`/app/${store.id}/menus${undecided > 0 ? "?filter=uncategorized" : ""}`);
	};
	return (
		<>
			<ReviewTable reading={reading} registered={catalog.sections} />
			<RegisterSettings reading={reading} isPublishing={isPublishing} onPublishingChange={setIsPublishing} />
			<p className="px-1 text-note text-ink-3">{t("allergy")}</p>
			<ActionBar className="flex-wrap items-center justify-end gap-3">
				<Button variant="primary" isBusy={isApplying} disabledReason={blocked} onClick={() => void apply()}>
					{t("apply", { n: rows.length })}
				</Button>
			</ActionBar>
		</>
	);
}
