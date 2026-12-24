import { useState } from "react";
import type { ChangeRequestInput, StorePage } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, DateField, Field, FormStack, Input, Sheet, showToast, Textarea } from "../../../ui";
import { useStoreSend } from "../api";
import { storeToday } from "../dates";
import { commonMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { pageMessages } from "./messages";

export type ChangeKind = ChangeRequestInput["kind"];

/** 店名・住所・閉店・再開の申請。店が直接は変えず、運営が確かめてから客に出る */
export function ChangeSheet({ page, kind, onClose }: { page: StorePage; kind: ChangeKind; onClose: () => void }) {
	const t = useT(pageMessages);
	const common = useT(commonMessages);
	const { store } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const now = kind === "name" ? page.master.name : kind === "location" ? (page.master.address ?? "") : "";
	const [value, setValue] = useState(now);
	const [closedOn, setClosedOn] = useState(storeToday(store.timeZone, store.dayEndHour));
	const [reason, setReason] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const hasText = kind === "name" || kind === "location";
	const problem = !hasText ? null : value.trim() === "" ? t("required") : value.trim() === now ? t("sameValue") : null;
	const submit = async () => {
		setHasTried(true);
		if (problem) return;
		setError(null);
		const body: ChangeRequestInput =
			kind === "name"
				? { kind, name: value.trim(), reason }
				: kind === "location"
					? { kind, address: value.trim(), reason }
					: kind === "closure"
						? { kind, closedOn, reason }
						: { kind, reason };
		const path = hasText ? "/change-requests" : "/closure-requests";
		const result = await send("POST", path, body);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("sent") });
		onClose();
	};
	const titles = {
		name: t("changeName"),
		location: t("changeLocation"),
		closure: t("closure"),
		reopening: t("reopening"),
	};
	const hints = {
		name: t("factsHint"),
		location: t("factsHint"),
		closure: t("closureHint"),
		reopening: t("reopeningHint"),
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={titles[kind]}
			description={hints[kind]}
			footer={
				<>
					<Button variant="quiet" onClick={onClose}>
						{common("cancel")}
					</Button>
					<Button variant={kind === "closure" ? "danger" : "primary"} isBusy={isBusy} onClick={() => void submit()}>
						{t("send")}
					</Button>
				</>
			}>
			<FormStack>
				<FormError text={error} />
				{hasText && (
					<Field label={kind === "name" ? t("newName") : t("newAddress")} error={hasTried ? problem : null}>
						<Input
							value={value}
							maxLength={kind === "name" ? 100 : 300}
							onChange={(event) => setValue(event.target.value)}
						/>
					</Field>
				)}
				{kind === "closure" && (
					<Field label={t("closedOn")}>
						<DateField today={storeToday(store.timeZone, store.dayEndHour)} value={closedOn} onChange={setClosedOn} />
					</Field>
				)}
				<Field label={t("reason")} hint={t("reasonHint")} showOptional>
					<Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
				</Field>
			</FormStack>
		</Sheet>
	);
}
