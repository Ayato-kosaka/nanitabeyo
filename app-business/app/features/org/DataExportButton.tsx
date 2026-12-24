import { useState } from "react";
import type { DataExport } from "@shared/contracts/company";
import { toZip } from "@shared/domain/zip";
import { useT } from "../../lib/i18n";
import { Button, Dialog, Field, Input, Notice, showToast } from "../../ui";
import { useSend } from "./api";
import { companyMessages, exportFileMessages } from "./companyMessages";
import { saveFile } from "./saveFile";
import { dateOf } from "./when";

/** 会社のデータをまとめて保存する。CSV は API が作り、手元で 1 つの ZIP にする（サーバーにファイルを残さない） */
export function DataExportButton({ path }: { path: string }) {
	const t = useT(companyMessages);
	const fileName = useT(exportFileMessages);
	const { send, isBusy } = useSend();
	const [isOpen, setIsOpen] = useState(false);
	const [reason, setReason] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async () => {
		setHasTried(true);
		setError(null);
		if (reason.trim() === "") return;
		const result = await send<DataExport>("POST", path, { reason: reason.trim() });
		if (!result.ok) return setError(result.error);
		const { files, organizationName, exportedAt } = result.data;
		const zip = toZip(
			files.map((file) => ({ name: `${fileName(file.name)}.csv`, text: file.csv })),
			new Date(exportedAt),
		);
		saveFile(
			zip as BlobPart,
			"application/zip",
			t("exportFile", {
				company: organizationName.replace(/[\\/:*?"<>|]/g, "_"),
				date: dateOf(exportedAt, "Asia/Tokyo"),
			}),
		);
		showToast({ message: t("exportDone", { n: files.length }) });
		setIsOpen(false);
		setReason("");
		setHasTried(false);
	};
	return (
		<>
			<Button onClick={() => setIsOpen(true)}>{t("exportOpen")}</Button>
			<Dialog
				isOpen={isOpen}
				onClose={() => setIsOpen(false)}
				title={t("exportTitle")}
				footer={
					<Button variant="primary" isBusy={isBusy} onClick={() => void run()}>
						{t("exportRun")}
					</Button>
				}>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<p className="text-body text-ink-2">{t("exportBody")}</p>
				<Field label={t("exportReason")} isRequired error={hasTried && reason.trim() === "" ? t("needReason") : null}>
					<Input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
				</Field>
			</Dialog>
		</>
	);
}
