import type { StepUpResult } from "@shared/contracts/identity";
import { useEffect, useState } from "react";
import { apiFetch, storePath } from "../lib/api";
import { useT } from "../lib/i18n";
import { mountStepUpGate, useStepUpRequest, type StepUpRequest } from "../lib/session";
import { useStore, type StaffMember } from "../lib/store";
import { demoPin } from "../offline/demo/account";
import { Button, Dialog, List, ListRow, Notice, SkeletonRows } from "../ui";
import { shellMessages } from "./messages";
import { isUnreachable, pinFailure, PinForm, useRoster } from "./pin";

/** 店長の «この 1 回だけ»。画面は呼ばない（API が断ったときに apiFetch が、台帳では useSubmit が出す） */
export function ManagerGate() {
	const t = useT(shellMessages);
	const request = useStepUpRequest();
	useEffect(mountStepUpGate, []);
	if (!request) return null;
	return (
		<Dialog isOpen onClose={() => request.finish(null)} title={t("managerTitle")}>
			{request.what && <p className="pb-2 text-title font-bold">{request.what}</p>}
			<Approval request={request} onApproved={request.finish} />
		</Dialog>
	);
}

function Approval({
	request: { permission, method, path, body },
	onApproved,
}: {
	request: StepUpRequest;
	onApproved: (token: string) => void;
}) {
	const t = useT(shellMessages);
	const { store, isDemo } = useStore();
	const roster = useRoster(true);
	const managers = roster.data?.filter((member) => member.role === "manager");
	const [chosen, setChosen] = useState<StaffMember | null>(null);
	const [pin, setPin] = useState("");
	const [error, setError] = useState<string | null>(null);
	const manager = chosen ?? (managers?.length === 1 ? managers[0]! : null);

	const submit = async (approver: StaffMember, value: string) => {
		try {
			if (isDemo && value !== demoPin(approver)) throw new Error("wrong pin");
			const { token } = isDemo
				? { token: "demo" }
				: await apiFetch<StepUpResult>(storePath(store.id, "/step-up"), {
						method: "POST",
						body: { staffId: approver.id, pin: value, permission, method, path, body },
					});
			onApproved(token);
		} catch (failure) {
			const { key, n } = pinFailure(failure);
			setError(isUnreachable(failure) ? t("managerOffline") : t(key, { n }));
			setPin("");
		}
	};

	if (roster.isError) return <Notice tone="warn">{t("managerOffline")}</Notice>;
	if (!managers) return <SkeletonRows count={2} />;
	if (managers.length === 0) return <Notice tone="warn">{t("managerNone")}</Notice>;
	if (!manager) {
		return (
			<>
				<p className="text-body text-ink-3">{t("managerBody")}</p>
				<List label={t("managerTitle")}>
					{managers.map((member) => (
						<ListRow key={member.id} title={member.name} onClick={() => setChosen(member)} />
					))}
				</List>
			</>
		);
	}
	return (
		<>
			<p className="pb-3 text-body text-ink-3">{t("managerBody")}</p>
			<PinForm
				label={t("managerPin", { name: manager.name })}
				member={manager}
				pin={pin}
				error={error}
				onChange={(value) => {
					setPin(value);
					setError(null);
					if (value.length === manager.pinLength) void submit(manager, value);
				}}
			/>
			{managers.length > 1 && (
				<Button variant="quiet" onClick={() => setChosen(null)}>
					{t("notMe")}
				</Button>
			)}
		</>
	);
}
