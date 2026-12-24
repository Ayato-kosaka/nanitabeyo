import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { REJECT_CODES, type RejectCode, type ReviewStore } from "@shared/contracts/stores";
import { apiFetch } from "../../../lib/api";
import { useT, type Translate } from "../../../lib/i18n";
import { formatPhone } from "../../../lib/phone";
import {
	Button,
	ChipGroup,
	ConfirmDialog,
	EmptyState,
	Facts,
	Field,
	FormStack,
	Select,
	showToast,
	Textarea,
} from "../../../ui";
import { useSettingsSend } from "../api";
import { rejectMessages } from "../messages";
import { FormError, Loaded } from "../SettingsPage";
import { opsMessages, rejectNames } from "./messages";

/** 審査の口。書いた後は、店の設定と同じ合図で読み直す */
export function useReviews<T>(path: string, status: "pending" | "done") {
	return useQuery({
		queryKey: ["store-settings", "ops", path, status],
		networkMode: "always",
		queryFn: ({ signal }) => apiFetch<T[]>(`/v1/admin/${path}`, { query: { status }, signal }),
	});
}

/** «3日待ち»。待たせている長さで、急ぐ順が分かる */
export function waitedText(createdAt: string, t: Translate<"days" | "hours" | "soon">, now = Date.now()): string {
	const hours = Math.floor((now - Date.parse(createdAt)) / 3_600_000);
	if (hours < 1) return t("soon");
	return hours < 24 ? t("hours", { n: hours }) : t("days", { n: Math.floor(hours / 24) });
}

export function StoreFacts({ store, children }: { store: ReviewStore; children?: ReactNode }) {
	const t = useT(opsMessages);
	return (
		<>
			<Facts
				items={[
					{ label: t("store"), value: store.name },
					{ label: t("organization"), value: store.organizationName },
					{ label: t("restaurant"), value: store.restaurantName ?? t("noRestaurant") },
					...(store.restaurantAddress ? [{ label: t("address"), value: store.restaurantAddress }] : []),
					...(store.restaurantPhones.length > 0
						? [
								{
									label: t("phones"),
									value: store.restaurantPhones.map((phone) => formatPhone(phone.value)).join("、"),
								},
							]
						: []),
				]}
			/>
			{children}
		</>
	);
}

export function StatusFilter({
	value,
	onChange,
}: {
	value: "pending" | "done";
	onChange: (value: "pending" | "done") => void;
}) {
	const t = useT(opsMessages);
	return (
		<ChipGroup
			label={t("filter")}
			value={value}
			onChange={onChange}
			options={[
				{ value: "pending", label: t("pending") },
				{ value: "done", label: t("done") },
			]}
		/>
	);
}

export function ReviewList<T extends { id: string }>({
	path,
	status,
	children,
}: {
	path: string;
	status: "pending" | "done";
	children: (item: T) => ReactNode;
}) {
	const t = useT(opsMessages);
	const reviews = useReviews<T>(path, status);
	return (
		<Loaded query={reviews}>
			{(items) =>
				items.length === 0 ? (
					<EmptyState title={status === "pending" ? t("none") : t("noneDone")} />
				) : (
					<ul className="flex flex-col gap-4">
						{items.map((item) => (
							<li key={item.id} className="flex flex-col gap-4 rounded-l border border-line-strong bg-surface p-4">
								{children(item)}
							</li>
						))}
					</ul>
				)
			}
		</Loaded>
	);
}

/** 認める・返す。返すときは、店に出る文をその場で見せてから送る */
export function DecisionForm({
	path,
	storeName,
	approval,
	approvalFields,
}: {
	path: string;
	storeName: string;
	/** 認めるときに一緒に送るもの。null なら、まだ認められない（欄に直す所が出ている） */
	approval?: () => object | null;
	approvalFields?: ReactNode;
}) {
	const t = useT(opsMessages);
	const name = useT(rejectNames);
	const shown = useT(rejectMessages);
	const { sendTo, isBusy } = useSettingsSend();
	const [isRejecting, setIsRejecting] = useState(false);
	const [rejectCode, setRejectCode] = useState<RejectCode | "">("");
	const [note, setNote] = useState("");
	const [extra, setExtra] = useState<object | null>(null);
	const [error, setError] = useState<string | null>(null);
	const send = async (body: object) => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/${path}/decision`, { ...body, note });
		setExtra(null);
		if (result.ok) showToast({ message: t("decided") });
		else setError(result.error);
	};
	return (
		<div className="flex flex-col gap-4 border-t border-line pt-4">
			<FormError text={error} />
			{!isRejecting && approvalFields}
			{isRejecting && (
				<FormStack>
					<Field label={t("reason")} hint={rejectCode ? t("shownToStore", { text: shown(rejectCode) }) : undefined}>
						<Select
							value={rejectCode}
							placeholder=""
							onChange={setRejectCode}
							options={REJECT_CODES.map((code) => ({ value: code, label: name(code) }))}
						/>
					</Field>
				</FormStack>
			)}
			<Field label={t("note")} hint={t("noteHint")} showOptional>
				<Textarea rows={2} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
			</Field>
			<div className="flex flex-wrap items-start gap-2">
				{isRejecting ? (
					<>
						<Button
							variant="danger"
							isBusy={isBusy}
							disabledReason={rejectCode ? null : t("reason")}
							onClick={() => void send({ decision: "reject", rejectCode })}>
							{t("reject")}
						</Button>
						<Button variant="quiet" onClick={() => setIsRejecting(false)}>
							{t("back")}
						</Button>
					</>
				) : (
					<>
						<Button variant="primary" isBusy={isBusy} onClick={() => setExtra(approval ? approval() : {})}>
							{t("approve")}
						</Button>
						<Button onClick={() => setIsRejecting(true)}>{t("reject")}</Button>
					</>
				)}
			</div>
			<ConfirmDialog
				isOpen={extra !== null}
				onClose={() => setExtra(null)}
				onConfirm={() => void send({ decision: "approve", ...extra })}
				title={t("approveTitle")}
				body={t("approveBody", { name: storeName })}
				confirmLabel={t("approve")}
				isBusy={isBusy}
			/>
		</div>
	);
}
