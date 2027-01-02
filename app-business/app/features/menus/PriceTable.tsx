import type { MenuCatalog } from "@shared/contracts/menus";
import { groupItems, type MenuItem } from "@shared/domain/menu";
import { useId, useState } from "react";
import { cx } from "../../lib/cx";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useT } from "../../lib/i18n";
import { Badge, Button, ConfirmDialog, SaveBar } from "../../ui";
import { AmountInput } from "./AmountInput";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { Panel } from "./Panel";
import {
	amountKeyOf,
	enteredPrices,
	lacksDinnerPrice,
	lunchCheckOf,
	savedPrices,
	servesBoth,
	type EnteredPrices,
	type StorePriceKey,
} from "./serving";
import { stopAtInvalidAmount } from "./wholeNumber";

/** 料理名と、価格の列。狭い幅では、料理名の下に価格を並べる */
const ONE_PRICE = "grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-x-3 px-[18px] max-md:px-4";
const TWO_PRICES = "grid grid-cols-2 items-center gap-x-3 px-[18px] max-md:px-4 md:grid-cols-[minmax(0,1fr)_10rem_10rem]";

/** 変更した欄だけを持つ。変更していない欄には、現在の一覧の価格を使う */
type PriceDraft = Partial<Record<StorePriceKey, number | null>>;
/** 登録済みの価格と同じ値に戻した欄は、変更として残さない */
function withEntry(draft: PriceDraft, item: MenuItem, key: StorePriceKey, amount: number | null): PriceDraft {
	const { [key]: _before, ...rest } = draft;
	return amount === item[key] ? rest : { ...rest, [key]: amount };
}

/**
 * 価格だけを上から続けて入力する。価格の改定の日に、料理を 1 品ずつ開かずに済ませる。
 *
 * 【設計】保存するのは、変更した欄の価格だけとする。入力の途中で一覧を読み直すことがあり、変更していない価格まで保存すると、
 * ほかの担当者が変更した価格を元の値に戻してしまう
 */
