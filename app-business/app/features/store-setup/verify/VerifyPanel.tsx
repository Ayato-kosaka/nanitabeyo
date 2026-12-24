import { useState } from "react";
import {
	VERIFICATION_METHODS,
	type VerificationMethod,
	type VerificationRequest,
	type VerificationState,
} from "@shared/contracts/stores";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatTime } from "../../../lib/time";
import { toServiceTime } from "@shared/domain/serviceDate";
import { Button, DemoBadge, List, Notice } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { useCopy } from "../copy";
import { methodMessages, rejectMessages } from "../messages";
import { FormError, Loaded } from "../SettingsPage";
import { CodeForm } from "./CodeForm";
import { DocumentForm } from "./DocumentForm";
import { methodReasonMessages, verifyMessages } from "./messages";

type Method = VerificationState["methods"][number];

/** 店の時刻の日付。時差のある所で開いても、店の日付で読む */
const dayOf = (iso: string, timeZone: string) => toServiceTime(new Date(iso), timeZone, 24).serviceDate;

/** 店の本人確認。はじめての設定の 1 つ目と、店の «本人確認» の画面の両方で使う */
export function VerifyPanel({ storeId, timeZone }: { storeId: string; timeZone: string }) {
	const state = useSettingsQuery<VerificationState>(storeId, "/verification");
	return <Loaded query={state}>{(data) => <Panel storeId={storeId} timeZone={timeZone} state={data} />}</Loaded>;
}

function Panel({ storeId, timeZone, state }: { storeId: string; timeZone: string; state: VerificationState }) {
	const t = useT(verifyMessages);
	const reject = useT(rejectMessages);
	const locale = useLocale();
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<string | null>(null);
	/** 進んでいるものがあっても、ほかの方法を選び直せる */
	const [isChoosing, setIsChoosing] = useState(false);
	const day = (iso: string) => formatDate(dayOf(iso, timeZone), locale);
	const { current, dispute, newRestaurant } = state;

	if (state.status === "verified") {
		return (
			<div className="flex flex-col gap-4">
				<Notice tone="ok" title={t("verified")}>
					{state.verifiedAt && t("verifiedBody", { date: day(state.verifiedAt) })}
				</Notice>
				{dispute?.side === "current" && dispute.status === "open" && (
					<>
						<Notice tone="warn" title={t("disputeCurrent")}>
							{t("disputeCurrentBody", { date: day(dispute.respondBy) })}
						</Notice>
					</>
				)}
			</div>
		);
	}
	const start = async (method: VerificationMethod) => {
		setError(null);
		const result = await send("POST", "/verification", { method });
		if (result.ok) setIsChoosing(false);
		else setError(result.error);
	};
	const isWaitingCode = current?.status === "waiting_code" && !isChoosing;
	const isInReview = current?.status === "in_review" && !isChoosing;
	const rejectText = (code: string | null) =>
		code && code in rejectMessages.ja ? reject(code as "other") : reject("other");
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			{dispute?.side === "claimant" && dispute.status === "open" && (
				<Notice tone="warn" title={t("disputeClaimant")}>
					{t("disputeClaimantBody", { date: day(dispute.respondBy) })}
				</Notice>
			)}
			{dispute?.side === "claimant" && dispute.status === "kept" && <Notice tone="danger">{t("disputeKept")}</Notice>}
			{newRestaurant?.status === "pending" && (
				<Notice title={t("newPending", { name: newRestaurant.name })}>{t("newPendingBody")}</Notice>
			)}
			{newRestaurant?.status === "rejected" && (
				<Notice tone="danger" title={t("newRejected")}>
					{rejectText(newRestaurant.rejectCode)}
				</Notice>
			)}
			{current?.status === "rejected" && (
				<Notice tone="danger" title={t("rejectedTitle")}>
					{rejectText(current.rejectCode)}
				</Notice>
			)}
			{current?.status === "expired" && !isChoosing && <Notice tone="warn">{t("codeExpired")}</Notice>}
			{isInReview ? (
				<>
					<Notice title={t("reviewTitle")}>
						<p>{t("reviewBody", { date: day(current.createdAt) })}</p>
						<p>{t("waitNote")}</p>
					</Notice>
					<Button className="self-start" onClick={() => setIsChoosing(true)}>
						{current.method === "document" ? t("reviewDocument") : t("otherMethods")}
					</Button>
				</>
			) : isWaitingCode ? (
				<>
					{current.method === "website" ? (
						<WebsiteStep storeId={storeId} request={current} />
					) : (
						<CodeStep
							storeId={storeId}
							timeZone={timeZone}
							request={current}
							codeRequestsLeft={state.codeRequestsLeft}
							onResend={() => void start(current.method)}
							isResending={isBusy}
						/>
					)}
					<Button variant="quiet" className="-ml-4 self-start" onClick={() => setIsChoosing(true)}>
						{t("otherMethods")}
					</Button>
				</>
			) : (
				<MethodList
					storeId={storeId}
					state={state}
					isBusy={isBusy}
					onStart={(method) => void start(method)}
					onDocumentSent={() => setIsChoosing(false)}
				/>
			)}
		</div>
	);
}

