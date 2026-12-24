import { useState } from "react";
import type { ChangeRequest } from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatDate } from "../../../lib/time";
import { Badge, Button, List, showToast } from "../../../ui";
import { useStoreSend } from "../api";
import { dateOf } from "../dates";
import { rejectMessages } from "../messages";
import { FormError } from "../SettingsPage";
import { pageMessages, requestKindNames, requestStatusNames } from "./messages";

const TONES = { pending: "warn", approved: "ok", rejected: "danger", withdrawn: "neutral" } as const;

/** 出した申請と、その結果。確かめ中のものだけ取り下げられる */
export function RequestList({ requests }: { requests: readonly ChangeRequest[] }) {
	const t = useT(pageMessages);
	const kind = useT(requestKindNames);
	const status = useT(requestStatusNames);
	const reject = useT(rejectMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const { send, isBusy } = useStoreSend(store.id);
	const [error, setError] = useState<string | null>(null);
	const withdraw = async (id: string) => {
		setError(null);
		const result = await send("POST", `/change-requests/${id}/withdraw`);
		if (result.ok) showToast({ message: t("withdrawn") });
		else setError(result.error);
	};
	return (
		<>
			<FormError text={error} />
			<List label={t("requests")}>
				{requests.map((request) => {
					const { name, address, closedOn } = request.after as Record<string, string | undefined>;
					const value = name ?? address ?? (closedOn && formatDate(closedOn, locale));
					return (
						<li key={request.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
							<div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
								<span className="flex flex-wrap items-center gap-2 text-body font-semibold">
									{kind(request.kind)}
									<Badge tone={TONES[request.status]}>{status(request.status)}</Badge>
								</span>
								{value && <span className="text-body break-words">{value}</span>}
								{request.status === "rejected" && (
									<span className="text-note text-danger">{reject((request.rejectCode ?? "other") as "other")}</span>
								)}
								<span className="text-note text-ink-3">
									{formatDate(dateOf(request.createdAt, store.timeZone), locale)}
								</span>
							</div>
							{request.status === "pending" && request.kind !== "new_restaurant" && can("store_profile:write") && (
								<Button isBusy={isBusy} onClick={() => void withdraw(request.id)}>
									{t("withdraw")}
								</Button>
							)}
						</li>
					);
				})}
			</List>
		</>
	);
}
