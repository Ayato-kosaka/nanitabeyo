import type { MenuItem } from "@shared/domain/menu";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Dialog } from "../../ui";
import { listMessages } from "./listMessages";
import { menuMessages } from "./messages";
import { PeriodField } from "./PeriodField";

type Period = Pick<MenuItem, "listedFrom" | "listedUntil">;

/** 選択した料理の掲載期間を、同じ期間に設定する（季節のメニューの切り替えなど） */
export function PeriodDialog({
	items,
	today,
	onClose,
	onApply,
}: {
	items: readonly MenuItem[];
	today: string;
	onClose: () => void;
	onApply: (period: Period) => void;
}) {
	const t = useT(listMessages);
	const common = useT(menuMessages);
	const [first] = items;
	const isSame = items.every((item) => item.listedFrom === first.listedFrom && item.listedUntil === first.listedUntil);
	const [period, setPeriod] = useState<Period>({
		listedFrom: isSame ? first.listedFrom : null,
		listedUntil: isSame ? first.listedUntil : null,
	});
	const isReversed =
		period.listedFrom !== null && period.listedUntil !== null && period.listedFrom > period.listedUntil;
	const hidden = items.filter((item) => !item.isPublished).length;
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("periodTitle", { n: items.length })}
			footer={
				<Button
					variant="primary"
					onClick={() => {
						if (isReversed) return;
						onApply(period);
						onClose();
					}}>
					{t("periodApply")}
				</Button>
			}>
			{!isSame && <p className="text-note text-ink-2">{t("periodMixed")}</p>}
			<PeriodField
				value={period}
				today={today}
				error={isReversed ? common("periodOrder") : null}
				onChange={({ listedFrom, listedUntil }) => setPeriod({ listedFrom, listedUntil })}
			/>
			{hidden > 0 && <p className="text-note text-ink-2">{t("periodUnpublished", { n: hidden })}</p>}
		</Dialog>
	);
}