export function PriceTable({
	catalog,
	items,
	editor,
	onDone,
}: {
	catalog: MenuCatalog;
	items: readonly MenuItem[];
	editor: MenuEditor;
	onDone: () => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [drafts, setDrafts] = useState<ReadonlyMap<string, PriceDraft>>(new Map());
	/** 登録できない価格を入力したままの欄（AmountInput） */
	const [invalidKeys, setInvalidKeys] = useState<readonly string[]>([]);
	/** 変更を取り消した回数。欄に残した、登録できない価格の文字も消す */
	const [resetCount, setResetCount] = useState(0);
	const [hasTried, setHasTried] = useState(false);
	const [isChecking, setIsChecking] = useState(false);
	/** ランチの価格を別に登録した料理が無い店舗で、ランチの価格の欄を表示したか */
	const [isLunchOpen, setIsLunchOpen] = useState(false);
	const hasLunchField = isLunchOpen || catalog.items.some((item) => servesBoth(item) && item.lunchPriceAmount !== null);
	const draftOf = (item: MenuItem): EnteredPrices => ({ ...enteredPrices(item), ...drafts.get(item.id) });
	const change = (item: MenuItem, key: StorePriceKey, amount: number | null) =>
		setDrafts((current) => new Map(current).set(item.id, withEntry(current.get(item.id) ?? {}, item, key, amount)));
	const edits = catalog.items.flatMap((item) => {
		if (Object.keys(drafts.get(item.id) ?? {}).length === 0) return [];
		const { priceAmount, lunchPriceAmount } = savedPrices(draftOf(item));
		const set: PriceDraft = {
			...(priceAmount !== item.priceAmount && { priceAmount }),
			...(lunchPriceAmount !== item.lunchPriceAmount && { lunchPriceAmount }),
		};
		return Object.keys(set).length === 0 ? [] : [{ item, set }];
	});
	/** ランチの価格を 0 円に変更した料理。お客様に 0 円と表示するため、保存の前に確認する */
	const free = edits.filter(({ item }) => lunchCheckOf(item, draftOf(item)) === "zero");
	const isDirty = edits.length > 0 || invalidKeys.length > 0;
	const save = async () => {
		const result = await editor.saveItems(edits, t("pricesSaved", { n: edits.length }));
		if (result.ok) onDone();
	};
	const submit = () => {
		setHasTried(true);
		if (stopAtInvalidAmount()) return;
		if (edits.some(({ item }) => lacksDinnerPrice(draftOf(item)))) return focusFirstInvalid("main");
		if (free.length > 0) return setIsChecking(true);
		void save();
	};
	return (
		// 保存の帯が、入力中の欄に重ならない位置で止める
		<div className="flex flex-col gap-4 [&_*]:scroll-mb-[calc(var(--action-bar-h,72px)+16px)] max-md:[&_*]:scroll-mb-[calc(var(--action-bar-h,72px)+72px+env(safe-area-inset-bottom))]">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-body text-ink-3">{t("pricesHint")}</p>
				<div className="flex flex-wrap items-center gap-2">
					{!hasLunchField && items.some(servesBoth) && (
						<Button onClick={() => setIsLunchOpen(true)}>{t("pricesLunchOpen")}</Button>
					)}
					<Button disabledReason={isDirty ? t("pricesUnsaved") : null} onClick={onDone}>
						{t("pricesDone")}
					</Button>
				</div>
			</div>
			{groupItems(catalog.sections, items).map((group) => {
				if (group.items.length === 0) return null;
				/** ランチとディナーの両方に提供する料理がある見出しでは、価格を 2 列にし、列の名前を 1 回だけ示す */
				const hasLunch = hasLunchField && group.items.some(servesBoth);
				return (
					<Panel
						key={group.section?.id ?? "none"}
						title={group.section?.name ?? (catalog.sections.length > 0 ? t("noSection") : undefined)}
						isFlush>
						{hasLunch && (
							<div
								aria-hidden
								className={cx(TWO_PRICES, "border-b border-line py-1.5 text-sub font-semibold text-ink-3")}>
								<span className="max-md:hidden">{t("columnDish")}</span>
								<span className="text-right">{common("priceLunch")}</span>
								<span className="text-right">{common("priceDinner")}</span>
							</div>
						)}
						<ul className="divide-y divide-line">
							{group.items.map((item) => (
								<PriceRow
									key={`${item.id}-${resetCount}`}
									item={item}
									draft={draftOf(item)}
									hasLunch={hasLunch}
									isLacking={hasTried && lacksDinnerPrice(draftOf(item))}
									onChange={(key, amount) => change(item, key, amount)}
									onInvalid={(key, isInvalid) =>
										setInvalidKeys((current) => [
											...current.filter((one) => one !== `${item.id}:${key}`),
											...(isInvalid ? [`${item.id}:${key}`] : []),
										])
									}
								/>
							))}
						</ul>
					</Panel>
				);
			})}
			<SaveBar
				isDirty={isDirty}
				isSaving={editor.isBusy}
				onSave={submit}
				onDiscard={() => {
					setDrafts(new Map());
					setInvalidKeys([]);
					setHasTried(false);
					setResetCount((count) => count + 1);
				}}
			/>
			<ConfirmDialog
				isOpen={isChecking}
				onClose={() => setIsChecking(false)}
				onConfirm={() => {
					setIsChecking(false);
					void save();
				}}
				title={t("pricesFreeTitle", { n: free.length })}
				body={t("pricesFreeBody", { list: free.map(({ item }) => item.name).join(common("slotAnd")) })}
				confirmLabel={t("pricesFreeSave")}
				isPlain
			/>
		</div>
	);
}

function PriceRow({
	item,
	draft,
	hasLunch,
	isLacking,
	onChange,
	onInvalid,
}: {
	item: MenuItem;
	draft: EnteredPrices;
	/** ランチとディナーの 2 列で表示するか */
	hasLunch: boolean;
	/** ランチの価格だけを入力し、ディナーの価格が無い */
	isLacking: boolean;
	onChange: (key: StorePriceKey, amount: number | null) => void;
	onInvalid: (key: StorePriceKey, isInvalid: boolean) => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const errorId = useId();
	const isBoth = servesBoth(draft);
	const mainKey = amountKeyOf(draft);
	const isLunchOnly = !isBoth && draft.servingSlots[0] === "lunch";
	const field = (key: StorePriceKey, label: string) => (
		<AmountInput
			aria-label={`${item.name} ${label}`}
			unit={common("yen")}
			placeholder={key === mainKey ? (item.priceNote ?? undefined) : t("pricesLunchSame")}
			// 幅 390 の 2 列でも、«ディナーと同じ» の全文を表示する
			className={key === mainKey ? undefined : "[&_input]:placeholder:text-sub"}
			value={draft[key]}
			aria-invalid={isLacking && key === "priceAmount"}
			aria-describedby={isLacking && key === "priceAmount" ? errorId : undefined}
			onChange={(amount, isInvalid) => {
				onChange(key, amount);
				onInvalid(key, isInvalid);
			}}
		/>
	);
	const main = field(mainKey, common(!hasLunch ? "price" : isLunchOnly ? "priceLunch" : "priceDinner"));
	return (
		<li className={cx(hasLunch ? TWO_PRICES : ONE_PRICE, "gap-y-1 py-1.5")}>
			<span className={cx("min-w-0 text-body font-semibold [overflow-wrap:anywhere]", hasLunch && "max-md:col-span-2")}>
				{item.name}
				{!item.isPublished && (
					// 複製した料理は元の料理と名前が同じため、公開の状態で区別する
					<span className="ml-2 inline-block">
						<Badge>{t("listing_unpublished")}</Badge>
					</span>
				)}
			</span>
			{!hasLunch ? (
				main
			) : isLunchOnly ? (
				<>
					{main}
					<span />
				</>
			) : (
				<>
					{isBoth ? field("lunchPriceAmount", common("priceLunch")) : <span />}
					{main}
				</>
			)}
			{isLacking && (
				<p id={errorId} className="col-span-full text-right text-note font-semibold text-danger">
					{common("needPrice").split("\n")[0]}
				</p>
			)}
		</li>
	);
}
