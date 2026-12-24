import type { StaffMember } from "@shared/contracts/identity";
import type { InboxEntry } from "@shared/contracts/inbox";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Dialog, ErrorState, RadioList, showToast, SkeletonRows } from "../../ui";
import { useRead, useSend } from "../guests/request";
import { inboxMessages } from "./messages";

const NOBODY = "none";

/** だれが折り返すか・片付けるかを決める */
export function AssignDialog({ entry, onClose }: { entry: InboxEntry; onClose: () => void }) {
	const t = useT(inboxMessages);
	const roster = useRead<readonly StaffMember[]>("inbox", "/staff-roster");
	const { send, isBusy } = useSend("inbox");
	const [staffId, setStaffId] = useState(entry.assignee?.id ?? NOBODY);
	const submit = async () => {
		const sent = await send("PUT", `/inbox/${entry.id}/assignee`, { staffId: staffId === NOBODY ? null : staffId });
		if (!sent.ok) return;
		const name = roster.data?.find((member) => member.id === staffId)?.name;
		showToast({ message: name ? t("assigned", { name }) : t("unassigned") });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("assign")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t("assign")}
				</Button>
			}>
			{roster.isPending ? (
				<SkeletonRows count={3} />
			) : !roster.data ? (
				<ErrorState error={roster.error} onRetry={() => void roster.refetch()} />
			) : (
				<RadioList
					label={t("assign")}
					value={staffId}
					onChange={setStaffId}
					options={[
						{ value: NOBODY, label: t("assignNone") },
						...roster.data.map((member) => ({ value: member.id, label: member.name })),
					]}
				/>
			)}
		</Dialog>
	);
}
