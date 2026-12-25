import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import type { Change } from "./format";
import { analyticsMessages } from "./messages";
import { Delta } from "./parts";

export type StripItem<T extends string> = {
	id: T;
	label: string;
	value: string;
	unit: string;
	change: Change | null;
	/** «前週 192名» または «比較できる記録がありません» */
	versus: string | null;
};

/**
 * #2242 指標の帯。選択すると、同じ面のグラフ・単位・定義・表が切り替わる。
 * 選択中は白地と上端の青い線（スマートフォンは左端）で示す。
 */
export function MetricStrip<T extends string>({
	items,
	value,
	onChange,
	isLoading,
}: {
	items: readonly StripItem<T>[];
	value: T;
	onChange: (id: T) => void;
	isLoading: boolean;
}) {
	const t = useT(analyticsMessages);
	const isOdd = items.length % 2 === 1;
	// 数字の大きさは項目ごとに変えない。1 つでも桁が多ければ、すべてを小さいほうにそろえる
	const isLong = items.some((item) => item.value.length >= 8);
	return (
		<div className="@container/strip">
			<div
				role="group"
				aria-label={t("metrics")}
				aria-busy={isLoading}
				className={cx(
					"grid grid-cols-2 overflow-hidden rounded-t-l bg-quiet md:grid-flow-col md:grid-cols-none md:rounded-t-l",
					// 5 件以上は、中身の幅に合わせて列を分ける（金額の列だけが長い）。余った幅は均等に足す
					items.length > 4 ? "md:auto-cols-auto" : "md:auto-cols-fr",
				)}>
				{items.map((item, index) => {
					const isSelected = item.id === value;
					const isWide = isOdd && index === 0;
					// スマートフォンの 2 列で、右の列にあるか
					const isRight = isWide || (isOdd ? index % 2 === 0 : index % 2 === 1);
					return (
						<button
							key={item.id}
							type="button"
							aria-pressed={isSelected}
							onClick={() => onChange(item.id)}
							className={cx(
								"relative flex min-w-0 flex-col border-line text-left focus-visible:-outline-offset-2",
								"max-md:border-b max-md:pt-3 max-md:pr-2 max-md:pb-2.5 max-md:pl-4",
								"md:min-h-[131px] md:border-r md:pt-[17px] md:pr-1.5 md:pb-[15px] md:pl-3.5 md:last:border-r-0 @min-[740px]/strip:md:px-5",
								isWide && "max-md:col-span-2",
								!isRight && "max-md:border-r",
								isSelected ? "bg-surface" : "hover-fine:bg-surface-2 md:border-b",
							)}>
							{isSelected && (
								<span
									aria-hidden
									className="absolute bg-link max-md:inset-y-0 max-md:left-0 max-md:w-1 md:inset-x-0 md:top-0 md:h-0.5"
								/>
							)}
							<span
								className={cx(
									"block truncate text-note leading-[18px]",
									// 6 項目が並ぶ iPad の縦では、8 文字の指標名が途中で切れる
									items.length > 5 && "@max-[740px]/strip:md:text-sub",
									isSelected ? "font-bold text-ink" : "text-ink-2",
								)}>
								{item.label}
							</span>
							{isLoading ? (
								<>
									<span className="my-1.5 block h-6.5 w-24 rounded-s bg-segment" />
									<span className="mt-1 block h-3 w-18 rounded-s bg-segment" />
								</>
							) : (
								<>
									<span
										className={cx(
											"block font-bold whitespace-nowrap text-ink-strong",
											isWide ? "max-md:text-value-2 max-md:leading-[38px]" : "max-md:text-figure max-md:leading-[30px]",
											"md:text-value-m md:leading-[34px]",
											isLong
												? "@min-[740px]/strip:md:text-[28px]"
												: "@min-[740px]/strip:md:text-value-2 @min-[740px]/strip:md:leading-[38px]",
										)}>
										{item.value}
										<small className="ml-1 text-data font-normal text-ink-3">{item.unit}</small>
									</span>
									<span className="flex flex-wrap gap-x-2 text-sub leading-[18px] text-ink-3 md:flex-col">
										<Delta change={item.change} />
										{item.versus && <span className={cx(item.change && "whitespace-nowrap")}>{item.versus}</span>}
									</span>
								</>
							)}
						</button>
					);
				})}
			</div>
		</div>
	);
}
