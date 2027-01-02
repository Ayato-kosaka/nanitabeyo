import { UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { apiFetch, storePath } from "../lib/api";
import { useT } from "../lib/i18n";
import { useStore, type StaffMember, type StaffSessionResult } from "../lib/store";
import { rememberPin, verifyPinOffline } from "../lib/store/pin";
import { roleMessages } from "../nav/messages";
import { demoPin } from "../offline/demo/account";
import { Button, Dialog, List, ListRow, SkeletonRows } from "../ui";
import { shellMessages } from "./messages";
import { isUnreachable, pinFailure, PinForm, useRoster } from "./pin";

/** 共用端末の «だれ？»。名前を選んでから番号を打つ（番号だけで人を決めると、他人の番号が当たる） */
export function StaffGate() {
	const t = useT(shellMessages);
	const role = useT(roleMessages);
	const { store, isDemo, isSharedDevice, isAskingOperator, setOperator, closeStaffPicker } = useStore();
	const [member, setMember] = useState<StaffMember | null>(null);
	const [pin, setPin] = useState("");
	const [error, setError] = useState<string | null>(null);
	const roster = useRoster(isAskingOperator && isSharedDevice);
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
			const session = await apiFetch<StaffSessionResult>(storePath(store.id, "/staff-session"), {
				method: "POST",
				body: { staffId: chosen.id, pin: value },
			});
			await rememberPin(store.id, chosen, value);
			setOperator(session.member, session.token);
		} catch (failure) {
			if (!isUnreachable(failure)) {
				const { key, n } = pinFailure(failure);
				fail(t(key, { n }));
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
				<PinForm
					label={t("enterPin", { name: member.name })}
					member={member}
					pin={pin}
					error={error}
					onChange={(value) => {
						setPin(value);
						setError(null);
						if (value.length === member.pinLength) void submit(member, value);
					}}
				/>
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
			// 1024px 未満では名前を表示せず、アイコンだけになる（#2367）。その場合も、押す範囲の幅を 44px 以上にする
			className="flex min-h-tap max-w-44 min-w-tap shrink-0 items-center gap-1.5 rounded-m px-2 text-note font-semibold hover-fine:bg-surface-2 max-xl:max-w-28 max-lg:justify-center">
			<UserRound aria-hidden className="size-5 shrink-0 text-ink-3" strokeWidth={1.75} />
			<span className="truncate max-lg:sr-only">{operator?.name ?? t("nobody")}</span>
		</button>
	);
}
