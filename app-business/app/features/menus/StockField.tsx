import { listingOf, type MenuItem } from "@shared/domain/menu";
import { CircleCheck, CircleMinus, EyeOff } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useNow } from "../../offline";
import { Button, Menu, Triangle } from "../../ui";
import type { MenuEditor } from "./api";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { stockChoiceOf, stockChoicesOf } from "./serving";
import { backAtText, stockResultText, stockTexts } from "./text";

/**
 * 公開と販売の状態の 1 行と、販売状況を変更する操作。営業中に最も急ぐ操作のため、選択した時点で反映する。
 *
 * 【設計】ボタンは 1 つにし、どの状態でも同じ名前・同じ位置に置く。状態によってボタンの名前と数が変わると、隣の操作の位置も
 * 変わり、押し間違いの原因になる。選択できる状態は、ボタンを押した後に、選択した後の結果とともにすべて並べる。
 * 狭い幅では、状態の文の長さと、戻る日の行の有無でボタンの位置が変わらないように、状態の行に 2 行分の高さを確保し、ボタンをその下の行に置く。
 * 状態は、保存済みの内容だけを示す（入力中の変更は、保存の帯で示す）。お客様に表示していない料理は、販売状況によらず非公開の印を使う（公開していると誤解される）。
 */
export function StockField({
	item,
	serviceDate,
	canPublish,
	editor,
	isLocked,
	children,
}: {
	item: MenuItem;
	serviceDate: string;
	/** 店舗の本人確認が完了しているか。完了するまで、公開中の料理もお客様に表示されない */
	canPublish: boolean;
	editor: MenuEditor;
	/** 料理を保存している間は、販売状況の変更と、隣の操作を受け付けない */
	isLocked: boolean;
	/** 同じ行の右端に置く、ほかの操作 */
	children?: ReactNode;
}) {
	const t = useT(menuMessages);
	const list = useT(listMessages);
	const { store } = useStore();
	const backAt = backAtText(serviceDate, useNow(), store, t);
	const { parts, until } = stockTexts(item, backAt, t);
	const current = stockChoiceOf(item);
	const isSoldOut = current !== "available";
	const listing = listingOf(item, serviceDate);
	const isListed = listing === "listed";
	const Icon = !isListed ? EyeOff : isSoldOut ? CircleMinus : CircleCheck;
	const hint = isListed && canPublish ? "listed" : listing === "unpublished" ? "unpublished" : "notListed";
	return (
		// 題の横に収まらない幅では、どの状態でも題の下の行に置く（状態の文の長さで、ボタンの位置を変えない）
		<div className="flex w-screen max-w-full flex-col gap-2 md:flex-row md:items-start md:gap-3 lg:w-auto">
			<div role="status" className="flex min-h-[42px] min-w-0 items-center text-body md:min-h-tap md:flex-1">
				<div className="flex min-w-0 items-start gap-1.5">
					<Icon
						aria-hidden
						className={cx("mt-px size-5 shrink-0", !isListed ? "text-ink-3" : isSoldOut ? "text-danger" : "text-ok")}
					/>
					<div className="min-w-0">
						{/* 折り返す場合は、時間帯の区切りで折り返す */}
						<p className="font-semibold [&>span]:inline-block">
							{parts.map(({ text, isSoldOut: isMarked }, index) => (
								<span key={text}>
									{index === 0 && `${list(`listing_${listing}`)}${t("stateAnd")}`}
									<span className={cx(isMarked && "font-bold text-danger")}>{text}</span>
									{index < parts.length - 1 && t("slotAnd")}
								</span>
							))}
						</p>
						{/* 幅 390 でも 1 行に収まる大きさにする */}
						{until && <p className="text-note text-ink-2 max-md:text-sub">{until}</p>}
					</div>
				</div>
			</div>
			<div inert={isLocked} className="flex shrink-0 items-center gap-2">
				<Menu
					label={t("stockChange")}
					align="end"
					trigger={
						<Button className="max-md:flex-1">
							{t("stockChange")}
							<Triangle />
						</Button>
					}
					groups={[
						{
							heading: t(`stockHint_${hint}`),
							isChoice: true,
							items: stockChoicesOf(item).map((choice) => {
								const result = stockResultText(choice, item, backAt, t);
								return {
									key: choice,
									label: t(`stockSet_${choice}`),
									description: result && <Phrases text={result} />,
									isChecked: choice === current,
									onSelect: () => {
										if (choice !== current) void editor.setStock([item], choice);
									},
								};
							}),
						},
					]}
				/>
				{children}
			</div>
		</div>
	);
}

/** 改行の文字を、折り返してよい位置として扱う。幅が足りる場合は 1 行に続ける */
const Phrases = ({ text }: { text: string }) =>
	text.split("\n").map((phrase) => (
		<span key={phrase} className="inline-block">
			{phrase}
		</span>
	));
