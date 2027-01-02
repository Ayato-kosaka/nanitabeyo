import { MAX_ITEMS_PER_REQUEST, MAX_MENU_ITEMS, type MenuCatalog } from "@shared/contracts/menus";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ActionBar } from "../../../features/menus/ActionBar";
import {
	previousValues,
	useMenuAccess,
	useMenuCatalog,
	useMenuEditor,
	type ItemEdit,
} from "../../../features/menus/api";
import { listSearch } from "../../../features/menus/listPlace";
import { sectionsOf } from "../../../features/menus/reading/draft";
import { readingMessages } from "../../../features/menus/reading/messages";
import { planReading, toItemEdits, toNewItems } from "../../../features/menus/reading/plan";
import { RegisterSettings } from "../../../features/menus/reading/RegisterSettings";
import { ReviewTable } from "../../../features/menus/reading/ReviewTable";
import { SourceInput } from "../../../features/menus/reading/SourceInput";
import { useReading, type Reading } from "../../../features/menus/reading/useReading";
import { stopAtInvalidAmount } from "../../../features/menus/wholeNumber";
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

/** 確認の表と登録。見出しを作成してから、登録済みの料理を更新し、新しい料理を登録する */
function Review({ reading, catalog }: { reading: Reading; catalog: MenuCatalog }) {
	const t = useT(readingMessages);
	const { store } = useStore();
	const navigate = useNavigate();
	const editor = useMenuEditor();
	const [isPublishing, setIsPublishing] = useState(false);
	const [isApplying, setIsApplying] = useState(false);
	const { rows, isReading } = reading;
	const plan = useMemo(() => planReading(rows, catalog), [rows, catalog]);
	const { creates, updates } = plan;
	const { held } = plan.counts;
	const undecided = creates.filter(({ row }) => row.category === null).length;
	const blocked = isReading
		? t("applyReading")
		: creates.length + updates.length === 0
			? held > 0
				? t("applyBlocked", { n: held })
				: t("applyNothing")
			: catalog.items.length + creates.length > MAX_MENU_ITEMS
				? t("applyTooMany", { max: MAX_MENU_ITEMS, n: catalog.items.length })
				: null;

	/** 途中で失敗した場合は false。再度登録すれば続きから入る（登録済みの行は、変更なしと判定される） */
	const register = async (): Promise<boolean> => {
		const sectionIds = new Map(catalog.sections.map(({ id, name }) => [name, id]));
		const named = [
			...creates.map(({ record }) => record.sectionName),
			...updates.map(({ patch }) => patch.sectionName ?? null),
		];
		for (const name of sectionsOf(named.map((section) => ({ section })))) {
			if (sectionIds.has(name)) continue;
			const created = await editor.sections.add(name);
			if (!created.ok) return false;
			sectionIds.set(name, created.data.id);
		}
		const undo: ItemEdit[] = [];
		const edits = toItemEdits(updates, sectionIds);
		for (let from = 0; from < edits.length; from += MAX_ITEMS_PER_REQUEST) {
			const part = edits.slice(from, from + MAX_ITEMS_PER_REQUEST);
			const result = await editor.saveItems(part);
			if (!result.ok) return false;
			const saved = new Map(result.data.items.map((item) => [item.id, item]));
			for (const { item, set } of part) undo.push({ item: saved.get(item.id) ?? item, set: previousValues(item, set) });
		}
		const items = toNewItems(creates, sectionIds, isPublishing);
		/** 前回の登録が完了していて、その後に変更された料理 */
		const registered = new Set<string>();
		for (let from = 0; from < items.length; from += MAX_ITEMS_PER_REQUEST) {
			const result = await editor.addItems(items.slice(from, from + MAX_ITEMS_PER_REQUEST));
			if (!result.ok) return false;
			result.data.registeredIds?.forEach((id) => registered.add(id));
		}
		const added = items.filter((item) => !registered.has(item.id));
		const published = added.filter((item) => item.isPublished).length;
		const results = [
			added.length > 0 &&
				(published > 0 ? t("appliedPublished", { n: added.length, published }) : t("applied", { n: added.length })),
			undo.length > 0 && t("updated", { n: undo.length }),
			registered.size > 0 && t("alreadyAdded", { n: registered.size }),
		].filter(Boolean);
		showToast({
			message: `${results.join(t("sentenceEnd"))}${held > 0 ? t("stillHeld", { n: held }) : ""}`,
			action:
				undo.length === 0
					? undefined
					: {
							label: t("undoUpdates"),
							onPress: async () => {
								for (let from = 0; from < undo.length; from += MAX_ITEMS_PER_REQUEST)
									if (!(await editor.saveItems(undo.slice(from, from + MAX_ITEMS_PER_REQUEST))).ok) return;
								showToast({ message: t("updatesUndone", { n: undo.length }) });
							},
						},
		});
		return true;
	};
	const apply = async () => {
		if (stopAtInvalidAmount()) return;
		setIsApplying(true);
		const left = rows.filter((row) => plan.rows.get(row.id)?.kind === "held");
		const isDone = await register();
		setIsApplying(false);
		if (!isDone) return;
		reading.finish(left);
		// 確認が残る行がある場合は、この画面で続ける
		if (left.length > 0) return window.scrollTo({ top: 0 });
		// 種類が未確定の料理が残る場合は、続けて設定できるように絞り込んで表示する
		void navigate(`/app/${store.id}/menus${undecided > 0 ? "?filter=uncategorized" : ""}`);
	};
	const counts = { n: creates.length, m: updates.length };
	return (
		<>
			<ReviewTable reading={reading} plan={plan} registered={catalog.sections} />
			<RegisterSettings
				reading={reading}
				plan={plan}
				isPublishing={isPublishing}
				onPublishingChange={setIsPublishing}
			/>
			<p className="px-1 text-note text-ink-3">{t("allergy")}</p>
			<ActionBar className="flex-wrap items-center justify-end gap-3">
				{held > 0 && !blocked && <p className="text-note font-semibold text-warn">{t("applyHeld", { n: held })}</p>}
				<Button variant="primary" isBusy={isApplying} disabledReason={blocked} onClick={() => void apply()}>
					{updates.length === 0
						? t("apply", counts)
						: creates.length === 0
							? t("applyUpdates", counts)
							: t("applyBoth", counts)}
				</Button>
			</ActionBar>
		</>
	);
}
