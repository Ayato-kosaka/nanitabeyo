import { OPS_CONTENT_KINDS, type OpsContent, type OpsContentKind } from "@shared/contracts/ops";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { Button, ChipGroup, showToast } from "../../../ui";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { ContentPages, ContentRow } from "./ContentPages";
import { opsMessages } from "./messages";
import { showTaken } from "./parts";
import { ReasonDialog } from "./ReasonDialog";
import { contentKindNames, contentMessages } from "./reviewMessages";

/** 店舗が公開している内容。新しい順に見て、問題があるものの掲載を停止する */
export function PublishedContents() {
	const t = useT(contentMessages);
	const name = useT(contentKindNames);
	const [kind, setKind] = useState<OpsContentKind | "all">("all");
	const [stopping, setStopping] = useState<OpsContent | null>(null);
	return (
		<div className="flex flex-col gap-5">
			<ChipGroup
				label={t("kind")}
				value={kind}
				onChange={setKind}
				options={[
					{ value: "all" as const, label: t("all") },
					...OPS_CONTENT_KINDS.map((value) => ({ value, label: name(value) })),
				]}
			/>
			<ContentPages<OpsContent> path="contents" kind={kind === "all" ? undefined : kind} empty={t("nonePublished")}>
				{(item) => (
					<ContentRow
						key={`${item.kind}:${item.id}`}
						imageUrl={item.imageUrl}
						imageAlt={item.title ?? name(item.kind)}
						action={<Button onClick={() => setStopping(item)}>{t("stop")}</Button>}>
						<p className="text-note text-ink-3">
							{[
								name(item.kind),
								t("publishedOn", {
									date: formatDate(dateOf(new Date(item.publishedMs).toISOString(), "Asia/Tokyo")),
								}),
							].join("・")}
						</p>
						<h3 className="text-body font-bold [overflow-wrap:anywhere]">{item.storeName}</h3>
						{item.title && <p className="text-body font-semibold [overflow-wrap:anywhere]">{item.title}</p>}
						{item.body && (
							<p className="text-body whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{item.body}</p>
						)}
					</ContentRow>
				)}
			</ContentPages>
			{stopping && <StopDialog item={stopping} onClose={() => setStopping(null)} />}
		</div>
	);
}

/** 停止の後に、表示に戻す方法。「停止中の内容」で解除できるのは、停止の記録を残す種類だけである */
const AFTER_STOP = {
	menu_photo: "stopLiftable",
	post: "stopLiftable",
	photo: "stopLiftable",
	news: "stopNews",
	reply: "stopReply",
} as const satisfies Record<OpsContentKind, string>;

function StopDialog({ item, onClose }: { item: OpsContent; onClose: () => void }) {
	const t = useT(contentMessages);
	const ops = useT(opsMessages);
	const name = useT(contentKindNames);
	const { sendTo, isBusy } = useSettingsSend();
	const [error, setError] = useState<string | null>(null);
	const stop = async (reason: string) => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/contents/${item.kind}/${item.id}/unpublish`, { reason });
		if (result.ok) showToast({ message: t("stopDone") });
		else if (!showTaken(result.code, ops)) return setError(result.error);
		onClose();
	};
	return (
		<ReasonDialog
			title={t("stopTitle")}
			body={
				<>
					<p className="text-body text-ink-2">{t("stopBody", { name: item.storeName, kind: name(item.kind) })}</p>
					<p className="text-body text-ink-2">{t(AFTER_STOP[item.kind])}</p>
				</>
			}
			label={t("stopReason")}
			hint={t("stopReasonHint")}
			confirmLabel={t("stop")}
			maxLength={300}
			isBusy={isBusy}
			error={error}
			onConfirm={(reason) => void stop(reason)}
			onClose={onClose}
		/>
	);
}
