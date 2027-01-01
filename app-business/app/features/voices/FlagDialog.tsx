import { CONTENT_REPORT_REASON_CODES, type ContentReportReasonCode } from "@shared/api/v1/constants/contentReports";
import type { FlagKind } from "@shared/contracts/voices";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Field, FormStack, RadioList, Sheet, showToast, Textarea } from "../../ui";
import { flagReasonMessages, voiceMessages } from "./messages";
import { useVoiceActions } from "./useVoices";

/** 運営への通報。何が起きて、何が起きないかを先に書く */
export function FlagDialog({ target, onClose }: { target: { kind: FlagKind; id: string }; onClose: () => void }) {
	const t = useT(voiceMessages);
	const reasonText = useT(flagReasonMessages);
	const { send, isBusy } = useVoiceActions();
	const [reason, setReason] = useState<ContentReportReasonCode | null>(null);
	const [detail, setDetail] = useState("");
	const [isMissing, setIsMissing] = useState(false);
	const flag = async () => {
		if (!reason) return setIsMissing(true);
		const body = { reason, ...(detail.trim() && { detail: detail.trim() }) };
		if (!(await send("POST", `/voices/${target.kind}/${target.id}/flag`, body)).ok) return;
		showToast({ message: t("flagSent") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("flagTitle")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void flag()}>
					{t("flagSend")}
				</Button>
			}>
			<FormStack>
				<p className="text-body">{t("flagBody")}</p>
				<div className="flex flex-col gap-1.5">
					<span className="text-body font-semibold">{t("flagReason")}</span>
					<RadioList
						label={t("flagReason")}
						options={CONTENT_REPORT_REASON_CODES.map((value) => ({ value, label: reasonText(value) }))}
						value={reason}
						onChange={(value) => {
							setReason(value);
							setIsMissing(false);
						}}
					/>
					{isMissing && (
						<p role="alert" className="text-note font-semibold text-danger">
							{t("needReason")}
						</p>
					)}
				</div>
				<Field label={t("flagDetail")} hint={t("flagDetailHint")}>
					<Textarea value={detail} maxLength={1000} onChange={(event) => setDetail(event.target.value)} />
				</Field>
			</FormStack>
		</Sheet>
	);
}
