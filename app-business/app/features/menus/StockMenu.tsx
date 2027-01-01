import { listingOf, type MenuItem, type ServingSlot } from "@shared/domain/menu";
import type { ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { Menu } from "../../ui";
import { menuMessages } from "./messages";
import { pauseOf, stockChoiceOf, stockChoicesOf, stockTargetsOf, type StockChoice } from "./serving";
import { stockResultText } from "./text";

/** 販売状況の選択肢に必要な、店舗の設定 */
export type StockContext = {
	serviceDate: string;
	/** 店舗の本人確認が完了しているか。完了するまで、公開中の料理もお客様に表示されない */
	canPublish: boolean;
	/** メニュー全体の提供を停止している時間帯 */
	pausedSlots: readonly ServingSlot[];
	/** 本日売り切れが販売中に戻る時点（backAtText） */
	backAt: string;
};

/**
 * 販売状況の選択肢。料理の編集・一覧の行・一括の操作で、同じ選択肢と説明を使う。
 * 現在の状態の印は、対象のすべての料理で同じ場合だけ付ける
 */
export function StockMenu({
	items,
	context: { serviceDate, canPublish, pausedSlots, backAt },
	trigger,
	side,
	onSelect,
}: {
	items: readonly MenuItem[];
	context: StockContext;
	trigger: ReactNode;
	side?: "top";
	/** 現在と異なる状態を選択した場合だけ呼ぶ。targets は変更する料理 */
	onSelect: (targets: readonly MenuItem[], choice: StockChoice) => void;
}) {
	const t = useT(menuMessages);
	const hints = new Set(
		items.map((item) => {
			const listing = listingOf(item, serviceDate);
			if (listing === "unpublished") return "unpublished";
			return listing === "listed" && canPublish && !pauseOf(item, pausedSlots).isWhole ? "listed" : "notListed";
		}),
	);
	const choices = new Set(items.map(stockChoiceOf));
	const current = choices.size === 1 ? [...choices][0] : null;
	return (
		<Menu
			label={t("stockChange")}
			align="end"
			side={side}
			trigger={trigger}
			groups={[
				{
					heading: t(`stockHint_${hints.size === 1 ? [...hints][0] : "mixed"}`),
					isChoice: true,
					items: stockChoicesOf(items).map((choice) => {
						const targets = stockTargetsOf(choice, items);
						const results = new Set(targets.map((item) => stockResultText(choice, item, backAt, t)));
						// 結果が料理によって異なる場合は、共通する内容だけを添える。一方の時間帯だけの売り切れでは、もう一方はすべて販売中になる
						const shared = choice === "lunch" || choice === "dinner" ? (`stockResult_${choice}All` as const) : null;
						const result = results.size === 1 ? [...results][0] : t(shared ?? "stockResult_today", { at: backAt });
						return {
							key: choice,
							label: t(`stockSet_${choice}`),
							description: result && (
								<>
									{targets.length < items.length && (
										<span className="block">{t("stockTargets", { n: targets.length })}</span>
									)}
									<Phrases text={result} />
								</>
							),
							isChecked: choice === current,
							onSelect: () => {
								if (choice !== current) onSelect(targets, choice);
							},
						};
					}),
				},
			]}
		/>
	);
}

/** 改行の文字を、折り返してよい位置として扱う。幅が足りる場合は 1 行に続ける */
const Phrases = ({ text }: { text: string }) =>
	text.split("\n").map((phrase) => (
		<span key={phrase} className="inline-block">
			{phrase}
		</span>
	));
