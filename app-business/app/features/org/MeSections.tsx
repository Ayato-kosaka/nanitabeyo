import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { LoginSession, RecoveryCodes, SecondFactorStatus } from "@shared/contracts/identity";
import { useT } from "../../lib/i18n";
import { requestSecondFactor, signOut } from "../../lib/session";
import { useMe } from "../../lib/store";
import { shellMessages } from "../../shell/messages";
import {
	Badge,
	Button,
	ConfirmDialog,
	Dialog,
	ErrorState,
	Facts,
	List,
	ListRow,
	Notice,
	Section,
	showToast,
	SkeletonRows,
} from "../../ui";
import { usePeopleQuery, useSend } from "./api";
import { deviceLabel } from "@shared/domain/deviceLabel";
import { meMessages } from "./meMessages";
import { useWhen } from "./when";

const useMyWhen = () => useWhen(Intl.DateTimeFormat().resolvedOptions().timeZone);

export function SecondFactorSection() {
	const t = useT(meMessages);
	const shell = useT(shellMessages);
	const when = useMyWhen();
	const me = useMe();
	const factor = me.data?.secondFactor;
	const isEnrolled = factor?.isEnrolled ?? false;
	const status = usePeopleQuery<SecondFactorStatus>("/v1/business/me/second-factor", { isEnabled: isEnrolled });
	const { send, isBusy: isSending } = useSend();
	const [isBusy, setIsBusy] = useState(false);
	const [codes, setCodes] = useState<readonly string[] | null>(null);
	if (!factor) return null;
	const set = async () => {
		setIsBusy(true);
		// 入れ替えは、いまの認証アプリを持っている人だけができる
		const isAllowed = !isEnrolled || (await requestSecondFactor("verify"));
		if (isAllowed && (await requestSecondFactor("setup"))) await Promise.all([me.refetch(), status.refetch()]);
		setIsBusy(false);
	};
	const renew = async () => {
		const result = await send<RecoveryCodes>("POST", "/v1/business/me/second-factor/recovery-codes");
		if (result.ok) setCodes(result.data.recoveryCodes);
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const left = status.data?.recoveryCodesLeft;
	return (
		<Section title={shell("factorSection")}>
			<Facts
				items={[
					{ label: t("state"), value: isEnrolled ? shell("factorOn") : shell("factorOff") },
					...(status.data?.enrolledAt ? [{ label: t("enrolledAt"), value: when.date(status.data.enrolledAt) }] : []),
					...(left === undefined
						? []
						: [{ label: t("codesLeft"), value: left === 0 ? t("codesNone") : t("codesLeftValue", { n: left }) }]),
				]}
			/>
			{left !== undefined && left <= 2 && <Notice tone="warn">{t("codesLow")}</Notice>}
			<div className="flex flex-wrap gap-2">
				<Button isBusy={isBusy} onClick={() => void set()}>
					{isEnrolled ? shell("factorReplace") : shell("factorSet")}
				</Button>
				{isEnrolled && (
					<Button isBusy={isSending} onClick={() => void renew()}>
						{t("codesRenew")}
					</Button>
				)}
			</div>
			<Dialog
				isOpen={codes !== null}
				onClose={() => setCodes(null)}
				title={t("codesTitle")}
				footer={
					<>
						<Button
							onClick={() =>
								void navigator.clipboard
									.writeText(codes!.join("\n"))
									.then(() => showToast({ message: shell("factorCopied") }))
									.catch(() => {})
							}>
							{shell("factorCopy")}
						</Button>
						<Button variant="primary" onClick={() => setCodes(null)}>
							{shell("factorCodesDone")}
						</Button>
					</>
				}>
				<p className="text-body text-ink-2">{shell("factorCodesBody")}</p>
				<ul className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-m border border-line p-4 text-body font-semibold tabular-nums select-all">
					{codes?.map((code) => (
						<li key={code}>{code}</li>
					))}
				</ul>
			</Dialog>
		</Section>
	);
}

export function SessionsSection() {
	const t = useT(meMessages);
	const when = useMyWhen();
	const path = "/v1/business/me/sessions";
	const sessions = usePeopleQuery<LoginSession[]>(path);
	const { send, isBusy } = useSend();
	const [isEnding, setIsEnding] = useState(false);
	const labelOf = (session: LoginSession) => deviceLabel(session.userAgent) ?? t("unknownDevice");
	const end = async (session: LoginSession) => {
		const result = await send("DELETE", `${path}/${session.id}`);
		if (result.ok) showToast({ message: t("endDone", { device: labelOf(session) }) });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const endAll = async () => {
		const result = await send("DELETE", path);
		if (result.ok) return signOut();
		setIsEnding(false);
		if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	return (
		<Section title={t("sessions")} description={t("sessionsHint")}>
			{sessions.isPending ? (
				<SkeletonRows count={2} />
			) : !sessions.data ? (
				<ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
			) : (
				<>
					<List label={t("sessions")}>
						{sessions.data.map((session) => (
							<ListRow
								key={session.id}
								title={
									<span className="flex flex-wrap items-center gap-2">
										{labelOf(session)}
										{session.isCurrent && <Badge tone="ok">{t("thisDevice")}</Badge>}
									</span>
								}
								description={[
									t("lastSeen", { time: when.dateTime(session.lastSeenAt) }),
									t("started", { date: when.short(session.startedAt) }),
								].join("・")}
								trailing={
									!session.isCurrent && (
										<Button isBusy={isBusy} onClick={() => void end(session)}>
											{t("end")}
										</Button>
									)
								}
							/>
						))}
					</List>
					<div>
						<Button variant="quiet" className="-mx-2 px-2 text-danger!" onClick={() => setIsEnding(true)}>
							{t("endAll")}
						</Button>
					</div>
				</>
			)}
			<ConfirmDialog
				isOpen={isEnding}
				onClose={() => setIsEnding(false)}
				onConfirm={() => void endAll()}
				isBusy={isBusy}
				title={t("endAllTitle")}
				body={t("endAllBody")}
				confirmLabel={t("endAll")}
			/>
		</Section>
	);
}

export function CompaniesSection() {
	const t = useT(meMessages);
	const me = useMe();
	const client = useQueryClient();
	const { send, isBusy } = useSend();
	const [leaving, setLeaving] = useState<{ id: string; name: string } | null>(null);
	const organizations = me.data?.organizations ?? [];
	if (organizations.length === 0) return null;
	const leave = async () => {
		if (!leaving) return;
		const result = await send("DELETE", `/v1/business/me/organizations/${leaving.id}`);
		setLeaving(null);
		if (result.ok) {
			showToast({ message: t("leaveDone", { name: leaving.name }) });
			await client.invalidateQueries();
		} else if (result.error) {
			showToast({ message: result.code === "LAST_OWNER" ? t("leaveOwner") : result.error, tone: "failed" });
		}
	};
	return (
		<Section title={t("companies")}>
			<List label={t("companies")}>
				{organizations.map((organization) => (
					<ListRow
						key={organization.id}
						title={organization.name}
						description={me.data?.stores
							.filter((store) => store.organizationId === organization.id)
							.map((store) => store.name)
							.join("、")}
						trailing={<Button onClick={() => setLeaving(organization)}>{t("leave")}</Button>}
					/>
				))}
			</List>
			<ConfirmDialog
				isOpen={leaving !== null}
				onClose={() => setLeaving(null)}
				onConfirm={() => void leave()}
				isBusy={isBusy}
				title={t("leaveTitle", { name: leaving?.name ?? "" })}
				body={t("leaveBody")}
				confirmLabel={t("leave")}
			/>
		</Section>
	);
}
