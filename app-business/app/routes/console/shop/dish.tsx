import type { ItemsResult, MenuCatalog, NewMenuItem } from "@shared/contracts/menus";
import type { MenuVideoProblem } from "@shared/contracts/storeMedia";
import type { VideoPreview } from "@shared/contracts/storeVideos";
import type { MenuItem } from "@shared/domain/menu";
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { ActionBar } from "../../../features/menus/ActionBar";
import { useMenuAccess, useMenuCatalog, useMenuEditor } from "../../../features/menus/api";
import { CategoryField } from "../../../features/menus/CategoryField";
import { CategoryMove } from "../../../features/menus/CategoryMove";
import { ConflictNotice } from "../../../features/menus/ConflictNotice";
import { DishDetails } from "../../../features/menus/DishDetails";
import { GuestPreview } from "../../../features/menus/GuestPreview";
import {
	changedFields,
	changeOf,
	draftOf,
	emptyDraft,
	isSending,
	problemsOf,
	withFields,
	type DraftField,
	type DraftProblem,
	type ItemDraft,
} from "../../../features/menus/itemDraft";
import { ItemPosts } from "../../../features/menus/ItemPosts";
import { listSearch } from "../../../features/menus/listPlace";
import { MediaField } from "../../../features/menus/MediaField";
import { menuMessages } from "../../../features/menus/messages";
import { Panel } from "../../../features/menus/Panel";
import { lunchCheckOf } from "../../../features/menus/serving";
import { ServingField } from "../../../features/menus/ServingField";
import { PendingPosts, SnsPostButton } from "../../../features/menus/SnsPosts";
import { StockField } from "../../../features/menus/StockField";
import { countLeftPosts } from "../../../features/menus/useItemPosts";
import { useWrite } from "../../../features/photos/useWrite";
import { isApiError } from "../../../lib/api";
import { cx } from "../../../lib/cx";
import { focusFirstInvalid } from "../../../lib/focusInvalid";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Button,
	ChipGroup,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Field,
	IconButton,
	Input,
	LinkButton,
	Menu,
	Notice,
	Page,
	showToast,
	SkeletonRows,
	Switch,
} from "../../../ui";

/** 料理の登録（menus/new）と編集（menus/:itemId）。同じ画面を使い、入力の順と表示を一致させる */
export default function DishScreen() {
	const { itemId } = useParams();
	const [search] = useSearchParams();
	const t = useT(menuMessages);
	const { store } = useStore();
	const { canEdit } = useMenuAccess();
	const { data: catalog, error, refetch } = useMenuCatalog();
	const list = `/app/${store.id}/menus${listSearch(store.id)}`;
	const backTo = { to: list, label: t("backToList") };
	const title = t(itemId ? "editItem" : "newItem");
	/** 続けて登録するたびに画面を初期化する。直前の料理の設定（税・時間帯・公開の状態）は引き継ぐ */
	const [round, setRound] = useState<{ n: number; like?: ItemDraft }>({ n: 0 });

	if (!catalog) {
		return (
			<Page title={title} backTo={backTo}>
				{error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <SkeletonRows count={8} />}
			</Page>
		);
	}
	const item = itemId ? catalog.items.find(({ id }) => id === itemId) : null;
	if (item === undefined || !catalog.isLinked || !canEdit) {
		const isGone = item === undefined;
		return (
			<Page title={title} backTo={backTo}>
				<EmptyState
					title={t(isGone ? "gone" : catalog.isLinked ? "noEditTitle" : "notLinkedTitle")}
					body={t(isGone ? "goneBody" : catalog.isLinked ? "noEditBody" : "notLinkedBody")}
					action={<LinkButton to={list}>{t("backToList")}</LinkButton>}
				/>
			</Page>
		);
	}
	const section = search.get("section");
	return (
		<DishForm
			key={item?.id ?? round.n}
			catalog={catalog}
			item={item}
			initial={
				item
					? draftOf(item)
					: emptyDraft(
							round.like ? round.like.sectionId : catalog.sections.some(({ id }) => id === section) ? section : null,
							round.like,
						)
			}
			isContinued={round.n > 0}
			backTo={backTo}
			onNext={(like) => setRound(({ n }) => ({ n: n + 1, like }))}
		/>
	);
}

