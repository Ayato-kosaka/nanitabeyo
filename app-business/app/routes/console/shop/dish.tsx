import type { ItemsResult, MenuCatalog, NewMenuItem } from "@shared/contracts/menus";
import type { MenuVideoProblem } from "@shared/contracts/storeMedia";
import type { StoreVideo, VideoPreview } from "@shared/contracts/storeVideos";
import { listingOf, type MenuItem } from "@shared/domain/menu";
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { menuKeys, useMenuAccess, useMenuCatalog, useMenuEditor } from "../../../features/menus/api";
import { CategoryField } from "../../../features/menus/CategoryField";
import { CategoryMove } from "../../../features/menus/CategoryMove";
import { ConflictNotice } from "../../../features/menus/ConflictNotice";
import { DishDetails, SECTION_FIELD_ID } from "../../../features/menus/DishDetails";
import { GuestPreview } from "../../../features/menus/GuestPreview";
import {
	changedFields,
	changeOf,
	clashingFields,
	invalidAmountFieldsOf,
	draftOf,
	emptyDraft,
	isSending,
	needsCategory,
	previewOf,
	problemsOf,
	readableOf,
	withFields,
	withoutHiddenInvalidAmounts,
	type DraftField,
	type DraftProblem,
	type ItemDraft,
} from "../../../features/menus/itemDraft";
import { ItemPosts } from "../../../features/menus/ItemPosts";
import { listingChangeOf } from "../../../features/menus/listing";
import { keepSavedItem, listSearch } from "../../../features/menus/listPlace";
import { MediaField } from "../../../features/menus/MediaField";
import { menuMessages } from "../../../features/menus/messages";
import { Panel } from "../../../features/menus/Panel";
import { PausedNotice } from "../../../features/menus/PausedNotice";
import {
	changedPricesOf,
	keptPriceOf,
	lunchCheckOf,
	lunchPriceOf,
	saveEffectOf,
	withoutHiddenPrices,
} from "../../../features/menus/serving";
import { ServingField } from "../../../features/menus/ServingField";
import { SaveStatus } from "../../../features/menus/SaveStatus";
import { PENDING_POSTS_ID, PendingPosts, SnsPostButton } from "../../../features/menus/SnsPosts";
import { StockField } from "../../../features/menus/StockField";
import { pricesText, saveEffectText, unsavedNames } from "../../../features/menus/text";
import { readItemPostCounts } from "../../../features/menus/useItemPosts";
import { failureAfter, isCancelled } from "../../../features/photos/failure";
import { failureMessages } from "../../../features/photos/messages";
import { useWrite } from "../../../features/photos/useWrite";
import { isApiError } from "../../../lib/api";
import { cx } from "../../../lib/cx";
import { focusFieldIn, focusFirstInvalid } from "../../../lib/focusInvalid";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	BottomBar,
	Button,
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
	Tabs,
	withdrawToast,
	type ToastInput,
} from "../../../ui";

