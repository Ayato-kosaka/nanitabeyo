import { useQuery } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { apiFetch, isApiError, storePath } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore, type StaffMember } from "../lib/store";
import { rememberPin, verifyPinOffline } from "../lib/store/pin";
import { roleMessages } from "../nav/messages";
import { DEMO_STAFF, demoPin } from "../offline/demo/account";
import { Button, Dialog, List, ListRow, PinPad, SkeletonRows } from "../ui";
import { shellMessages } from "./messages";

type StaffSession = { token: string; member: StaffMember };

/** 共用端末の «だれ？»。名前を選んでから番号を打つ（番号だけで人を決めると、他人の番号が当たる） */
export function StaffGate() {
	const t = useT(shellMessages);
	const role = useT(roleMessages);
	const { store, isDemo, isSharedDevice, isAskingOperator, setOperator, closeStaffPicker } = useStore();
	const [member, setMember] = useState<StaffMember | null>(null);
	const [pin, setPin] = useState("");
	const [error, setError] = useState<string | null>(null);
	const roster = useQuery({
		queryKey: ["staff-roster", store.id],
		enabled: isAskingOperator && isSharedDevice,
		staleTime: 5 * 60_000,
		initialData: isDemo ? DEMO_STAFF : undefined,
		queryFn: ({ signal }) =>
			isDemo ? DEMO_STAFF : apiFetch<readonly StaffMember[]>(storePath(store.id, "/staff-roster"), { signal }),
	});
	useEffect(() => {
		if (isAskingOperator) return;
		setMember(null);
		setPin("");
		setError(null);
	}, [isAskingOperator]);

	const submit = async (chosen: StaffMember, value: string) => {
		const fail = (message: string) => {
			setError(message);
			setPin("");
		};
		if (isDemo) {
			if (value === demoPin(chosen)) setOperator(chosen, null);
			else fail(t("wrongPin"));
			return;
		}
		try {
			const session = await apiFetch<StaffSession>(storePath(store.id, "/staff-session"), {
				method: "POST",
				body: { staffId: chosen.id, pin: value },
			});
			await rememberPin(store.id, chosen, value);
			setOperator(session.member, session.token);
		} catch (failure) {
			const isUnreachable = isApiError(failure) && ["offline", "server", "timeout"].includes(failure.kind);
			if (!isUnreachable) {
				fail(t("wrongPin"));
				return;
			}
			// 切れている間も交代できるように、この端末で一度入った人だけは端末の中で確かめる
			const result = await verifyPinOffline(store.id, chosen, value);
			if (result === "ok") setOperator(chosen, null);
			else fail(result === "unknown" ? t("pinOffline") : t("wrongPin"));
		}
	};

	return (
		<Dialog
			isOpen={isAskingOperator}
			onClose={closeStaffPicker}
			title={member ? t("enterPin", { name: member.name }) : t("staffTitle")}
			footer={member && <Button onClick={() => setMember(null)}>{t("notMe")}</Button>}>
			{member ? (
				<div className="flex flex-col gap-3 pb-2">
					<PinPad
						label={t("enterPin", { name: member.name })}
						length={member.pinLength}
						value={pin}
						isInvalid={error !== null}
						onChange={(value) => {
							setPin(value);
							setError(null);
							if (value.length === member.pinLength) void submit(member, value);
						}}
					/>
					<p role="alert" className="min-h-5 text-center text-note font-semibold text-danger">
						{error}
					</p>
					{isDemo && <p className="text-center text-note text-ink-3">{t("pinDemo", { pin: demoPin(member) })}</p>}
				</div>
			) : (
				<>
					<p className="text-body text-ink-3">{t("staffBody")}</p>
					{roster.data ? (
						<List label={t("staffTitle")}>
							{roster.data.map((item) => (
								<ListRow
									key={item.id}
									title={item.name}
									description={role(item.role)}
									onClick={() => setMember(item)}
								/>
							))}
						</List>
					) : (
						<SkeletonRows count={3} />
					)}
				</>
			)}
		</Dialog>
	);
}

/** 上の帯に出す «いまだれか»。押すと交代できる */
export function OperatorButton() {
	const t = useT(shellMessages);
	const { isSharedDevice, operator, openStaffPicker } = useStore();
	if (!isSharedDevice) return null;
	return (
		<button
			type="button"
			data-testid="operator"
			onClick={openStaffPicker}
			className="flex min-h-tap max-w-44 shrink-0 items-center gap-1.5 rounded-m px-2 text-note font-semibold hover-fine:bg-surface-2">
			<UserRound aria-hidden className="size-5 shrink-0 text-ink-3" strokeWidth={1.75} />
			<span className="truncate max-md:sr-only">{operator?.name ?? t("nobody")}</span>
		</button>
	);
}