function MethodList({
	storeId,
	state,
	isBusy,
	onStart,
	onDocumentSent,
}: {
	storeId: string;
	state: VerificationState;
	isBusy: boolean;
	onStart: (method: VerificationMethod) => void;
	onDocumentSent: () => void;
}) {
	const t = useT(verifyMessages);
	const label = useT(methodMessages);
	const reason = useT(methodReasonMessages);
	// 使える道を上に。使えない道も理由つきで残す（なぜ電話が選べないのかを聞かせない）
	const methods = VERIFICATION_METHODS.map((key) => state.methods.find((item) => item.method === key)!).sort(
		(a, b) => Number(b.isAvailable) - Number(a.isAvailable),
	);
	const isUnavailable = methods.every((item) => !item.isAvailable);
	const recommended = methods.find((item) => item.isAvailable && item.method !== "document")?.method;
	if (isUnavailable) return <p className="text-body text-ink-3">{t("noRestaurant")}</p>;
	const detail = (item: Method) => {
		if (item.reason) return reason(item.reason);
		if (item.method === "phone_call") return t("callTo", { tail: item.phoneTail ?? "" });
		if (item.method === "sms") return t("textTo", { tail: item.phoneTail ?? "" });
		return item.method === "website" ? t("siteOn", { url: item.websiteUrl ?? "" }) : null;
	};
	const action = { phone_call: t("callStart"), sms: t("textStart"), website: t("siteStart") };
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-section font-bold">{t("choose")}</h3>
			<List label={t("choose")}>
				{methods.map((item) => (
					<li key={item.method} className="flex flex-col gap-3 py-3.5">
						<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
							<div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
								<span className="flex flex-wrap items-center gap-2 text-body font-semibold">
									{label(item.method)}
									{item.isMock && item.isAvailable && <DemoBadge />}
								</span>
								{detail(item) && <span className="text-note break-all text-ink-3">{detail(item)}</span>}
								{item.isAvailable && (item.method === "phone_call" || item.method === "sms") && (
									<span className="text-note text-ink-3">{t("left", { n: state.codeRequestsLeft })}</span>
								)}
							</div>
							{item.isAvailable && item.method !== "document" && (
								<Button
									variant={item.method === recommended ? "primary" : "secondary"}
									isBusy={isBusy}
									onClick={() => onStart(item.method)}>
									{action[item.method]}
								</Button>
							)}
						</div>
						{item.method === "document" && item.isAvailable && (
							<DocumentForm storeId={storeId} onDone={onDocumentSent} />
						)}
					</li>
				))}
			</List>
		</section>
	);
}

function CodeStep({
	storeId,
	timeZone,
	request,
	codeRequestsLeft,
	onResend,
	isResending,
}: {
	storeId: string;
	timeZone: string;
	request: VerificationRequest;
	codeRequestsLeft: number;
	onResend: () => void;
	isResending: boolean;
}) {
	const t = useT(verifyMessages);
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<string | null>(null);
	const confirm = async (code: string) => {
		setError(null);
		const result = await send("POST", `/verification/${request.id}/code`, { code });
		if (result.ok) return;
		const left = result.details.attemptsLeft;
		setError(
			result.code === "VERIFICATION_CODE_WRONG" && typeof left === "number"
				? t("attemptsLeft", { n: left })
				: result.error,
		);
	};
	return (
		<div className="flex flex-col gap-4">
			{request.mockCode && (
				<Notice tone="warn" title={t("mockTitle")}>
					{t("mockBody", { code: request.mockCode })}
				</Notice>
			)}
			<CodeForm
				key={request.id}
				title={request.method === "sms" ? t("codeTitleText") : t("codeTitleCall")}
				hint={
					request.codeExpiresAt
						? t("codeUntil", {
								time: formatTime(Date.parse(request.codeExpiresAt), timeZone, 24),
								n: request.attemptsLeft ?? 0,
							})
						: undefined
				}
				error={error}
				isBusy={isBusy}
				onSubmit={(code) => void confirm(code)}
			/>
			{codeRequestsLeft > 0 && (
				<Button variant="quiet" className="-ml-4 self-start" isBusy={isResending} onClick={onResend}>
					{t("resend")}（{t("left", { n: codeRequestsLeft })}）
				</Button>
			)}
		</div>
	);
}

function WebsiteStep({ storeId, request }: { storeId: string; request: VerificationRequest }) {
	const t = useT(verifyMessages);
	const copy = useCopy();
	const { send, isBusy } = useStoreSend(storeId);
	const [error, setError] = useState<string | null>(null);
	const tag = `<meta name="nanitabeyo-store" content="${request.websiteMark ?? ""}">`;
	const check = async () => {
		setError(null);
		const result = await send("POST", `/verification/${request.id}/website`);
		if (result.ok) return;
		const reason = result.details.reason;
		setError(
			reason === "unreachable"
				? t("siteUnreachable", { url: request.websiteUrl ?? "" })
				: reason === "no_mark"
					? t("siteNoMark")
					: result.error,
		);
	};
	return (
		<div className="flex flex-col gap-3">
			<h3 className="text-section font-bold">{t("siteTitle")}</h3>
			<ol className="flex list-decimal flex-col gap-3 pl-5 text-body">
				<li className="flex-col gap-2">
					{t("siteStep1")}
					<div className="mt-2 flex flex-wrap items-center gap-2">
						<code className="min-w-0 flex-1 basis-60 rounded-m border border-line-strong bg-surface-2 px-3 py-2.5 text-note break-all">
							{tag}
						</code>
						<Button onClick={() => void copy(tag)}>写す</Button>
					</div>
				</li>
				<li>{t("siteStep2")}</li>
			</ol>
			<FormError text={error} />
			<Button variant="primary" className="self-start" isBusy={isBusy} onClick={() => void check()}>
				{t("siteCheck")}
			</Button>
			<p className="text-note text-ink-3">{t("siteDone")}</p>
		</div>
	);
}