type Conflict = { theirs: ItemDraft; lockNo: number; fields: DraftField[] };
/** 登録・保存した後の動作 */
type After = "leave" | "next";

function DishForm({
	catalog,
	item,
	initial,
	isContinued,
	backTo,
	onNext,
}: {
	catalog: MenuCatalog;
	/** null は新しい料理 */
	item: MenuItem | null;
	initial: ItemDraft;
	/** 続けて登録する 2 品以降 */
	isContinued: boolean;
	backTo: { to: string; label: string };
	onNext: (like: ItemDraft) => void;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const { isDemo } = useMenuAccess();
	const client = useQueryClient();
	const navigate = useNavigate();
	const editor = useMenuEditor();
	const { write } = useWrite();
	const [before, setBefore] = useState(initial);
	const [draft, setDraft] = useState(initial);
	const [posts, setPosts] = useState<readonly VideoPreview[]>([]);
	/** 編集を始めた時点の版。ほかの担当者の保存で一覧が新しくなっても、変えない */
	const lockNo = useRef(item?.lockNo ?? 0);
	const newId = useRef(crypto.randomUUID());
	const [hasTried, setHasTried] = useState(false);
	/** 店舗が確認した昼の価格。別の金額に変更した場合は、再度確認する */
	const [checkedLunch, setCheckedLunch] = useState<number | null>(null);
	/** 変更を取り消した回数。入力欄の開閉も最初の状態に戻す */
	const [resetCount, setResetCount] = useState(0);
	const [conflict, setConflict] = useState<Conflict | null>(null);
	/** 写真・動画の送信の完了を待っている操作 */
	const [waiting, setWaiting] = useState<After | null>(null);
	const [view, setView] = useState<"form" | "preview">("form");
	const [isSaving, setIsSaving] = useState(false);
	const isLeaving = useRef(false);
	const top = useRef<HTMLDivElement>(null);
	/** 直前に操作した欄 */
	const touched = useRef<Element | null>(null);

	const set = (part: Partial<ItemDraft>) => setDraft((current) => ({ ...current, ...part }));
	const unchecked = lunchCheckOf(item && before, draft);
	const lunchCheck = draft.lunchPriceAmount === checkedLunch ? null : unchecked;
	const problems: Partial<Record<DraftField, DraftProblem | "needLunchCheck">> = {
		...(lunchCheck && { price: "needLunchCheck" }),
		...problemsOf(draft),
		// SNS の投稿は、料理の種類ごとに登録する
		...(posts.length > 0 && !draft.dishCategory && { category: "needCategory" }),
	};
	const errorOf = (field: DraftField) => {
		const problem = hasTried ? problems[field] : undefined;
		// 送信中は誤りではないため、画面下のバーで完了を待つ
		if (!problem || problem === "mediaSending") return null;
		if (problem === "needLunchCheck") return t("lunchLeftBody");
		return t(problem === "mediaFailed" ? "needMediaFailed" : problem);
	};
	const fields = changedFields(before, draft);
	const isDirty = fields.length > 0 || posts.length > 0 || draft.media.some((media) => !media.input);

	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			isDirty && !isLeaving.current && currentLocation.pathname !== nextLocation.pathname,
	);
	useEffect(() => {
		if (!isDirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		addEventListener("beforeunload", warn);
		return () => removeEventListener("beforeunload", warn);
	}, [isDirty]);
	// 変更すると、画面の下に保存の操作が現れる。操作中の欄が、その下に隠れないようにする
	useEffect(() => {
		if (isDirty) touched.current?.scrollIntoView?.({ block: "nearest" });
	}, [isDirty]);
	// 続けて登録する場合は、先頭の «写真・動画» から始める
	useEffect(() => {
		if (!isContinued) return;
		document.getElementById("main")?.scrollTo({ top: 0 });
		top.current?.querySelector<HTMLElement>("[role=group]")?.focus({ preventScroll: true });
	}, [isContinued]);

	const leave = () => {
		isLeaving.current = true;
		void navigate(backTo.to);
	};
	/** 動画の登録を API が拒否した場合に、その動画に理由を表示する */
	const showVideoProblem = (error: unknown) => {
		if (!isApiError(error) || error.code !== "MENU_VIDEO_INVALID") return;
		const problem = (error.details as { reason?: MenuVideoProblem } | null)?.reason ?? "not_found";
		setDraft((current) => ({
			...current,
			media: current.media.map((media) =>
				media.video?.source
					? { ...media, input: null, error: t(`video_${problem}`), video: { ...media.video, problem } }
					: media,
			),
		}));
		focusFirstInvalid("main");
	};
	/** SNS の投稿を、保存した料理に関連付けて登録する */
	const addPosts = async (itemId: string) => {
		let isFailed = false;
		for (const { url } of posts) {
			const body = { url, menuItemIds: [itemId], dishCategoryId: draft.dishCategory?.id };
			isFailed = !(await write("POST", "/videos", body)).ok || isFailed;
		}
		if (posts.length > 0) await client.invalidateQueries({ queryKey: ["videos", store.id] });
		if (isFailed) showToast({ message: t("snsFailed"), tone: "failed" });
	};

	const add = async (after: After) => {
		const values = changeOf(draft, changedFields(emptyDraft(null), { ...draft, isPublished: true }));
		const row = {
			...values,
			id: newId.current,
			name: draft.name.trim(),
			isPublished: draft.isPublished,
		} as NewMenuItem;
		const result = await editor.addItems([row], ["MENU_VIDEO_INVALID"]);
		if (!result.ok) return showVideoProblem(result.error);
		showToast({ message: t(draft.isPublished ? "added" : "addedDraft", { name: draft.name.trim() }) });
		await addPosts(newId.current);
		if (after === "next") onNext(draft);
		else leave();
	};
	/** 種類を変更した場合は、変更前の種類に残った投稿の件数を示す */
	const savedMessage = async (current: MenuItem, { keptPostCount = 0 }: ItemsResult) => {
		const name = draft.name.trim();
		const from = fields.includes("category") ? current.dishCategory : null;
		const n = from ? await countLeftPosts(client, store.id, current, keptPostCount) : 0;
		return from && n > 0 ? t("savedMoved", { name, n, from: from.name }) : t("saved", { name });
	};
	const save = async (current: MenuItem, version = lockNo.current): Promise<void> => {
		if (fields.length > 0) {
			const edit = { item: { ...current, lockNo: version }, set: changeOf(draft, fields) };
			const quiet = ["EDITED_BY_OTHERS", "MENU_VIDEO_INVALID"];
			const result = await editor.saveItems([edit], (saved) => savedMessage(current, saved), quiet);
			if (!result.ok) {
				if (!isApiError(result.error) || result.error.code !== "EDITED_BY_OTHERS")
					return showVideoProblem(result.error);
				const latest = await editor.latest(current.id);
				// 削除されていれば、一覧の読み直しで «見つかりません» の表示に変わる
				if (!latest) return;
				const theirs = draftOf(latest);
				const clashing = changedFields(before, theirs).filter((field) => fields.includes(field));
				// 別々の項目を変更しただけであれば、確認せずに両方を残す
				if (clashing.length === 0) return save(latest, latest.lockNo);
				setConflict({ theirs, lockNo: latest.lockNo, fields: clashing });
				document.getElementById("main")?.scrollTo({ top: 0 });
				return;
			}
		}
		await addPosts(current.id);
		leave();
	};
	const run = async (after: After) => {
		setIsSaving(true);
		await (item ? save(item) : add(after));
		setIsSaving(false);
	};
	const submit = (after: After) => {
		setHasTried(true);
		const blocking = Object.values(problems).filter((problem) => problem !== "mediaSending");
		if (blocking.length > 0) {
			setWaiting(null);
			setView("form");
			return focusFirstInvalid("main");
		}
		if (draft.media.some(isSending)) return setWaiting(after);
		setWaiting(null);
		void run(after);
	};
	const isSendingMedia = draft.media.some(isSending);
	useEffect(() => {
		if (waiting && !isSendingMedia) submit(waiting);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 送信の完了だけを契機にする
	}, [isSendingMedia]);

	/** 変換の状態は保存後も変わるため、一覧の最新の値を表示する */
	const media = draft.media.map((one) => {
		const status = one.video && item?.media.find(({ id }) => id === one.key)?.video?.status;
		return status ? { ...one, video: { ...one.video!, status } } : one;
	});
	const shown = { ...draft, media };
	const preview = <GuestPreview draft={shown} item={item} tax={catalog.tax} serviceDate={catalog.serviceDate} />;
	const isBusy = isSaving || waiting !== null;
	const info = (
		<Panel title={t("info")}>
			<div className="grid items-start gap-5 @min-[560px]:grid-cols-2 @min-[800px]:grid-cols-1 @min-[960px]:grid-cols-2 has-[[data-wide]]:grid-cols-1!">
				<Field label={t("name")} isRequired error={errorOf("name")}>
					<Input
						value={draft.name}
						maxLength={100}
						autoComplete="off"
						onChange={(event) => set({ name: event.target.value })}
					/>
				</Field>
				<CategoryField
					key={`category-${resetCount}`}
					name={draft.name}
					value={draft.dishCategory}
					error={errorOf("category")}
					isRequired={draft.isPublished || posts.length > 0}
					onChange={(dishCategory) => set({ dishCategory })}
					saved={before.dishCategory}
					effect={
						item &&
						before.dishCategory && (
							<CategoryMove
								item={item}
								from={before.dishCategory}
								to={draft.dishCategory?.id === before.dishCategory.id ? null : draft.dishCategory}
							/>
						)
					}
				/>
			</div>
		</Panel>
	);
	const serving = (
		<ServingField
			key={`serving-${resetCount}`}
			draft={draft}
			saved={before}
			tax={catalog.tax}
			error={errorOf("price")}
			lunchCheck={lunchCheck}
			onConfirmLunch={() => setCheckedLunch(draft.lunchPriceAmount)}
			onChange={set}
		/>
	);
	return (
		<Page
			title={t(item ? "editItem" : "newItem")}
			lead={item?.name}
			backTo={backTo}
			isDemo={isDemo}
			actions={
				<div className="flex items-center gap-3">
					<Switch label={t("published")} checked={draft.isPublished} onChange={(isPublished) => set({ isPublished })} />
					{item && (
						<Menu
							label={t("more")}
							align="end"
							trigger={
								<IconButton label={t("more")} isBordered>
									<MoreHorizontal aria-hidden className="size-5" />
								</IconButton>
							}
							groups={[
								{
									items: [
										{
											key: "copy",
											label: t("copy"),
											description: t("copyHint"),
											onSelect: () =>
												void editor.copyItem(item).then((copied) => {
													if (!copied) return;
													showToast({ message: t("copied", { name: item.name }) });
													void navigate(`../${copied.id}`, { relative: "path" });
												}),
										},
									],
								},
								{
									items: [
										{
											key: "remove",
											label: t("remove"),
											description: t("removeHint"),
											isDanger: true,
											onSelect: () => {
												leave();
												const edit = { item, set: { isDeleted: true } };
												void editor.saveItems([edit], t("itemRemoved", { name: item.name }));
											},
										},
									],
								},
							]}
						/>
					)}
				</div>
			}>
			<div
				ref={top}
				onPointerDownCapture={({ target }) => (touched.current = target as Element)}
				onFocusCapture={({ target }) => (touched.current = target)}
				className="@container [&_*]:scroll-mb-[calc(var(--action-bar-h,72px)+16px)] max-md:[&_*]:scroll-mb-[calc(var(--action-bar-h,72px)+72px+env(safe-area-inset-bottom))]">
				{!catalog.canPublish && (
					<div className="pb-4">
						<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}>
							{t("notVerified")}
						</Notice>
					</div>
				)}
				<div className="pb-4 @min-[800px]:hidden">
					<ChipGroup
						label={t("viewLabel")}
						options={[
							{ value: "form", label: t("tabForm") },
							{ value: "preview", label: t("preview") },
						]}
						value={view}
						onChange={setView}
					/>
				</div>
				<div className="grid items-start gap-4 pb-16 @min-[800px]:grid-cols-[minmax(0,1fr)_384px]">
					<div className={cx("flex min-w-0 flex-col gap-4", view === "preview" && "@max-[800px]:hidden")}>
						{conflict && item && (
							<ConflictNotice
								fields={conflict.fields}
								theirs={conflict.theirs}
								mine={draft}
								onKeepTheirs={() => {
									// 重複していない自分の変更は残す
									const rest = fields.filter((field) => !conflict.fields.includes(field));
									lockNo.current = conflict.lockNo;
									setBefore(conflict.theirs);
									setDraft(withFields(conflict.theirs, draft, rest));
									setConflict(null);
								}}
								onKeepMine={() => {
									lockNo.current = conflict.lockNo;
									setConflict(null);
									setIsSaving(true);
									void save(item, conflict.lockNo).finally(() => setIsSaving(false));
								}}
							/>
						)}
						{item && <StockField item={item} serviceDate={catalog.serviceDate} editor={editor} />}
						<MediaField
							media={media}
							error={errorOf("media")}
							onChange={(update) => setDraft((current) => ({ ...current, media: update(current.media) }))}
							snsButton={
								<SnsPostButton
									onAdd={(post) => setPosts((current) => [...current.filter(({ url }) => url !== post.url), post])}
								/>
							}
							sns={
								<PendingPosts
									posts={posts}
									onRemove={(url) => setPosts((current) => current.filter((post) => post.url !== url))}
								/>
							}
						/>
						{/* 登録は料理名から、編集は変更することの多い価格から始める。編集する料理の名称は、画面の題の行にある */}
						{!item && info}
						{serving}
						{item && info}
						<DishDetails
							draft={draft}
							item={item}
							sections={catalog.sections}
							serviceDate={catalog.serviceDate}
							errorOf={errorOf}
							onChange={set}
						/>
						{item && <ItemPosts item={item} categoryId={draft.dishCategory?.id ?? null} />}
					</div>
					<div
						className={cx("min-w-0 @min-[800px]:sticky @min-[800px]:top-4", view === "form" && "@max-[800px]:hidden")}>
						{preview}
					</div>
				</div>
			</div>
			{(!item || isDirty) && (
				<ActionBar className="flex-wrap items-center justify-end gap-2">
					{waiting && (
						<p role="status" className="flex-1 text-note text-ink-2 max-md:basis-full">
							{t("waitMedia")}
						</p>
					)}
					{waiting ? (
						<Button variant="quiet" onClick={() => setWaiting(null)}>
							{t("waitStop")}
						</Button>
					) : item ? (
						<Button
							variant="quiet"
							onClick={() => {
								setDraft(before);
								setCheckedLunch(null);
								setResetCount((count) => count + 1);
								setPosts([]);
								setHasTried(false);
							}}>
							{t("discardChanges")}
						</Button>
					) : (
						<Button isBusy={isBusy} onClick={() => submit("next")}>
							{t("registerNext")}
						</Button>
					)}
					<Button variant="primary" isBusy={isBusy} onClick={() => submit("leave")}>
						{t(item ? "save" : "register")}
					</Button>
				</ActionBar>
			)}
			<ConfirmDialog
				isOpen={blocker.state === "blocked"}
				onClose={() => blocker.reset?.()}
				onConfirm={() => blocker.proceed?.()}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("discard")}
			/>
		</Page>
	);
}
