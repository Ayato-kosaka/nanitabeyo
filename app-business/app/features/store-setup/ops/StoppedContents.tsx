import type { OpsContentStop } from "@shared/contracts/ops";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { Button, ConfirmDialog, showToast } from "../../../ui";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { FormError } from "../SettingsPage";
import { ContentPages, ContentRow, OpenLink } from "./ContentPages";
import { opsMessages } from "./messages";
import { showTaken } from "./parts";
import { contentKindNames, contentMessages } from "./reviewMessages";

/** 解除の結果。種類によって、表示に戻る条件が異なる */
const LIFT_RESULTS = {
	post: ["liftPost", "liftPostExcept"],
	menu_photo: ["liftPhoto"],
	photo: ["liftStorePhoto"],
} as const satisfies Record<OpsContentStop["kind"], readonly (keyof (typeof contentMessages)["ja"])[]>;

/** 掲載を停止している内容。停止した日時の新しい順に見て、問題が無くなったものの停止を解除する */
export function StoppedContents() {
	const t = useT(contentMessages);
	const ops = useT(opsMessages);
	const name = useT(contentKindNames);
	const { sendTo, isBusy } = useSettingsSend();
	const [lifting, setLifting] = useState<OpsContentStop | null>(null);
	const [error, setError] = useState<string | null>(null);
	const close = () => {
		setLifting(null);
		setError(null);
	};
	const lift = async (item: OpsContentStop) => {
		setError(null);
		const result = await sendTo("DELETE", `/v1/admin/content-stops/${item.id}`);
		if (result.ok) showToast({ message: t("lifted") });
		else if (!showTaken(result.code, ops)) return setError(result.error);
		close();
	};
	return (
		<div className="flex flex-col gap-5">
			<ContentPages<OpsContentStop> path="content-stops" empty={t("noneStopped")}>
				{(item) => (
					<ContentRow
						key={item.id}
						imageUrl={item.imageUrl}
						imageAlt={item.title ?? name(item.kind)}
						action={<Button onClick={() => setLifting(item)}>{t("lift")}</Button>}>
						<p className="text-note text-ink-3">
							{[
								item.isVideo ? t("menuVideo") : name(item.kind),
								t("stoppedOn", { date: formatDate(dateOf(new Date(item.stoppedMs).toISOString(), "Asia/Tokyo")) }),
							].join("・")}
						</p>
						<h3 className="text-body font-bold [overflow-wrap:anywhere]">{item.storeName}</h3>
						{item.title && <p className="text-body font-semibold [overflow-wrap:anywhere]">{item.title}</p>}
						{item.reason && (
							<p className="text-body whitespace-pre-line text-ink-2">{t("stoppedReason", { text: item.reason })}</p>
						)}
						{item.stoppedByName && (
							<p className="text-note text-ink-2">{t("stoppedBy", { name: item.stoppedByName })}</p>
						)}
						{item.url && <OpenLink url={item.url} label="openPost" />}
						{item.fileUrl && <OpenLink url={item.fileUrl} label={item.isVideo ? "openVideo" : "openPhoto"} />}
					</ContentRow>
				)}
			</ContentPages>
			{lifting && (
				<ConfirmDialog
					isOpen
					onClose={close}
					onConfirm={() => void lift(lifting)}
					title={t("liftTitle")}
					body={
						<div className="flex flex-col gap-3">
							{LIFT_RESULTS[lifting.kind].map((key) => (
								<p key={key}>{t(key, { name: lifting.storeName })}</p>
							))}
							<p>{t("liftNotice")}</p>
							<FormError text={error} />
						</div>
					}
					confirmLabel={t("lift")}
					isDanger={false}
					isBusy={isBusy}
				/>
			)}
		</div>
	);
}
