import { GUEST_FILTERS, GUEST_SORTS, type GuestCard, type GuestFilter, type GuestList } from "@shared/contracts/guests";
import { Ellipsis, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useIsPhone } from "../../lib/useMediaQuery";
import {
	Button,
	ChipGroup,
	EmptyState,
	ErrorState,
	FilterBar,
	IconButton,
	Menu,
	Page,
	Panel,
	SearchField,
	Select,
	SkeletonRows,
	Table,
	useDebounced,
} from "../../ui";
import { DuplicateGroups } from "./DuplicateGroups";
import { useDateText } from "./format";
import { GuestMarks } from "./GuestMarks";
import { GuestSheet } from "./GuestSheet";
import { filterMessages, guestMessages, sortMessages } from "./messages";
import { useReadPages } from "./request";

const PAGE = 50;
/** これより多い人数は数えない（API と同じ） */
const COUNT_LIMIT = 1000;

/** 顧客の一覧。探す言葉と絞り込みは URL に持つ（詳細から戻ったときに、同じ所から続けられる） */
export function GuestListView() {
	const t = useT(guestMessages);
	const filterName = useT(filterMessages);
	const filters = (["all", ...GUEST_FILTERS] as const).map((value) => ({ value, label: filterName(value) }));
	const isPhone = useIsPhone();
	const sortName = useT(sortMessages);
	const { store, can, isDemo } = useStore();
	const navigate = useNavigate();
	const { ofMs } = useDateText();
	const [params, setParams] = useSearchParams();
	const [text, setText] = useState(params.get("q") ?? "");
	const [isAdding, setIsAdding] = useState(false);
	const q = useDebounced(text.trim(), 250);
	const filter = GUEST_FILTERS.find((name) => name === params.get("filter")) ?? null;
	const sort = GUEST_SORTS.find((name) => name === params.get("sort")) ?? "last_visit";
	const tag = params.get("tag");
	// 重複は 1 人ずつではなく «組» で見比べる。検索の文字があるときは、その人を探している
	const isComparing = filter === "duplicate" && q === "" && tag === null;
	const change = (next: Record<string, string | null>) =>
		setParams(
			(current) => {
				for (const [key, value] of Object.entries(next)) {
					if (value) current.set(key, value);
					else current.delete(key);
				}
				return current;
			},
			{ replace: true },
		);
	useEffect(() => {
		if (q !== (params.get("q") ?? "")) change({ q });
		// 打ち終わったときだけ写す
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [q]);

	const list = useReadPages<GuestList>("guests", "/guests", {
		query: { q: q || undefined, filter: filter ?? undefined, tag: tag ?? undefined, sort, limit: PAGE },
		keepsPrevious: true,
		isEnabled: !isComparing,
	});
	const guests = list.data?.pages.flatMap((page) => page.items) ?? [];
	const first = list.data?.pages[0];
	const isFiltered = q !== "" || filter !== null || tag !== null;
	const total = first?.total ?? 0;
	const moreButton = (
		<Button className="mx-auto" isBusy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
			{t("more")}
		</Button>
	);
	return (
		<Page
			title={t("title")}
			isDemo={isDemo}
			actions={
				<>
					{can("guest:write") && (
						<Button icon={<UserPlus aria-hidden className="size-5" />} onClick={() => setIsAdding(true)}>
							{t("add")}
						</Button>
					)}
					{can("guest:export") && !isDemo && (
						<Menu
							label={t("others")}
							align="end"
							trigger={
								<IconButton label={t("others")} isBordered>
									<Ellipsis aria-hidden className="size-5" />
								</IconButton>
							}
							groups={[
								{
									items: [
										{
											key: "export",
											label: t("exportGuests"),
											onSelect: () => void navigate(`/app/${store.id}/exports`),
										},
									],
								},
							]}
						/>
					)}
				</>
			}>
			<div className="flex flex-col gap-3">
				<FilterBar className="px-3 py-2">
					<SearchField label={t("search")} value={text} onChange={setText} className="min-w-[min(100%,20rem)] flex-1" />
					{/* 9 件の選択肢を並べると、スマートフォンでは 4 段になり、顧客の一覧が画面の外へ下がる */}
					{isPhone && (
						<Select
							className="w-full"
							look="filter"
							aria-label={t("filter")}
							value={filter ?? "all"}
							onChange={(next) => change({ filter: next === "all" ? null : next })}
							options={filters.map(({ value, label }) => ({
								value,
								label: value === "all" ? t("filterAll", { label }) : label,
							}))}
						/>
					)}
					{!isComparing && (
						<div className="flex gap-2 max-md:w-full max-md:[&>*]:min-w-0 max-md:[&>*]:flex-1">
							{first && first.tags.length > 0 && (
								<Select
									look="filter"
									aria-label={t("tag")}
									value={tag ?? ""}
									onChange={(next) => change({ tag: next || null })}
									options={[
										{ value: "", label: t("allTags") },
										...first.tags.map((value) => ({ value, label: value })),
									]}
								/>
							)}
							<Select
								look="filter"
								aria-label={t("sort")}
								value={sort}
								onChange={(next) => change({ sort: next === "last_visit" ? null : next })}
								options={GUEST_SORTS.map((value) => ({ value, label: sortName(value) }))}
							/>
						</div>
					)}
				</FilterBar>
				{!isPhone && (
					<ChipGroup<GuestFilter | "all">
						label={t("filter")}
						look="filter"
						value={filter ?? "all"}
						onChange={(next) => change({ filter: next === "all" ? null : next })}
						options={filters}
					/>
				)}
				{isComparing ? (
					<DuplicateGroups />
				) : (
					<>
						{list.isPending ? (
							<SkeletonRows />
						) : !list.data ? (
							<ErrorState error={list.error} onRetry={() => void list.refetch()} />
						) : guests.length === 0 ? (
							isFiltered ? (
								<EmptyState
									title={t("noMatch")}
									body={t("noMatchBody")}
									action={
										<Button
											onClick={() => {
												setText("");
												change({ q: null, filter: null, tag: null });
											}}>
											{t("clear")}
										</Button>
									}
								/>
							) : (
								<EmptyState title={t("empty")} body={t("emptyBody")} />
							)
						) : (
							<Panel
								title={filter ? filterName(filter) : t("title")}
								description={
									<span aria-live="polite">
										{t(total >= COUNT_LIMIT ? "totalOver" : "total", { n: total.toLocaleString() })}
									</span>
								}
								className={list.isPlaceholderData ? "opacity-60" : undefined}
								footer={list.hasNextPage && moreButton}>
								<Table<GuestCard>
									caption={t("title")}
									rows={guests}
									rowKey={(guest) => guest.id}
									rowLabel={(guest) =>
										[
											t("suffix", { name: guest.name }),
											guest.allergies.length > 0 && `${t("allergy")}: ${guest.allergies.join("・")}`,
										]
											.filter(Boolean)
											.join(" ")
									}
									onRowClick={(guest) => void navigate(`/app/${store.id}/guests/${guest.id}`)}
									columns={[
										{
											key: "name",
											header: t("name"),
											isTitle: true,
											width: "31%",
											cell: (guest) => <NameCell guest={guest} />,
										},
										{
											key: "phone",
											header: t("phone"),
											width: "15%",
											cell: (guest) =>
												guest.phoneLast4 ? (
													t("phoneLast4", { digits: guest.phoneLast4 })
												) : (
													<Muted>{t("noPhone")}</Muted>
												),
										},
										{
											key: "visits",
											header: t("visits"),
											align: "right",
											width: "11%",
											cell: (guest) => t("visitCount", { n: guest.visitCount }),
										},
										{
											key: "last",
											header: t("lastVisit"),
											width: "19%",
											cell: (guest) =>
												guest.lastVisitMs === null ? <Muted>{t("never")}</Muted> : ofMs(guest.lastVisitMs, true),
										},
										// スマホでは名前の下に出す（付いていない人にまで見出しだけが並ばないように）
										{
											key: "marks",
											header: t("marks"),
											isHiddenOnPhone: true,
											cell: (guest) => <GuestMarks guest={guest} />,
										},
									]}
								/>
							</Panel>
						)}
					</>
				)}
			</div>
			{isAdding && (
				<GuestSheet
					guest={null}
					initialText={q}
					onClose={() => setIsAdding(false)}
					onSaved={(guest) => void navigate(`/app/${store.id}/guests/${guest.id}`)}
				/>
			)}
		</Page>
	);
}

const Muted = ({ children }: { children: string }) => <span className="text-ink-3">{children}</span>;

function NameCell({ guest }: { guest: GuestCard }) {
	const t = useT(guestMessages);
	return (
		<span className="flex flex-col">
			<span className="[overflow-wrap:anywhere]">{t("suffix", { name: guest.name })}</span>
			{(guest.nameKana || guest.company) && (
				<span className="text-note font-normal text-ink-3">
					{[guest.nameKana, guest.company].filter(Boolean).join(" / ")}
				</span>
			)}
			{guest.allergies.length > 0 && (
				<span className="text-note font-bold text-allergy">
					{t("allergy")}: {guest.allergies.join("・")}
				</span>
			)}
			<span className="pt-1 font-normal empty:hidden md:hidden">
				<GuestMarks guest={guest} />
			</span>
		</span>
	);
}
