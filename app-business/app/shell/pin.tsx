import { useQuery } from "@tanstack/react-query";
import { apiFetch, isApiError, storePath } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore, type StaffMember } from "../lib/store";
import { DEMO_STAFF, demoPin } from "../offline/demo/account";
import { PinPad } from "../ui";
import { shellMessages } from "./messages";

/** 共用端末の名簿（名前・役割・番号の桁数だけ） */
export function useRoster(isNeeded: boolean) {
	const { store, isDemo } = useStore();
	return useQuery({
		queryKey: ["staff-roster", store.id],
		enabled: isNeeded,
		staleTime: 5 * 60_000,
		initialData: isDemo ? DEMO_STAFF : undefined,
		queryFn: ({ signal }) =>
			isDemo ? DEMO_STAFF : apiFetch<readonly StaffMember[]>(storePath(store.id, "/staff-roster"), { signal }),
	});
}

export const isUnreachable = (error: unknown) =>
	isApiError(error) && ["offline", "server", "timeout"].includes(error.kind);

/** 番号が通らなかった理由。止まっているのに «番号が違います» と出すと、打ち続けて店長の解除まで要ることになる */
export function pinFailure(error: unknown): {
	key: "wrongPin" | "wrongPinRemaining" | "pinPaused" | "pinBlocked";
	n: number;
} {
	const details = (isApiError(error) ? error.details : null) as {
		remaining?: number;
		retryAfterSeconds?: number;
	} | null;
	const code = isApiError(error) ? error.code : null;
	if (code === "STAFF_PIN_BLOCKED") return { key: "pinBlocked", n: 0 };
	if (code === "TOO_MANY_ATTEMPTS" || code === "TOO_MANY_REQUESTS") {
		return { key: "pinPaused", n: Math.max(1, Math.ceil((details?.retryAfterSeconds ?? 60) / 60)) };
	}
	// 残りが少ないときだけ数を出す。毎回出すと、ふつうの打ち間違いまで脅かす
	const remaining = details?.remaining ?? 0;
	return remaining > 0 && remaining <= 2 ? { key: "wrongPinRemaining", n: remaining } : { key: "wrongPin", n: 0 };
}

/** 番号を打つ面。桁がそろったら呼び出し側が送る */
export function PinForm({
	label,
	member,
	pin,
	error,
	onChange,
}: {
	label: string;
	member: StaffMember;
	pin: string;
	error: string | null;
	onChange: (pin: string) => void;
}) {
	const t = useT(shellMessages);
	const { isDemo } = useStore();
	return (
		<div className="flex flex-col gap-3 pb-2">
			<PinPad label={label} length={member.pinLength} value={pin} isInvalid={error !== null} onChange={onChange} />
			<p role="alert" className="min-h-5 text-center text-note font-semibold text-danger">
				{error}
			</p>
			{isDemo && <p className="text-center text-note text-ink-3">{t("pinDemo", { pin: demoPin(member) })}</p>}
		</div>
	);
}
