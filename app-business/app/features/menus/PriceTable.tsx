import type { MenuCatalog } from "@shared/contracts/menus";
import { groupItems, type MenuItem } from "@shared/domain/menu";
import { Plus } from "lucide-react";
import { useId, useState } from "react";
import { cx } from "../../lib/cx";
import { focusFirstInvalid } from "../../lib/focusInvalid";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, SaveBar } from "../../ui";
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
const TWO_PRICES = "grid grid-cols-2 items-center gap-x-3 px-[18px] max-md:px-4 md:grid-cols-[minmax(0,1fr)_9rem_9rem]";

/** 価格だけを上から続けて入力する。価格の改定の日に、料理を 1 品ずつ開かずに済ませる */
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
	const [drafts, setDrafts] = useState<ReadonlyMap<string, EnteredPrices>>(new Map());
	/** 登録できない価格を入力したままの欄（AmountInput） */
	const [invalidKeys, setInvalidKeys] = useState<readonly string[]>([]);
	/** 変更を取り消した回数。欄に残した、登録できない価格の文字も消す */
	const [resetCount, setResetCount] = useState(0);
	const [hasTried, setHasTried] = useState(false);
	const [isChecking, setIsChecking] = useState(false);
	const draftOf = (item: MenuItem) => drafts.get(item.id) ?? enteredPrices(item);
	const change = (item: MenuItem, part: Partial<EnteredPrices>) =>
		setDrafts((current) =>
			new Map(current).set(item.id, { ...(current.get(item.id) ?? enteredPrices(item)), ...part }),
		);
	const edits = catalog.items.flatMap((item) => {
		const set = savedPrices(draftOf(item));
		const isSame = set.priceAmount === item.priceAmount && set.lunchPriceAmount === item.lunchPriceAmount;
		return isSame ? [] : [{ item, set }];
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
				<Button disabledReason={isDirty ? t("pricesUnsaved") : null} onClick={onDone}>
					{t("pricesDone")}
				</Button>
			</div>
			{groupItems(catalog.sections, items).map((group) => {
				if (group.items.length === 0) return null;
				/** ランチの価格を別に登録した料理がある見出しだけ、価格を 2 列にし、列の名前を 1 回だけ示す */
				const hasLunch = group.items.some((item) => servesBoth(item) && draftOf(item).hasLunchPrice);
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
									onChange={(part) => change(item, part)}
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
	onChange: (part: Partial<EnteredPrices>) => void;
	onInvalid: (key: StorePriceKey, isInvalid: boolean) => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const errorId = useId();
	const [isAdding, setIsAdding] = useState(false);
	const isBoth = servesBoth(draft);
	const mainKey = amountKeyOf(draft);
	const isLunchOnly = !isBoth && draft.servingSlots[0] === "lunch";
	const field = (key: StorePriceKey, label: string) => (
		<AmountInput
			aria-label={`${item.name} ${label}`}
			unit={common("yen")}
			placeholder={key === mainKey ? (item.priceNote ?? undefined) : undefined}
			value={draft[key]}
			autoFocus={isAdding && key === "lunchPriceAmount"}
			aria-invalid={isLacking && key === "priceAmount"}
			aria-describedby={isLacking && key === "priceAmount" ? errorId : undefined}
			onChange={(amount, isInvalid) => {
				onChange({ [key]: amount });
				onInvalid(key, isInvalid);
			}}
		/>
	);
	const main = field(mainKey, common(!hasLunch ? "price" : isLunchOnly ? "priceLunch" : "priceDinner"));
	const isCleared = isBoth && draft.hasLunchPrice && draft.lunchPriceAmount === null && item.lunchPriceAmount !== null;
	return (
		<li className={cx(hasLunch ? TWO_PRICES : ONE_PRICE, "gap-y-1 py-1.5")}>
			<span className={cx("min-w-0 text-body font-semibold [overflow-wrap:anywhere]", hasLunch && "max-md:col-span-2")}>
				{item.name}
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
					{!isBoth ? (
						<span />
					) : draft.hasLunchPrice ? (
						field("lunchPriceAmount", common("priceLunch"))
					) : (
						<Button
							variant="quiet"
							className="justify-self-end !px-2.5"
							icon={<Plus aria-hidden className="size-4" />}
							aria-label={t("pricesAddLunch", { name: item.name })}
							onClick={() => {
								setIsAdding(true);
								onChange({ hasLunchPrice: true });
							}}>
							{t("addShort")}
						</Button>
					)}
					{main}
				</>
			)}
			{(isLacking || isCleared) && (
				<p
					id={errorId}
					className={cx("col-span-full text-right text-note", isLacking ? "font-semibold text-danger" : "text-ink-3")}>
					{isLacking ? common("needPrice").split("\n")[0] : common("priceLunchHint")}
				</p>
			)}
		</li>
	);
}
