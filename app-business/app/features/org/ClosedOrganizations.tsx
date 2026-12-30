import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { ClosedOrganization } from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import { Button, ConfirmDialog, List, Section, showToast } from "../../ui";
import { ActionRow } from "./ActionRow";
import { usePeopleQuery, useSend } from "./api";
import { companyMessages } from "./companyMessages";
import { DataExportButton } from "./DataExportButton";
import { useWhen } from "./when";

const PATH = "/v1/business/me/closed-organizations";

/** 解約から CLOSING_GRACE_DAYS のあいだだけ、オーナーだった方に出す。ほかの人・ほかの会社では何も出ない */
export function ClosedOrganizations() {
	const t = useT(companyMessages);
	const when = useWhen("Asia/Tokyo");
	const client = useQueryClient();
	const closed = usePeopleQuery<ClosedOrganization[]>(PATH);
	const { send, isBusy } = useSend();
	const [restoring, setRestoring] = useState<ClosedOrganization | null>(null);
	if (!closed.data?.length) return null;
	const restore = async () => {
		if (!restoring) return;
		const result = await send("POST", `${PATH}/${restoring.id}/restore`);
		setRestoring(null);
		if (result.ok) {
			showToast({ message: t("restoreDone") });
			await client.invalidateQueries();
		} else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<Section title={t("closedTitle")} className="pt-8">
			<List label={t("closedTitle")}>
				{closed.data.map((item) => (
					<ActionRow
						key={item.id}
						title={item.name}
						description={t("closedUntil", { date: when.date(item.purgeAfter) })}>
						<DataExportButton path={`${PATH}/${item.id}/export`} />
						<Button onClick={() => setRestoring(item)}>{t("restore")}</Button>
					</ActionRow>
				))}
			</List>
			<ConfirmDialog
				isOpen={restoring !== null}
				onClose={() => setRestoring(null)}
				onConfirm={() => void restore()}
				isBusy={isBusy}
				isDanger={false}
				title={t("restoreTitle", { name: restoring?.name ?? "" })}
				body={t("restoreBody")}
				confirmLabel={t("restore")}
			/>
		</Section>
	);
}
