import type { MenuDetail, PublishMenuResult } from "@shared/contracts/menus";
import { addDays, toInstant, toServiceTime } from "@shared/domain/serviceDate";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, DateField, Dialog, Field, Notice, RadioList, showToast, TimeField } from "../../ui";
import { useMenuActions } from "./api";
import { menuMessages } from "./messages";

/** 公開する・日時を決めて公開を予約する。押す前に «何が下がるか» と «客にどう出るか» を見せる */
export function PublishDialog({
	detail,
	onShowUncategorized,
	onClose,
}: {
	detail: MenuDetail;
	/** 料理カテゴリが未設定の品目だけを一覧に出す */
	onShowUncategorized: () => void;
	onClose: () => void;
}) {
	const t = useT(menuMessages);
	const { store } = useStore();
	const { send, isBusy } = useMenuActions();
	const { menu, replaces, items } = detail;
	const scheduled = menu.publishAtMs === null ? null : toServiceTime(new Date(menu.publishAtMs), store.timeZone, 24);
	const today = toServiceTime(new Date(), store.timeZone, 24).serviceDate;
	const [when, setWhen] = useState<"now" | "later">(scheduled ? "later" : "now");
	const [date, setDate] = useState(scheduled?.serviceDate ?? addDays(today, 1));
	// ふつうは «明日の仕込みの前» に替える
	const [minute, setMinute] = useState(scheduled?.minute ?? 6 * 60);
	const publishAtMs = when === "now" ? null : toInstant(date, minute, store.timeZone).getTime();
	const [isPast, setIsPast] = useState(false);

	const publish = async () => {
		if (publishAtMs !== null && publishAtMs <= Date.now()) return setIsPast(true);
		const result = await send<PublishMenuResult>("POST", `/menus/${menu.id}/publish`, { publishAtMs });
		if (!result.ok) return;
		showToast({ message: t(when === "now" ? "published" : "scheduled", { name: menu.name }) });
		onClose();
	};
	const count = (matches: (item: (typeof items)[number]) => boolean) =>
		items.filter((item) => !item.isHidden && matches(item)).length;
	const checks = [
		{ key: "checkUnpriced", n: count((item) => item.priceAmount === null && !item.priceNote) },
		{ key: "checkAllergy", n: count((item) => item.allergenStatus === "unchecked") },
		{ key: "checkSoldOut", n: count((item) => item.stock !== "available") },
	] as const;
	const warnings = checks.filter((check) => check.n > 0);
	const uncategorized = count((item) => !item.dishCategory);
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t(scheduled ? "editSchedule" : "publishTitle", { name: menu.name })}
			footer={
				<Button
					variant="primary"
					isBusy={isBusy}
					disabledReason={uncategorized > 0 ? t("needCategoryShort") : null}
					onClick={() => void publish()}>
					{t(when === "now" ? "publish" : "publishSchedule")}
				</Button>
			}>
			{replaces && <p className="text-body text-ink-2">{t("publishReplaces", { name: replaces.name })}</p>}
			{uncategorized > 0 && (
				<Notice
					tone="danger"
					title={t("needCategoryTitle", { n: uncategorized })}
					action={<Button onClick={onShowUncategorized}>{t("needCategoryShow")}</Button>}>
					{t("needCategoryBody")}
				</Notice>
			)}
			{warnings.length > 0 && (
				<Notice title={t("checkTitle")}>
					<ul className="flex flex-col gap-1">
						{warnings.map((check) => (
							<li key={check.key}>{t(check.key, { n: check.n })}</li>
						))}
					</ul>
				</Notice>
			)}
			<RadioList
				label={t("publishWhen")}
				value={when}
				onChange={setWhen}
				options={[
					{ value: "now", label: t("publishNow"), description: t("publishNowBody") },
					{ value: "later", label: t("publishLater"), description: t("publishLaterBody") },
				]}
			/>
			{when === "later" && (
				<div className="flex flex-col gap-3">
					<div role="group" aria-label={t("publishDate")}>
						<DateField value={date} today={today} onChange={setDate} isDisabled={(day) => day < today} />
					</div>
					<Field label={t("publishTime")} error={isPast ? t("publishPastTime") : null} className="w-36">
						<TimeField
							value={minute}
							from={0}
							to={23 * 60 + 45}
							onChange={(next) => {
								setIsPast(false);
								setMinute(next);
							}}
						/>
					</Field>
				</div>
			)}
		</Dialog>
	);
}