/** 料理の登録（menus/new）と編集（menus/:itemId）。同じ画面を使い、入力の順と表示を一致させる */
export default function DishScreen() {
	const { itemId } = useParams();
	const [search] = useSearchParams();
	const t = useT(menuMessages);
	const { store } = useStore();
	const { data: catalog, error, refetch } = useMenuCatalog();
	const list = `/app/${store.id}/menus${listSearch(store.id)}`;
	const backTo = { to: list, label: t("listTitle") };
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
	if (item === undefined || !catalog.isLinked) {
		const isGone = item === undefined;
		return (
			<Page title={title} backTo={backTo}>
				<EmptyState
					title={t(isGone ? "gone" : "notLinkedTitle")}
					body={t(isGone ? "goneBody" : "notLinkedBody")}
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
type Entered = {
	draft: ItemDraft;
	posts: readonly VideoPreview[];
	checkedLunch: number | null;
	hasTried: boolean;
};
/** 取り消した変更と、元に戻す操作。次に入力するか画面を離れるまで有効 */
type Discarded = { entered: Entered; action: NonNullable<ToastInput["action"]> };
/** 保存していない変更がある間に選択した、画面を離れる操作 */
type Leaving = "copy" | "remove";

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
	const failure = useT(failureMessages);
	const { store } = useStore();
	const { isDemo } = useMenuAccess();
	const client = useQueryClient();
	const navigate = useNavigate();
	const editor = useMenuEditor();
	const { write } = useWrite();
	const [before, setBefore] = useState(initial);
	const [draft, setDraft] = useState(initial);
	const [posts, setPosts] = useState<readonly VideoPreview[]>([]);
	/** 直前の保存で追加できなかった、SNS の投稿 */
	const [failedPosts, setFailedPosts] = useState<readonly VideoPreview[]>([]);
	/** 直前の保存に失敗した内容。次に入力または保存するまで、保存できていないことを帯に示す */
	const [failed, setFailed] = useState<{ draft: ItemDraft; posts: readonly VideoPreview[] } | null>(null);
	/** 編集を始めた時点の版。ほかの担当者の保存で一覧が新しくなっても、変えない */
	const lockNo = useRef(item?.lockNo ?? 0);
	const newId = useRef(crypto.randomUUID());
	const [hasTried, setHasTried] = useState(false);
	/** 店舗が確認したランチの価格。別の金額に変更した場合は、再度確認する */
	const [checkedLunch, setCheckedLunch] = useState<number | null>(null);
	/** 変更を取り消した回数。入力欄の開閉も最初の状態に戻す */
	const [resetCount, setResetCount] = useState(0);
	const discarded = useRef<Discarded | null>(null);
	const [conflict, setConflict] = useState<Conflict | null>(null);
	/** 「自分の内容で保存する」を選択した回数 */
	const [keptCount, setKeptCount] = useState(0);
	const [leaving, setLeaving] = useState<Leaving | null>(null);
	/** 写真・動画の送信の完了を待っている操作 */
	const [waiting, setWaiting] = useState<After | null>(null);
	const [view, setView] = useState<"form" | "preview">("form");
	const [isSaving, setIsSaving] = useState(false);
	const isLeaving = useRef(false);
	const top = useRef<HTMLDivElement>(null);

	const forgetDiscarded = () => {
		if (discarded.current) withdrawToast(discarded.current.action);
		discarded.current = null;
	};
	const enter = (entered: Entered) => {
		setDraft(entered.draft);
		setPosts(entered.posts);
		setCheckedLunch(entered.checkedLunch);
		setHasTried(entered.hasTried);
		setResetCount((count) => count + 1);
	};
	const discard = () => {
		const undo = () => {
			const last = discarded.current;
			discarded.current = null;
			if (last) enter(last.entered);
		};
		const action = { label: t("undo"), onPress: undo };
		enter({ draft: before, posts: [], checkedLunch: null, hasTried: false });
		discarded.current = { entered: { draft, posts, checkedLunch, hasTried }, action };
		showToast({ message: t("discarded"), action });
	};
	/** 写真・動画の変更と、送信の結果。取り消した後に終わった送信も、元に戻したときに使えるように受け取る */
	const setMedia = (update: (media: ItemDraft["media"]) => ItemDraft["media"]) => {
		const apply = (one: ItemDraft): ItemDraft => ({ ...one, media: update(one.media) });
		setDraft(apply);
		if (discarded.current) discarded.current.entered.draft = apply(discarded.current.entered.draft);
	};

	const set = (part: Partial<ItemDraft>) => setDraft((current) => withoutHiddenInvalidAmounts({ ...current, ...part }));
	/** 登録できない金額を入力したままの欄を、保存済みの価格に置き換えた内容。入力欄のほかは、すべてこの内容で判定・表示する */
	const readable = readableOf(draft, before);
	const unchecked = lunchCheckOf(item && before, readable);
	const lunchCheck = lunchPriceOf(readable) === checkedLunch ? null : unchecked;
	const problems: Partial<Record<DraftField, DraftProblem | "needLunchCheck">> = {
		...(lunchCheck && { price: "needLunchCheck" }),
		...problemsOf(readable),
		// SNS の投稿は、料理の種類ごとに登録する
		...(posts.length > 0 && !draft.dishCategory && { category: "needCategory" }),
	};
	const errorOf = (field: DraftField) => {
		const problem = hasTried ? problems[field] : undefined;
		// 送信中は誤りではないため、画面下のバーで完了を待つ
		if (!problem || problem === "mediaSending") return null;
		if (problem === "mediaFailed") return t("needMediaFailed");
		if (problem === "needLunchCheck") return t("needLunchPrice");
		// 登録前の料理は、複製できない
		return t(problem === "needPrice" && !item ? "needPriceNew" : problem);
	};
	const fields = changedFields(before, readable);
	const invalidFields = invalidAmountFieldsOf(draft);
	const isSendingMedia = draft.media.some(isSending);
	/** 保存していない項目。登録できない金額を入力したままの価格、送信が済んでいない写真・動画、追加する SNS の投稿を含む */
	const unsaved = [
		...fields,
		...invalidFields,
		...(draft.media.some((media) => !media.input) ? (["media"] as const) : []),
		...(posts.length > 0 ? (["posts"] as const) : []),
	];
	const isDirty = unsaved.length > 0;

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
	// 取り消した後に入力した内容を、«元に戻す» で上書きしない。画面を離れた後に、動作しない «元に戻す» を残さない
	useEffect(() => {
		if (isDirty) forgetDiscarded();
	}, [isDirty]);
	useEffect(() => forgetDiscarded, []);
	// 続けて登録する場合は、先頭の «写真・動画» から始める
	useEffect(() => {
		if (!isContinued) return;
		document.getElementById("main")?.scrollTo({ top: 0 });
		top.current?.querySelector<HTMLElement>("[role=group]")?.focus({ preventScroll: true });
	}, [isContinued]);

	/** 確認の画面を閉じただけの場合は、失敗として示さない */
	const markFailed = (error: unknown) => error !== null && !isCancelled(error) && setFailed({ draft, posts });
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
	/** SNS の投稿を、保存した料理に関連付けて登録する。failed は失敗の文。登録できなかった投稿と、下書きになった投稿の有無を返す */
	const addPosts = async (itemId: string, failed: string): Promise<{ left: VideoPreview[]; hasDraft: boolean }> => {
		const left: VideoPreview[] = [];
		let hasDraft = false;
		if (posts.length === 0) return { left, hasDraft };
		for (const post of posts) {
			const body = { url: post.url, menuItemIds: [itemId], dishCategoryId: draft.dishCategory?.id };
			const result = await write<StoreVideo>("POST", "/videos", body, [], failed);
			if (!result.ok) left.push(post);
			else if (result.data.draftReason !== null) hasDraft = true;
		}
		await client.invalidateQueries({ queryKey: ["videos", store.id] });
		await client.invalidateQueries({ queryKey: menuKeys.posts(store.id, itemId) });
		return { left, hasDraft };
	};

	const add = async (after: After) => {
		const entered = withoutHiddenPrices(draft);
		const values = changeOf(entered, changedFields(emptyDraft(null), { ...entered, isPublished: true }));
		const row = {
			...values,
			id: newId.current,
			name: draft.name.trim(),
			isPublished: draft.isPublished,
		} as NewMenuItem;
		const result = await editor.addItems([row], ["MENU_VIDEO_INVALID"], t("addFailed", { name: row.name }));
		if (!result.ok) {
			markFailed(result.error);
			return showVideoProblem(result.error);
		}
		// 前回の登録は完了していて、その後に変更または削除されている
		if (result.data.registeredIds) {
			const isRemoved = result.data.items.length === 0;
			if (isRemoved) newId.current = crypto.randomUUID();
			setFailed({ draft, posts });
			const message = t(isRemoved ? "alreadyRemoved" : "alreadyAdded", { name: row.name });
			return showToast({ message, tone: "failed", isMarked: true });
		}
		showToast({ message: t(draft.isPublished ? "added" : "addedDraft", { name: row.name }) });
		await addPosts(newId.current, t("snsFailedAdded", { name: row.name }));
		if (after === "next") return onNext(draft);
		keepSavedItem(store.id, newId.current);
		leave();
	};
	/** 変更した項目を保存する。sent は送信する項目、version は変更の元になった版 */
	const save = async (
		current: MenuItem,
		sent: readonly DraftField[] = fields,
		version = lockNo.current,
	): Promise<void> => {
		const name = draft.name.trim();
		const failedText = t("saveFailed", { name });
		let saved: MenuItem | undefined;
		if (sent.length > 0) {
			const from = sent.includes("category") ? current.dishCategory : null;
			const counts = from && (await readItemPostCounts(client, store.id, current));
			/** 価格を変更した場合は保存した価格を、種類を変更した場合は変更前の種類に残った件数を示す */
			const messageOf = ({ items, keptPostCount = 0 }: ItemsResult) => {
				// ほかの担当者が先に名前を変更している場合があるため、保存した後の料理の名前と価格を示す
				const { name, ...priced } = items[0];
				const to = draft.dishCategory?.name ?? t("notSet");
				if (from && !counts) return t("savedMovedUnknown", { name, to, from: from.name });
				const [posts, reviews] = [(counts?.guestPosts ?? 0) + keptPostCount, counts?.reviews ?? 0];
				const list = [posts > 0 && t("leftPosts", { n: posts }), reviews > 0 && t("moveReviews", { n: reviews })]
					.filter(Boolean)
					.join(t("moveAnd"));
				if (from && list !== "") return t("savedMoved", { name, to, list, from: from.name });
				if (from) return t("savedCategory", { name, to });
				if (sent.includes("price") || sent.includes("slots"))
					return t("savedPrice", { name, price: pricesText(priced, t) });
				return t("saved", { name });
			};
			const edit = { item: { ...current, lockNo: version }, set: changeOf(draft, sent) };
			const quietCodes = ["EDITED_BY_OTHERS", "NOT_FOUND", "MENU_VIDEO_INVALID"];
			const result = await editor.saveItems([edit], messageOf, quietCodes, failedText);
			if (!result.ok) {
				const code = isApiError(result.error) ? result.error.code : null;
				if (code !== "EDITED_BY_OTHERS" && code !== "NOT_FOUND") {
					markFailed(result.error);
					return showVideoProblem(result.error);
				}
				const latest = await editor.latest(current.id);
				// 削除された料理は、一覧の読み直しで «見つかりません» の表示に変わり、入力した内容は残らない
				if (!latest) return showToast({ message: t("saveGone", { name }), tone: "failed", isMarked: true });
				// 読み直しに失敗すると、送信した版と同じ料理が返る。同じ内容を繰り返し送信しない
				if (code === "NOT_FOUND" || latest.lockNo === version) {
					markFailed(result.error);
					return showToast({ message: failureAfter(failedText, null, failure), tone: "failed", isMarked: true });
				}
				const theirs = draftOf(latest);
				const clashing = clashingFields(fields, changedFields(before, theirs));
				// 別々の項目を変更しただけであれば、確認せずに両方を残す
				if (clashing.length === 0) return save(latest, fields, latest.lockNo);
				setConflict({ theirs, lockNo: latest.lockNo, fields: clashing });
				document.getElementById("main")?.scrollTo({ top: 0 });
				return;
			}
			saved = result.data.items[0];
		}
		const savedName = saved?.name ?? current.name;
		const postsFailed = t(saved ? "snsFailedSaved" : "snsFailedOnly", { name: savedName });
		const { left, hasDraft } = await addPosts(current.id, postsFailed);
		if (left.length > 0) {
			// 入力した投稿を残し、この画面から再度追加できるようにする。保存した項目は、変更として扱わない
			setPosts(left);
			setFailedPosts(left);
			const next = saved ? draftOf(saved) : draft;
			setFailed({ draft: next, posts: left });
			if (saved) {
				lockNo.current = saved.lockNo;
				setBefore(next);
				setDraft(next);
			}
			// 失敗の通知が、追加できなかった投稿の一覧に重ならない位置まで移動する
			setView("form");
			requestAnimationFrame(() => document.getElementById(PENDING_POSTS_ID)?.scrollIntoView({ block: "center" }));
			return;
		}
		// 投稿だけを追加した場合は、料理の保存の通知が無い。追加した投稿は元に戻せないため、«元に戻す» を付けない
		if (!saved) showToast({ message: t(hasDraft ? "snsDraft" : "saved", { name: savedName }) });
		keepSavedItem(store.id, current.id);
		leave();
	};
	const run = async (after: After) => {
		setIsSaving(true);
		setFailed(null);
		await (item ? save(item) : add(after));
		setIsSaving(false);
	};
	const submit = (after: After) => {
		setHasTried(true);
		const blocking = Object.values(problems).filter((problem) => problem !== "mediaSending");
		if (blocking.length > 0 || invalidFields.length > 0) {
			setWaiting(null);
			setView("form");
			return focusFirstInvalid("main");
		}
		if (draft.media.some(isSending)) return setWaiting(after);
		setWaiting(null);
		void run(after);
	};
	useEffect(() => {
		if (waiting && !isSendingMedia) submit(waiting);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 送信の完了だけを契機にする
	}, [isSendingMedia]);
	// 比較の元を、ほかの担当者の内容に替えた後の描画で、通常の保存を行う
	useEffect(() => {
		if (keptCount > 0) submit("leave");
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 選択だけを契機にする
	}, [keptCount]);

	/** 変換の状態は保存後も変わるため、一覧の最新の値を表示する */
	const media = draft.media.map((one) => {
		const status = one.video && item?.media.find(({ id }) => id === one.key)?.video?.status;
		return status ? { ...one, video: { ...one.video!, status } } : one;
	});
	/** 金額の欄のどれかに誤りがある間は、見本のすべての価格を保存済みの内容にする。一部だけを戻すと、見出しの説明と合わない */
	const hasPriceProblem = problems.price !== undefined || invalidFields.length > 0;
	const preview = (
		<GuestPreview
			draft={{ ...previewOf(readable, before, { hasPriceProblem, isNew: !item }), media }}
			item={item}
			saved={item && before}
			tax={catalog.tax}
			serviceDate={catalog.serviceDate}
			canPublish={catalog.canPublish}
			pausedSlots={catalog.pausedSlots}
			hasPriceError={hasPriceProblem}
		/>
	);
	const isBusy = isSaving || waiting !== null;
	const effectText =
		item &&
		saveEffectText(
			lunchCheck ? null : saveEffectOf(before, readable),
			{
				listing: listingChangeOf(before, draft, catalog),
				isListed: catalog.canPublish && listingOf(draft, catalog.serviceDate) === "listed",
			},
			t,
		);
	const hasFailed = failed?.draft === draft && failed.posts === posts;
	const notice = hasFailed
		? { text: t(item ? "notSaved" : "notAdded"), isFailure: true }
		: effectText
			? { text: effectText, isFailure: false }
			: null;
	/** 複製と削除。保存していない変更がある場合は、先に確認する */
	const leaveBy = {
		copy: async () => {
			const copied = item && (await editor.copyItem(item));
			if (!copied) return;
			isLeaving.current = true;
			showToast({ message: t("copied", { name: item.name }) });
			void navigate(`../${copied.id}`, { relative: "path" });
		},
		remove: () => {
			if (!item) return;
			leave();
			const messages = [t("itemRemoved", { name: item.name }), t("removeFailed", { name: item.name })] as const;
			void editor.saveItems([{ item, set: { isDeleted: true } }], messages[0], undefined, messages[1]);
		},
	};
	const request = (action: Leaving) => (isDirty ? setLeaving(action) : void leaveBy[action]());
	const more = (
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
					items: [{ key: "copy", label: t("copy"), description: t("copyHint"), onSelect: () => request("copy") }],
				},
				{
					items: [
						{
							key: "remove",
							label: t("remove"),
							description: t("removeHint"),
							isDanger: true,
							onSelect: () => request("remove"),
						},
					],
				},
			]}
		/>
	);
	const info = (
		<Panel
			title={t("info")}
			aside={
				<Switch label={t("published")} checked={draft.isPublished} onChange={(isPublished) => set({ isPublished })} />
			}>
			<div className="flex flex-col gap-5">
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
					isRequired={needsCategory(draft) || posts.length > 0}
					onChange={(dishCategory) => set({ dishCategory })}
					saved={before.dishCategory}
					effect={
						item &&
						before.dishCategory &&
						draft.dishCategory && (
							<CategoryMove
								item={item}
								from={before.dishCategory}
								to={draft.dishCategory}
								mediaCount={draft.media.length}
								sectionName={catalog.sections.find(({ id }) => id === draft.sectionId)?.name ?? null}
								onEditSection={() => focusFieldIn(SECTION_FIELD_ID)}
							/>
						)
					}
				/>
				<ServingField
					key={`serving-${resetCount}`}
					draft={draft}
					tax={catalog.tax}
					error={errorOf("price")}
					lunchCheck={lunchCheck}
					kept={item && keptPriceOf(readable)}
					onConfirmLunch={() => setCheckedLunch(lunchPriceOf(draft))}
					onChange={set}
				/>
			</div>
		</Panel>
	);
	return (
		<Page
			title={t(item ? "editItem" : "newItem")}
			lead={item?.name}
			backTo={backTo}
			isDemo={isDemo}
			actions={
				item && (
					<StockField
						item={item}
						serviceDate={catalog.serviceDate}
						canPublish={catalog.canPublish}
						pausedSlots={catalog.pausedSlots}
						editor={editor}
						isLocked={isSaving}>
						{more}
					</StockField>
				)
			}>
			<div
				ref={top}
				className="@container [&_*]:scroll-mb-[calc(var(--action-bar-h,72px)+16px)] max-md:[&_*]:scroll-mb-[calc(var(--action-bar-h,145px)+72px+env(safe-area-inset-bottom))]">
				{!catalog.canPublish && (
					<div className="pb-4">
						<Notice tone="warn" action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}>
							{t("notVerified")}
						</Notice>
					</div>
				)}
				{catalog.pausedSlots.length > 0 && (
					<div className="pb-4">
						<PausedNotice pausedSlots={catalog.pausedSlots} />
					</div>
				)}
				{/* 広い幅では入力と表示を並べるため、切り替えのタブを表示しない */}
				<div className="@min-[800px]:-mt-4 @min-[800px]:[&_[role=tablist]]:hidden">
					<Tabs
						label={t("viewLabel")}
						items={[
							{ value: "form", label: t("tabForm") },
							{ value: "preview", label: t("preview") },
						]}
						value={view}
						onChange={setView}
						// キーボードで選択したときの枠が、文字に重ならないようにする
						className="gap-3! [&>button]:px-2">
						{/* 保存の間に入力した内容は、保存されずに失われる。保存が終わるまで、入力欄と写真の操作を受け付けない */}
						<div inert={isSaving} className="grid items-start gap-4 pb-16 @min-[800px]:grid-cols-[minmax(0,1fr)_400px]">
							<div className={cx("flex min-w-0 flex-col gap-4", view === "preview" && "@max-[800px]:hidden")}>
								{conflict && item && (
									<ConflictNotice
										fields={conflict.fields}
										theirs={conflict.theirs}
										mine={draft}
										onKeepTheirs={() => {
											// 重複していない自分の変更は残す。登録できない金額を入力したままの価格は、欄の文字ごと取り消す
											const dropped = [...conflict.fields, ...invalidFields];
											const rest = fields.filter((field) => !dropped.includes(field));
											if (invalidFields.length > 0) setResetCount((count) => count + 1);
											lockNo.current = conflict.lockNo;
											setBefore(conflict.theirs);
											setDraft(withFields(conflict.theirs, draft, rest));
											setConflict(null);
										}}
										onKeepMine={() => {
											// 1 組の項目は、自分が変更していない側も、表示している値を自分の変更とする。比較の元を替えておくと、
											// 保存に失敗しても、選択した内容がすべて「保存していない変更」として残る
											const mine = withFields(conflict.theirs, draft, [...fields, ...conflict.fields]);
											lockNo.current = conflict.lockNo;
											setBefore(conflict.theirs);
											setDraft({ ...mine, invalidAmounts: draft.invalidAmounts });
											// 両方の価格を並べて選択したため、残っていたランチの価格を再度確認しない
											if (!lunchCheck) setCheckedLunch(lunchPriceOf(mine));
											setConflict(null);
											setKeptCount((count) => count + 1);
										}}
									/>
								)}
								<MediaField
									media={media}
									error={errorOf("media")}
									onChange={setMedia}
									snsButton={
										<SnsPostButton
											onAdd={(post) => setPosts((current) => [...current.filter(({ url }) => url !== post.url), post])}
										/>
									}
									sns={
										<PendingPosts
											posts={posts}
											hasFailed={posts.every((post) => failedPosts.includes(post))}
											onRemove={(url) => setPosts((current) => current.filter((post) => post.url !== url))}
										/>
									}
								/>
								{info}
								<DishDetails
									key={`details-${resetCount}`}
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
								data-side-preview
								className={cx(
									"min-w-0 @min-[800px]:sticky @min-[800px]:top-4",
									view === "form" && "@max-[800px]:hidden",
								)}>
								{preview}
							</div>
						</div>
					</Tabs>
				</div>
			</div>
			{/* ほかの担当者の内容との重複を確認する間は、保存の操作を 1 組だけにする */}
			{(!item || isDirty || isBusy) && !conflict && (
				<BottomBar
					isRaised={item !== null}
					className="flex-wrap items-center justify-end gap-2 max-md:gap-y-1.5 max-md:py-1.5!">
					{(item || isBusy || hasFailed) && (
						<SaveStatus
							busy={waiting ? t("waitMedia") : isSaving ? t("saving") : null}
							notice={notice}
							names={
								item
									? unsavedNames(unsaved, changedPricesOf(before, readable, Object.keys(draft.invalidAmounts)), t)
									: []
							}
						/>
					)}
					{waiting ? (
						<Button variant="quiet" onClick={() => setWaiting(null)}>
							{t("waitStop")}
						</Button>
					) : item ? (
						<Button
							variant="quiet"
							disabledReason={isSaving ? t("saving") : null}
							hideReason
							className="border border-transparent max-md:flex-1"
							onClick={discard}>
							{t("discardChanges")}
						</Button>
					) : (
						<Button isBusy={isBusy} onClick={() => submit("next")}>
							{t("registerNext")}
						</Button>
					)}
					<Button
						variant="primary"
						isBusy={isBusy}
						className={item ? "max-md:flex-1" : undefined}
						onClick={() => submit("leave")}>
						{t(item ? "save" : "register")}
					</Button>
				</BottomBar>
			)}
			<ConfirmDialog
				isOpen={blocker.state === "blocked"}
				onClose={() => blocker.reset?.()}
				onConfirm={() => blocker.proceed?.()}
				title={t("unsavedTitle")}
				body={t("unsavedBody")}
				confirmLabel={t("discard")}
				cancelLabel={t("stay")}
				isPlain
			/>
			<ConfirmDialog
				isOpen={leaving !== null}
				onClose={() => setLeaving(null)}
				onConfirm={() => {
					setLeaving(null);
					if (leaving) void leaveBy[leaving]();
				}}
				title={leaving === "remove" ? t("removeUnsavedTitle", { name: item?.name ?? "" }) : t("unsavedTitle")}
				body={t(leaving === "copy" ? "copyUnsavedBody" : "removeUnsavedBody")}
				confirmLabel={t(leaving === "copy" ? "copyAnyway" : "removeAnyway")}
				cancelLabel={t("stay")}
				isPlain={leaving === "copy"}
			/>
		</Page>
	);
}
