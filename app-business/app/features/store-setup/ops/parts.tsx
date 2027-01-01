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
import { useWhen } from "../../org/when";
import { useSettingsSend } from "../api";
import { rejectMessages } from "../messages";
import { FormError, Loaded } from "../SettingsPage";
import { opsMessages, rejectNames } from "./messages";

/** 審査の API。書き込みの後は、店舗の設定と同じクエリの無効化で読み直す */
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

const TAKEN = ["EDITED_BY_OTHERS", "VERIFICATION_NOT_PENDING", "NOT_FOUND"];
/**
 * 先に処理されていた場合に、そのことを画面の下に示し、true を返す。店舗による申請の取り消しと、内容の削除も同じ応答になる。
 *
 * 【設計】一覧を読み直すと、対応済みの項目は一覧から消える。項目の中にエラーを示すと、読まれる前に一緒に消えるため、
 * 閉じるまで残る通知を使う
 */
export function showTaken(code: string | null, t: Translate<"handledByOther">): boolean {
	if (!code || !TAKEN.includes(code)) return false;
	showToast({ message: t("handledByOther"), tone: "failed", isMarked: true });
	return true;
}

/** 対応した運営の担当者と日時。記録が無い項目は返さない */
export function useHandledFact() {
	const t = useT(opsMessages);
	const when = useWhen("Asia/Tokyo");
	return (name: string | null, at: string | null): { label: string; value: string }[] => {
		if (!at) return [];
		return [
			...(name ? [{ label: t("handledBy"), value: name }] : []),
			{ label: t("handledAt"), value: when.dateTime(at) },
		];
	};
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

/** 提出された書類を別の画面で開く。だれがいつ開いたかは API が監査に残す */
export function OpenDocument({ verificationId }: { verificationId: string }) {
	const t = useT(opsMessages);
	const { sendTo, isBusy } = useSettingsSend();
	const [error, setError] = useState<string | null>(null);
	const openDocument = async () => {
		setError(null);
		// 応答を待ってから開くと、ブラウザがポップアップとして止める。先に開いておいて行き先を入れる
		const view = open("", "_blank");
		if (view) view.opener = null;
		const result = await sendTo<{ url: string }>(
			"GET",
			`/v1/admin/verifications/${verificationId}/document`,
			undefined,
			{
				isReadOnly: true,
			},
		);
		if (result.ok && view) view.location.href = result.data.url;
		else {
			view?.close();
			if (!result.ok) setError(result.error);
		}
	};
	return (
		<div className="flex flex-col gap-1">
			<Button className="self-start" isBusy={isBusy} onClick={() => void openDocument()}>
				{t("openDocument")}
			</Button>
			<p className="text-note text-ink-3">{t("opening")}</p>
			<FormError text={error} />
		</div>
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
	empty,
	children,
}: {
	path: string;
	status: "pending" | "done";
	/** 0 件のときの文。省くと、申請が無いことを表示する */
	empty?: string;
	children: (item: T) => ReactNode;
}) {
	const t = useT(opsMessages);
	const reviews = useReviews<T>(path, status);
	return (
		<Loaded query={reviews}>
			{(items) =>
				items.length === 0 ? (
					<EmptyState title={empty ?? t(status === "pending" ? "none" : "noneDone")} />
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
		else if (!showTaken(result.code, t)) setError(result.error);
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
