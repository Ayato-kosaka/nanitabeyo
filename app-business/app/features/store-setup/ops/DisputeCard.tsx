import { useState } from "react";
import type { DisputeReview } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { Badge, Button, ConfirmDialog, Facts, Field, showToast, Textarea } from "../../../ui";
import { useSettingsSend } from "../api";
import { dateOf } from "../dates";
import { FormError } from "../SettingsPage";
import { opsMessages } from "./messages";
import { OpenDocument, showTaken, StoreFacts, useHandledFact, waitedText } from "./parts";

/** 同じ店を 2 つの会社が名乗っている。移すと前の会社の受付が止まるので、必ず確かめの窓を通す */
export function DisputeCard({ item }: { item: DisputeReview }) {
	const t = useT(opsMessages);
	const { sendTo, isBusy } = useSettingsSend();
	const [note, setNote] = useState("");
	const [isMoving, setIsMoving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const handled = useHandledFact()(item.reviewedByName, item.reviewedAt);
	const decide = async (decision: "keep" | "move") => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/disputes/${item.id}/decision`, { decision, note });
		setIsMoving(false);
		if (result.ok) showToast({ message: t("decided") });
		// 登録者の決定は、管理者だけが行える。権限が無い場合も NOT_FOUND を返すため、先に処理された場合と区別する
		else if (result.code === "NOT_FOUND") setError(t("disputeAdminOnly"));
		else if (!showTaken(result.code, t)) setError(result.error);
	};
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-section font-bold break-words">{item.restaurantName}</h2>
				{item.status === "open" ? (
					<span className="text-note font-semibold">{t("waited", { text: waitedText(item.createdAt, t) })}</span>
				) : (
					<Badge>{t(item.status)}</Badge>
				)}
			</div>
			<div className="grid gap-5 md:grid-cols-2">
				<section className="flex flex-col gap-2">
					<h3 className="text-body font-semibold">{t(item.status === "moved" ? "formerOwner" : "current")}</h3>
					<StoreFacts store={item.current} />
					<DocumentOf id={item.currentDocumentId} />
				</section>
				<section className="flex flex-col gap-2">
					<h3 className="text-body font-semibold">{t("claimant")}</h3>
					<StoreFacts store={item.claimant} />
					<DocumentOf id={item.claimantDocumentId} />
				</section>
			</div>
			{handled.length > 0 && <Facts items={handled} />}
			{item.status === "open" && (
				<div className="flex flex-col gap-4 border-t border-line pt-4">
					<FormError text={error} />
					<p className="text-body">{t("respondBy", { date: formatDate(dateOf(item.respondBy, "Asia/Tokyo")) })}</p>
					<Field label={t("note")} hint={t("noteHint")} showOptional>
						<Textarea rows={2} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
					</Field>
					<div className="flex flex-wrap gap-2">
						<Button isBusy={isBusy} onClick={() => void decide("keep")}>
							{t("keep")}
						</Button>
						<Button onClick={() => setIsMoving(true)}>{t("move")}</Button>
					</div>
					<ConfirmDialog
						isOpen={isMoving}
						onClose={() => setIsMoving(false)}
						onConfirm={() => void decide("move")}
						title={t("moveTitle")}
						body={t("moveBody")}
						confirmLabel={t("move")}
						isDanger
						isBusy={isBusy}
					/>
				</div>
			)}
		</>
	);
}

function DocumentOf({ id }: { id: string | null }) {
	const t = useT(opsMessages);
	return id ? <OpenDocument verificationId={id} /> : <p className="text-note text-ink-3">{t("noDocument")}</p>;
}
