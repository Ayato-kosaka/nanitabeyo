import { CONTACT_WAYS, type ContactWay, type GuestDetail } from "@shared/contracts/guests";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Button, Dialog, FormStack, Notice, RadioList, showToast } from "../../ui";
import { useDateText } from "./format";
import { requestMessages, wayMessages } from "./messages";
import { useSend } from "./request";

type Props = { guest: GuestDetail; onClose: () => void };

/** 本人からの «消してほしい» の受付。消せる人（管理者）へは、受付管理に載せて渡す */
export function EraseRequestDialog({ guest, onClose }: Props) {
	const t = useT(requestMessages);
	const { send, isBusy } = useSend("guests");
	const [via, setVia] = useState<ContactWay>("phone");
	const submit = async () => {
		const sent = await send("PUT", `/guests/${guest.id}/erase-request`, { via });
		if (!sent.ok) return;
		showToast({ message: t("requested") });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t("requestTitle", { name: guest.name })}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t("requestSubmit")}
				</Button>
			}>
			<FormStack>
				<p className="text-body text-ink-2">{t("requestBody")}</p>
				<WayField value={via} onChange={setVia} />
			</FormStack>
		</Dialog>
	);
}

/** 受け付けた依頼と期限。期限を過ぎたら色を変える */
export function EraseRequestNotice({ guest, onErase }: { guest: GuestDetail; onErase: () => void }) {
	const t = useT(requestMessages);
	const way = useT(wayMessages);
	const { can } = useStore();
	const { ofMs } = useDateText();
	const { send, isBusy } = useSend("guests");
	const [now] = useState(() => Date.now());
	const { eraseRequest } = guest;
	if (!eraseRequest) return null;
	const isOver = eraseRequest.dueMs < now;
	const withdraw = async () => {
		const sent = await send("DELETE", `/guests/${guest.id}/erase-request`);
		if (sent.ok) showToast({ message: t("withdrawn") });
	};
	return (
		<Notice
			tone={isOver ? "danger" : "warn"}
			title={t("noticeTitle")}
			action={
				can("guest:erase") && (
					<span className="flex flex-wrap gap-2">
						<Button isBusy={isBusy} onClick={() => void withdraw()}>
							{t("withdraw")}
						</Button>
						<Button onClick={onErase}>{t("openErase")}</Button>
					</span>
				)
			}>
			<p>
				{t(isOver ? "noticeOver" : "noticeDue", {
					received: ofMs(eraseRequest.receivedMs, true),
					way: way(eraseRequest.via),
					due: ofMs(eraseRequest.dueMs, true),
				})}
			</p>
			{!can("guest:erase") && <p>{t("askAdmin")}</p>}
		</Notice>
	);
}

/** お知らせの同意・停止。どう申し出を受けたかを残す */
export function MarketingDialog({ guest, onClose }: Props) {
	const t = useT(requestMessages);
	const { send, isBusy } = useSend("guests");
	const next = !guest.marketingOptIn;
	const [via, setVia] = useState<ContactWay>("in_store");
	const submit = async () => {
		const sent = await send("PUT", `/guests/${guest.id}/marketing`, { isGranted: next, via });
		if (!sent.ok) return;
		showToast({ message: t(next ? "granted" : "stopped") });
		onClose();
	};
	return (
		<Dialog
			isOpen
			onClose={onClose}
			title={t(next ? "grantTitle" : "stopTitle", { name: guest.name })}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t(next ? "grantSubmit" : "stopSubmit")}
				</Button>
			}>
			<FormStack>
				<p className="text-body text-ink-2">{t(next ? "grantBody" : "stopBody")}</p>
				<WayField value={via} onChange={setVia} />
			</FormStack>
		</Dialog>
	);
}

function WayField({ value, onChange }: { value: ContactWay; onChange: (next: ContactWay) => void }) {
	const t = useT(requestMessages);
	const way = useT(wayMessages);
	return (
		<div className="flex flex-col gap-1.5">
			<p className="text-body font-semibold">{t("way")}</p>
			<RadioList
				label={t("way")}
				value={value}
				onChange={onChange}
				options={CONTACT_WAYS.map((name) => ({ value: name, label: way(name) }))}
			/>
		</div>
	);
}
