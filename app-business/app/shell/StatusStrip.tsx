import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { applyUpdate, useIsUpdateReady } from "../lib/appUpdate";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { useIsStaffPinNeeded, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { formatTime } from "../lib/time";
import { navMessages } from "../nav/messages";
import { useLedger, useSyncStatus } from "../offline";
import { demoServer, setDemoCut, useIsDemoCut } from "../offline/demo/localTransport";
import { showToast } from "../ui";
import { shellMessages } from "./messages";

const SHOW_AFTER_MS = 5_000;

/** 短い瞬断で帯を出し入れしない。5 秒続いたら出す */
function useSettledDown(isDown: boolean, sinceMs: number): boolean {
	const [isShown, setIsShown] = useState(false);
	useEffect(() => {
		if (!isDown) {
			setIsShown(false);
			return;
		}
		const timer = setTimeout(() => setIsShown(true), Math.max(0, sinceMs + SHOW_AFTER_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [isDown, sinceMs]);
	return isShown;
}

function Strip({ children, action, testId }: { children: ReactNode; action?: ReactNode; testId: string }) {
	return (
		<div
			role="status"
			data-testid={testId}
			className="no-print flex min-h-10 items-center gap-x-3 border-b border-line-strong bg-surface-3 px-4 text-note text-ink">
			<p className="min-w-0 flex-1 py-1.5">{children}</p>
			{action}
		</div>
	);
}
const stripButton =
	"inline-flex min-h-tap shrink-0 items-center rounded-m px-2.5 font-bold underline underline-offset-4 hover-fine:no-underline";

/** 上の帯のすぐ下に出る 1 本。つながっていない・入り直し・新しい版のうち、いちばん急ぐものだけを出す */
export function StatusStrip() {
	const t = useT(shellMessages);
	const nav = useT(navMessages);
	const { store, isDemo, openStaffPicker } = useStore();
	const session = useSession();
	const isStaffPinNeeded = useIsStaffPinNeeded();
	const ledger = useLedger();
	const status = useSyncStatus();
	const isUpdateReady = useIsUpdateReady();
	const isDown = useSettledDown(status.connection !== "online", status.sinceMs);

	if (status.isDiskFailing && status.pendingCount > 0) {
		return <Strip testId="strip-disk">{t("diskFailing")}</Strip>;
	}
	if (isDown) {
		return (
			<Strip
				testId="strip-offline"
				action={
					<button type="button" className={stripButton} onClick={() => void ledger.requestSync()}>
						{t("retryNow")}
					</button>
				}>
				<strong>{status.connection === "server_down" ? t("serverDown") : t("lineDown")}</strong>
				{status.pendingCount > 0 && (
					<strong data-testid="pending-count" className="ml-3">
						{t("pending", { n: status.pendingCount })}
					</strong>
				)}
				{status.syncedMs !== null && (
					<span className="ml-3">
						{t("asOf", { time: formatTime(status.syncedMs, store.timeZone, store.dayEndHour) })}
					</span>
				)}
				<span className="ml-3 max-lg:hidden">{t("keepWorking")}</span>
			</Strip>
		);
	}
	if (session.status === "signed_in" && session.needsReauth && !isDemo) {
		return (
			<Strip
				testId="strip-reauth"
				action={
					<Link to={`/login?next=${encodeURIComponent(`/app/${store.id}/ledger`)}`} className={stripButton}>
						{nav("reauthAction")}
					</Link>
				}>
				{nav("reauth")}
			</Strip>
		);
	}
	if (isStaffPinNeeded && status.pendingCount > 0) {
		return (
			<Strip
				testId="strip-pin"
				action={
					<button type="button" className={stripButton} onClick={openStaffPicker}>
						{t("pinNeededAction")}
					</button>
				}>
				{t("pinNeeded", { n: status.pendingCount })}
			</Strip>
		);
	}
	if (isUpdateReady) {
		return (
			<Strip
				testId="strip-update"
				action={
					status.pendingCount === 0 && (
						<button type="button" className={stripButton} onClick={applyUpdate}>
							{nav("updateNow")}
						</button>
					)
				}>
				{nav("updateReady")} {status.pendingCount > 0 && nav("updateWaiting", { n: status.pendingCount })}
			</Strip>
		);
	}
	return null;
}

/** お試しの店だけに出る帯。本物の店の帯と取り違えないように、いつも出したままにする */
export function DemoStrip() {
	const t = useT(shellMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const ledger = useLedger();
	const isCut = useIsDemoCut();
	const reset = async () => {
		setDemoCut(false);
		await demoServer(store.id).reset();
		await ledger.wipe();
		sessionStorage.setItem("nb-demo-reset", "1");
		location.reload();
	};
	useEffect(() => {
		if (sessionStorage.getItem("nb-demo-reset") === null) return;
		sessionStorage.removeItem("nb-demo-reset");
		showToast({ message: nav("demoResetDone") });
	}, [nav]);
	return (
		<div className="no-print flex min-h-10 flex-wrap items-center gap-x-1 border-b border-warn-line bg-warn-tint px-4 text-note text-warn">
			<p className="min-w-0 flex-1 py-1.5 font-semibold">{nav("demoBar")}</p>
			<button
				type="button"
				data-testid="demo-cut"
				aria-pressed={isCut}
				className={cx(stripButton, "max-md:hidden")}
				onClick={() => setDemoCut(!isCut)}>
				{isCut ? t("demoConnect") : t("demoCut")}
			</button>
			<button type="button" className={cx(stripButton, "max-md:hidden")} onClick={() => void reset()}>
				{nav("demoReset")}
			</button>
			<Link to="/login?mode=signup" className={stripButton}>
				{nav("demoLeave")}
			</Link>
		</div>
	);
}
