import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import {
	AUDIT_ACTOR_KINDS,
	AUDIT_CATEGORIES,
	auditNotes,
	auditSentence,
	type AuditActorKind,
	type AuditCategory,
	type AuditExport,
	type AuditLogEntry,
} from "@shared/contracts/audit";
import type { Page as ApiPage } from "@shared/contracts/common";
import { permissionMessages } from "../../nav/messages";
import { apiFetch } from "../../lib/api";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { addDays, formatDate } from "../../lib/time";
import {
	Badge,
	Button,
	Checkbox,
	DateField,
	Dialog,
	EmptyState,
	ErrorState,
	Field,
	Input,
	Notice,
	Select,
	showToast,
	SkeletonRows,
} from "../../ui";
import { useSend } from "./api";
import { actorMessages, auditMessages, categoryMessages, resultMessages } from "./auditMessages";
import { clockOf, dateOf } from "./when";

type Filter = {
	category: AuditCategory | null;
	actorKind: AuditActorKind | null;
	storeId: string | null;
	to: string | null;
	onlyDenied: boolean;
};
const NO_FILTER: Filter = { category: null, actorKind: null, storeId: null, to: null, onlyDenied: false };
const PAGE = 50;

/** 操作の履歴。会社の画面では全店、店の画面ではその店だけ（base が違うだけ） */
export function AuditLog({
	base,
	timeZone,
	stores = [],
}: {
	base: string;
	timeZone: string;
	/** 店で絞れるとき（会社の画面で、店が 2 つ以上） */
	stores?: readonly { id: string; name: string }[];
}) {
	const t = useT(auditMessages);
	const locale = useLocale();
	const categoryName = useT(categoryMessages);
	const actorName = useT(actorMessages);
	const [filter, setFilter] = useState(NO_FILTER);
	const [isExporting, setIsExporting] = useState(false);
	const today = dateOf(new Date().toISOString(), timeZone);
	const change = (next: Partial<Filter>) => setFilter({ ...filter, ...next });
	const isFiltered = JSON.stringify(filter) !== JSON.stringify(NO_FILTER);
	const query = {
		category: filter.category ?? undefined,
		actorKind: filter.actorKind ?? undefined,
		storeId: filter.storeId ?? undefined,
		onlyDenied: filter.onlyDenied || undefined,
	};
	const logs = useInfiniteQuery({
		queryKey: ["people", `${base}/audit-logs`, filter],
		networkMode: "always",
		refetchOnReconnect: true,
		initialPageParam: null as string | null,
		getNextPageParam: (page: ApiPage<AuditLogEntry>) => page.nextCursor,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<ApiPage<AuditLogEntry>>(`${base}/audit-logs`, {
				signal,
				query: { ...query, to: filter.to ?? undefined, limit: PAGE, cursor: pageParam ?? undefined },
			}),
	});
	const entries = logs.data?.pages.flatMap((page) => page.items) ?? [];
	const days = [...new Set(entries.map((entry) => dateOf(entry.at, timeZone)))];
	const all = (label: string) => ({ value: "", label });
	return (
		<div className="flex flex-col gap-5">
			<div className="grid grid-cols-2 items-end gap-3 md:flex md:flex-wrap">
				<Field label={t("category")} className="md:w-48">
					<Select
						value={filter.category ?? ""}
						onChange={(next) => change({ category: (next || null) as AuditCategory | null })}
						options={[
							all(t("everything")),
							...(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map((item) => ({
								value: item,
								label: categoryName(item),
							})),
						]}
					/>
				</Field>
				<Field label={t("who")} className="md:w-48">
					<Select
						value={filter.actorKind ?? ""}
						onChange={(next) => change({ actorKind: (next || null) as AuditActorKind | null })}
						options={[all(t("anyone")), ...AUDIT_ACTOR_KINDS.map((item) => ({ value: item, label: actorName(item) }))]}
					/>
				</Field>
				{stores.length > 1 && (
					<Field label={t("store")} className="max-md:col-span-2 md:w-60">
						<Select
							value={filter.storeId ?? ""}
							onChange={(next) => change({ storeId: next || null })}
							options={[all(t("allStores")), ...stores.map((store) => ({ value: store.id, label: store.name }))]}
						/>
					</Field>
				)}
				<DateBox label={t("to")} className="max-md:col-span-2">
					<DateField
						value={filter.to ?? today}
						today={today}
						onChange={(to) => change({ to: to === today ? null : to })}
					/>
				</DateBox>
			</div>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<Checkbox
					label={t("onlyDenied")}
					checked={filter.onlyDenied}
					onChange={(onlyDenied) => change({ onlyDenied })}
				/>
				<div className="flex gap-2">
					{isFiltered && (
						<Button variant="quiet" onClick={() => setFilter(NO_FILTER)}>
							{t("clear")}
						</Button>
					)}
					<Button onClick={() => setIsExporting(true)}>{t("exportButton")}</Button>
				</div>
			</div>
			{logs.isPending ? (
				<SkeletonRows />
			) : !logs.data ? (
				<ErrorState error={logs.error} onRetry={() => void logs.refetch()} />
			) : entries.length === 0 ? (
				<EmptyState title={t(isFiltered ? "noMatch" : "empty")} body={t(isFiltered ? "noMatchBody" : "emptyBody")} />
			) : (
				<>
					{days.map((day) => (
						<section key={day}>
							<h2 className="pb-1.5 text-section font-bold">{formatDate(day, locale)}</h2>
							<ul className="divide-y divide-line border-y border-line">
								{entries
									.filter((entry) => dateOf(entry.at, timeZone) === day)
									.map((entry) => (
										<Entry key={entry.id} entry={entry} timeZone={timeZone} isStoreShown={stores.length > 1} />
									))}
							</ul>
						</section>
					))}
					{logs.hasNextPage && (
						<div className="self-center">
							<Button isBusy={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>
								{t("more")}
							</Button>
						</div>
					)}
				</>
			)}
			{isExporting && (
				<ExportDialog
					base={base}
					query={query}
					today={today}
					initialTo={filter.to ?? today}
					onClose={() => setIsExporting(false)}
				/>
			)}
		</div>
	);
}

function Entry({ entry, timeZone, isStoreShown }: { entry: AuditLogEntry; timeZone: string; isStoreShown: boolean }) {
	const t = useT(auditMessages);
	const actor = useT(actorMessages);
	const result = useT(resultMessages);
	const permission = useT(permissionMessages);
	const notes = [...auditNotes(entry), ...(isStoreShown && entry.storeName ? [entry.storeName] : [])];
	const where = [
		entry.deviceName && entry.deviceName !== entry.actorName && t("onDevice", { device: entry.deviceName }),
		entry.approvedBy && t("approved", { name: entry.approvedBy }),
	].filter(Boolean);
	// 権限がなく実行されなかった操作の対象は権限の ID。画面では権限の表示名に直す
	const target =
		entry.action === "permission.denied" && entry.targetName && entry.targetName in permissionMessages.ja
			? permission(entry.targetName as keyof (typeof permissionMessages)["ja"])
			: entry.targetName;
	return (
		<li className="grid grid-cols-[52px_1fr] gap-x-3 px-1 py-3 md:grid-cols-[52px_minmax(0,220px)_1fr]">
			<time dateTime={entry.at} className="text-body text-ink-3 tabular-nums">
				{clockOf(entry.at, timeZone)}
			</time>
			<div className="flex min-w-0 flex-col max-md:order-last max-md:col-start-2">
				<span className="text-body max-md:text-note max-md:text-ink-3">
					{entry.actorName ?? actor(entry.actorKind)}
				</span>
				{where.length > 0 && <span className="text-note text-ink-3">{where.join("・")}</span>}
			</div>
			<div className="flex min-w-0 flex-col">
				<span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body font-semibold">
					{auditSentence(entry.action)}
					{entry.result !== "ok" && entry.action !== "permission.denied" && (
						<Badge tone="danger">{result(entry.result)}</Badge>
					)}
				</span>
				{target && <span className="text-body">{target}</span>}
				{notes.length > 0 && <span className="text-note text-ink-3">{notes.join("・")}</span>}
			</div>
		</li>
	);
}

function ExportDialog({
	base,
	query,
	today,
	initialTo,
	onClose,
}: {
	base: string;
	query: object;
	today: string;
	initialTo: string;
	onClose: () => void;
}) {
	const t = useT(auditMessages);
	const { send, isBusy } = useSend();
	const [from, setFrom] = useState(addDays(initialTo, -30));
	const [to, setTo] = useState(initialTo);
	const [reason, setReason] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const start = async () => {
		setHasTried(true);
		if (reason.trim() === "" || to < from) return;
		const result = await send<AuditExport>("POST", `${base}/audit-logs/export`, {
			...query,
			from,
			to,
			reason: reason.trim(),
		});
		if (!result.ok) return setError(result.error);
		save(result.data);
		showToast({ message: t("exportDone", { n: result.data.rowCount }) });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("exportTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void start()}>
					{t("exportStart")}
				</Button>
			}>
			<p className="text-body text-ink-2">{t("exportBody")}</p>
			{error && (
				<div role="alert">
					<Notice tone="danger">{error}</Notice>
				</div>
			)}
			<DateBox label={t("from")}>
				<DateField value={from} today={today} onChange={setFrom} />
			</DateBox>
			<DateBox label={t("to")} error={hasTried && to < from ? t("badRange") : null}>
				<DateField value={to} today={today} onChange={setTo} />
			</DateBox>
			<Field
				label={t("exportReason")}
				hint={t("exportReasonHint")}
				error={hasTried && reason.trim() === "" ? t("needReason") : null}>
				<Input value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} />
			</Field>
		</Dialog>
	);
}

/** DateField はボタン 3 つの組なので、1 つの欄に付ける label では名前が付かない */
function DateBox({
	label,
	error,
	className,
	children,
}: {
	label: string;
	error?: string | null;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div role="group" aria-label={label} className={cx("flex flex-col gap-1.5", className)}>
			<p className="text-body font-semibold">{label}</p>
			{children}
			{error && <p className="text-note font-semibold text-danger">{error}</p>}
		</div>
	);
}

function save({ csv, fileName }: AuditExport) {
	const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
	const link = Object.assign(document.createElement("a"), { href: url, download: fileName });
	link.click();
	URL.revokeObjectURL(url);
}
