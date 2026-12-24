import { MAX_READING_PHOTOS } from "@shared/contracts/menuReading";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useMenus } from "../../../features/menus/api";
import { ApplySection } from "../../../features/menus/reading/ApplySection";
import { isWaiting, sectionsOf, type DraftRow } from "../../../features/menus/reading/draft";
import { readingMessages } from "../../../features/menus/reading/messages";
import { PhotoStrip, PickButton } from "../../../features/menus/reading/PhotoStrip";
import { RowEditor } from "../../../features/menus/reading/RowEditor";
import { useReading, type Reading } from "../../../features/menus/reading/useReading";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import {
	Button,
	ChipGroup,
	ConfirmDialog,
	Dialog,
	EmptyState,
	ErrorState,
	Input,
	LinkButton,
	Notice,
	Page,
	Section,
	showToast,
	SkeletonRows,
} from "../../../ui";

export default function MenuImportScreen() {
	const t = useT(readingMessages);
	const { store } = useStore();
	const [params] = useSearchParams();
	const menus = useMenus();
	const reading = useReading();
	const [isDiscarding, setIsDiscarding] = useState(false);
	const { photos, rows, isReading, isSample } = reading;
	const list = menus.data;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			isDemo={isSample}
			actions={
				photos.length > 0 &&
				!isReading && (
					<Button variant="quiet" onClick={() => (rows.length > 0 ? setIsDiscarding(true) : reading.reset())}>
						{t("restart")}
					</Button>
				)
			}>
			{menus.error && !list ? (
				<ErrorState error={menus.error} onRetry={() => void menus.refetch()} />
			) : !list ? (
				<SkeletonRows />
			) : !list.isLinked ? (
				<EmptyState
					title={t("notLinkedTitle")}
					body={t("notLinkedBody")}
					action={<LinkButton to={`/app/${store.id}/verify`}>{t("toVerify")}</LinkButton>}
				/>
			) : photos.length === 0 ? (
				<Start reading={reading} />
			) : (
				<div className="flex flex-col gap-6">
					{isSample && <Notice tone="warn">{t("sample")}</Notice>}
					<PhotoStrip reading={reading} />
					{!isReading && (
						<div className="flex flex-wrap items-center gap-3">
							<PickButton reading={reading}>{t("pickMore")}</PickButton>
						</div>
					)}
					{rows.length > 0 ? (
						<>
							<Rows reading={reading} />
							{!isReading && (
								<ApplySection
									reading={reading}
									drafts={list.menus.filter((menu) => menu.status === "draft")}
									initialTarget={params.get("menu")}
								/>
							)}
						</>
					) : (
						!isReading && <EmptyState title={t("nothing")} body={t("nothingBody")} />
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

function Start({ reading }: { reading: Reading }) {
	const t = useT(readingMessages);
	return (
		<div className="flex max-w-[640px] flex-col items-start gap-6">
			<div className="flex flex-col gap-1">
				<h2 className="text-section font-bold">{t("pickTitle")}</h2>
				<p className="text-body text-ink-3">{t("pickBody", { n: MAX_READING_PHOTOS })}</p>
			</div>
			<PickButton reading={reading} isPrimary>
				{t("pick")}
			</PickButton>
			<section className="flex flex-col gap-1.5">
				<h3 className="text-body font-bold">{t("tipsTitle")}</h3>
				<ol className="list-decimal pl-5 text-body text-ink-2">
					{(["tip1", "tip2", "tip3"] as const).map((tip) => (
						<li key={tip}>{t(tip)}</li>
					))}
				</ol>
			</section>
			<p className="text-note text-ink-3">{t("allergy")}</p>
		</div>
	);
}

/** 確認が要る品目を先に、残りはカテゴリごとに。広い画面では、触れている行の写真を横に出す */
function Rows({ reading }: { reading: Reading }) {
	const t = useT(readingMessages);
	const { rows, setRows, photos } = reading;
	const [page, setPage] = useState<number | null>(null);
	const [isPhotoOpen, setIsPhotoOpen] = useState(false);
	const doubted = rows.filter((row) => row.isDoubted);
	const rest = rows.filter((row) => !row.isDoubted);
	const left = rows.filter(isWaiting).length;
	const shownPage = page ?? doubted[0]?.page ?? rows[0].page;
	const photo = photos.find((one) => one.page === shownPage);
	const included = rows.filter((row) => row.isTaxIncluded).length;
	const groups = [...sectionsOf(rest), null].map((section) => ({
		section,
		rows: rest.filter((row) => (row.section?.trim() || null) === section),
	}));

	const editor = (row: DraftRow) => (
		<RowEditor
			key={row.id}
			row={row}
			onChange={(next) => setRows((all) => all.map((one) => (one.id === row.id ? next : one)))}
			onRemove={() => {
				const index = rows.indexOf(row);
				setRows((all) => all.filter((one) => one.id !== row.id));
				showToast({
					message: t("removed", { name: row.name }),
					action: { label: t("undo"), onPress: () => setRows((all) => all.toSpliced(index, 0, row)) },
				});
			}}
			onFocus={() => setPage(row.page)}
			photoClassName="lg:hidden"
			onShowPhoto={() => {
				setPage(row.page);
				setIsPhotoOpen(true);
			}}
		/>
	);
	const picture = photo?.url ? (
		<img
			src={photo.url}
			alt={t("photo", { n: shownPage + 1 })}
			className="max-h-[72dvh] w-full rounded-m bg-surface-2 object-contain"
		/>
	) : (
		<p className="text-note text-ink-3">{t("photoGone")}</p>
	);
	return (
		<div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(280px,400px)]">
			<div className="min-w-0">
				{doubted.length > 0 && (
					<Section
						title={t("checkTitle")}
						description={t("checkBody")}
						aside={
							<p role="status" className={left > 0 ? "font-bold text-warn" : "font-bold text-ok"}>
								{left > 0 ? t("checkLeft", { n: left }) : t("checkDone")}
							</p>
						}>
						<ul className="divide-y divide-line border-y border-line">{doubted.map(editor)}</ul>
					</Section>
				)}
				<Section title={t("tax")} description={t("taxHint")}>
					<ChipGroup
						label={t("tax")}
						options={[
							{ value: "in", label: t("taxIncluded") },
							{ value: "out", label: t("taxExcluded") },
						]}
						value={included === rows.length ? "in" : included === 0 ? "out" : null}
						onChange={(value) => setRows((all) => all.map((row) => ({ ...row, isTaxIncluded: value === "in" })))}
					/>
				</Section>
				{rest.length > 0 && (
					<Section title={t("restTitle")} description={t("restBody")}>
						{groups.map(
							(group, index) =>
								group.rows.length > 0 && (
									<div key={index} className="flex flex-col gap-1 pt-2">
										{group.section === null ? (
											<h3 className="text-body font-bold">{t("noSection")}</h3>
										) : (
											<SectionName
												name={group.section}
												onRename={(name) =>
													setRows((all) =>
														all.map((row) => (row.section?.trim() === group.section ? { ...row, section: name } : row)),
													)
												}
											/>
										)}
										<ul className="divide-y divide-line border-y border-line">{group.rows.map(editor)}</ul>
									</div>
								),
						)}
					</Section>
				)}
			</div>
			<aside aria-label={t("photo", { n: shownPage + 1 })} className="max-lg:hidden">
				<div className="sticky top-4 flex flex-col gap-2">
					<p className="text-note font-semibold text-ink-3">{t("photo", { n: shownPage + 1 })}</p>
					{picture}
				</div>
			</aside>
			<Dialog isOpen={isPhotoOpen} onClose={() => setIsPhotoOpen(false)} title={t("photo", { n: shownPage + 1 })}>
				{picture}
			</Dialog>
		</div>
	);
}

/** 打っている途中の名前でまとめ直すと、同じ名前になった瞬間に 2 つの見出しが 1 つになる。離れたときに決める */
function SectionName({ name, onRename }: { name: string; onRename: (name: string) => void }) {
	const t = useT(readingMessages);
	const [draft, setDraft] = useState(name);
	return (
		<Input
			aria-label={t("sectionName")}
			className="max-w-[320px] font-bold"
			maxLength={100}
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={() => (draft.trim() === "" ? setDraft(name) : draft.trim() !== name && onRename(draft.trim()))}
		/>
	);
}
