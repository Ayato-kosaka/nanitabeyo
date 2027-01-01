import { Check, Circle, ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PageItem, StoreHours, StorePage } from "@shared/contracts/stores";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDate } from "../../../lib/time";
import { Button, ConfirmDialog, Facts, LinkButton, List, Notice, Section, showToast } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { dateOf } from "../dates";
import { storePageUrl } from "../links/urls";
import { FormError } from "../SettingsPage";
import { ChangeSheet, type ChangeKind } from "./ChangeSheet";
import { GuestPreview } from "./GuestPreview";
import { MenuSlots } from "./MenuSlots";
import { itemNames, pageMessages } from "./messages";
import { RequestList } from "./RequestList";

/** 足りない項目を入れに行く先 */
const ITEM_PATHS: Readonly<Record<PageItem, string>> = {
	hours: "page/hours",
	phone: "page/basic",
	headline: "page/basic",
	description: "page/basic",
	access: "page/basic",
	payment: "page/basic",
	budget: "page/basic",
	photos: "menus",
	menus: "menus",
	reception: "settings/reception",
};

export function ShopPage({ page }: { page: StorePage }) {
	const t = useT(pageMessages);
	const item = useT(itemNames);
	const locale = useLocale();
	const { store, can } = useStore();
	const hours = useSettingsQuery<StoreHours>(store.id, "/hours");
	const { send, isBusy } = useStoreSend(store.id);
	const [error, setError] = useState<string | null>(null);
	/** 公開・非公開の確認。変更した後の結果を示す */
	const [asking, setAsking] = useState<"show" | "hide" | null>(null);
	const [change, setChange] = useState<ChangeKind | null>(null);
	// 閉店した店舗で行えるのは、営業再開の申請だけ
	const isClosed = store.status === "closed";
	const canWrite = can("store_profile:write") && !isClosed;
	const openPageLink = page.publicPath && (
		<a
			href={storePageUrl(page.publicPath)}
			target="_blank"
			rel="noreferrer"
			className="inline-flex min-h-tap items-center gap-1.5 text-body font-semibold underline underline-offset-4">
			{t("openPage")}
			<ExternalLink aria-hidden className="size-4" />
		</a>
	);
	const day = (iso: string) => formatDate(dateOf(iso, store.timeZone), locale);
	const doneCount = page.items.filter((row) => row.isDone).length;
	const todo = page.items.filter((row) => !row.isDone);
	const pending = new Set(page.requests.filter((row) => row.status === "pending").map((row) => row.kind));

	const setPublished = async (isPublished: boolean) => {
		setError(null);
		const result = await send("PUT", "/page/visibility", { isPublished });
		setAsking(null);
		if (result.ok) showToast({ message: isPublished ? t("shown") : t("hidden") });
		else setError(result.error);
	};
	const confirm = async () => {
		setError(null);
		const result = await send("POST", "/page/confirm");
		if (result.ok) showToast({ message: t("confirmed") });
		else setError(result.error);
	};
	const changeButton = (kind: ChangeKind, label: string) =>
		!pending.has(kind) && <Button onClick={() => setChange(kind)}>{label}</Button>;
	return (
		<div className="grid gap-x-4 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)]">
			<div className="flex min-w-0 flex-col gap-5">
				<FormError text={error} />
				<Section>
					{page.disputeRespondBy && (
						<StateNotice
							tone="danger"
							title={t("dispute")}
							action={
								can("store:verify") && <LinkButton to={`/app/${store.id}/verify`}>{t("disputeAction")}</LinkButton>
							}>
							{t("disputeBody", { date: day(page.disputeRespondBy) })}
						</StateNotice>
					)}
					{isClosed ? (
						<StateNotice tone="warn" title={t("stateClosed")} action={page.isPublic && openPageLink}>
							{t("stateClosedHint")}
						</StateNotice>
					) : page.isPublic ? (
						<StateNotice tone="ok" title={t("statePublic")} action={openPageLink}>
							{page.infoConfirmedAt ? t("confirmedAt", { date: day(page.infoConfirmedAt) }) : t("neverConfirmed")}
						</StateNotice>
					) : page.isDemo ? (
						<Notice title={t("stateDemo")}>{t("stateDemoHint")}</Notice>
					) : page.isVerified ? (
						<StateNotice
							tone="warn"
							title={t("stateHidden")}
							action={
								canWrite && (
									<Button isBusy={isBusy && asking === null} onClick={() => setAsking("show")}>
										{t("show")}
									</Button>
								)
							}>
							{t("stateHiddenHint")}
						</StateNotice>
					) : (
						<StateNotice
							tone="warn"
							title={t("stateDraft")}
							action={can("store:verify") && <LinkButton to={`/app/${store.id}/verify`}>{t("verify")}</LinkButton>}>
							{t("stateDraftHint")}
						</StateNotice>
					)}
					{page.isPublic && canWrite && (
						<div className="flex flex-col gap-1.5">
							<div className="flex flex-wrap gap-2">
								<Button isBusy={isBusy} onClick={() => void confirm()}>
									{t("confirm")}
								</Button>
								<Button variant="quiet" onClick={() => setAsking("hide")}>
									{t("hide")}
								</Button>
							</div>
							<p className="text-note text-ink-3">{t("confirmHint")}</p>
						</div>
					)}
				</Section>
				<Section title={t("todo")} description={todo.length === 0 ? t("todoDone") : t("todoCount", { n: doneCount })}>
					<List label={t("todo")}>
						{[...todo, ...page.items.filter((row) => row.isDone)].map((row) => {
							const Icon = row.isDone ? Check : Circle;
							return (
								<li key={row.item} className="flex min-h-13 items-center gap-3 py-1">
									<Icon aria-hidden className={cx("size-5 shrink-0", row.isDone ? "text-ok" : "text-ink-3")} />
									<span className={cx("flex-1 text-body", !row.isDone && "font-semibold")}>{item(row.item)}</span>
									{!row.isDone && canWrite && (
										<LinkButton
											aria-label={`${item(row.item)}: ${t("fill")}`}
											to={`/app/${store.id}/${ITEM_PATHS[row.item]}`}>
											{t("fill")}
										</LinkButton>
									)}
								</li>
							);
						})}
					</List>
				</Section>
				{page.isVerified && !isClosed && <MenuSlots page={page} onError={setError} />}
				<Section title={t("facts")} description={t("factsHint")}>
					<Facts
						items={[
							{ label: t("name"), value: page.master.name },
							{ label: t("address"), value: page.master.address ?? t("empty") },
						]}
					/>
					{page.isVerified ? (
						<div className="flex flex-wrap gap-2">
							{canWrite && changeButton("name", t("changeName"))}
							{canWrite && changeButton("location", t("changeLocation"))}
							{can("store:close") &&
								(isClosed ? changeButton("reopening", t("reopening")) : changeButton("closure", t("closure")))}
						</div>
					) : (
						<p className="text-note text-ink-3">{page.isDemo ? t("demoNoRequest") : t("needVerified")}</p>
					)}
				</Section>
				{page.requests.length > 0 && (
					<Section title={t("requests")}>
						<RequestList requests={page.requests} />
					</Section>
				)}
			</div>
			<aside aria-label={t("preview")} className="lg:sticky lg:top-4 lg:self-start">
				<Section title={t("preview")} description={page.isPublic ? undefined : t("previewDraft")}>
					<GuestPreview page={page} hours={hours.data} />
				</Section>
			</aside>
			<ConfirmDialog
				isOpen={asking === "show"}
				onClose={() => setAsking(null)}
				onConfirm={() => void setPublished(true)}
				title={t("showTitle")}
				body={
					<div className="flex flex-col gap-2">
						<p>{t("showBody")}</p>
						<ul className="list-disc pl-5">
							<li>{t("showDishes")}</li>
							<li>{t("showPhotos")}</li>
							<li>{t("showPosts")}</li>
							<li>{t("showReplies")}</li>
						</ul>
						<p>{t("showKept")}</p>
					</div>
				}
				confirmLabel={t("show")}
				isDanger={false}
				isBusy={isBusy}
			/>
			<ConfirmDialog
				isOpen={asking === "hide"}
				onClose={() => setAsking(null)}
				onConfirm={() => void setPublished(false)}
				title={t("hideTitle")}
				body={t("hideBody")}
				confirmLabel={t("hide")}
				isBusy={isBusy}
			/>
			{change && <ChangeSheet page={page} kind={change} onClose={() => setChange(null)} />}
		</div>
	);
}

/** ボタンは文の下に置く。横に並べると、スマートフォンでは文が数文字ごとに改行される */
function StateNotice({
	tone,
	title,
	children,
	action,
}: {
	tone: "ok" | "warn" | "danger";
	title: string;
	children: ReactNode;
	action: ReactNode;
}) {
	return (
		<Notice tone={tone} title={title}>
			<p>{children}</p>
			{action && <div className="flex pt-2">{action}</div>}
		</Notice>
	);
}
