import { useRef, useState, type FormEvent } from "react";
import type { InvitationSent } from "@shared/contracts/identity";
import { isEmailLike } from "@shared/domain/guestBooking";
import { useT } from "../../lib/i18n";
import { roleMessages } from "../../nav/messages";
import { Button, Field, FormStack, Input, Notice, RadioList, Sheet } from "../../ui";
import { useSend } from "./api";
import { InvitationLink } from "./InvitationLink";
import { orgMessages, roleSummaryMessages } from "./messages";
import { hasSameScope, NEW_ROLE, type GivenRole } from "./roles";
import { RolesField } from "./RolesField";

type Named = { id: string; name: string };

/**
 * 人を招く。会社の画面では役割と店を選び、店の画面（店長）ではその店のスタッフか閲覧だけを選ぶ。
 * 送り終わると、同じ面がリンクの面に替わる。
 */
export function InviteSheet({
	isOpen,
	onClose,
	base,
	timeZone,
	company,
}: {
	isOpen: boolean;
	onClose: () => void;
	/** 会社の API か店の API */
	base: string;
	timeZone: string;
	/** 会社の画面のとき。店の画面では渡さない */
	company?: { stores: readonly Named[]; groups: readonly Named[] };
}) {
	return isOpen ? <Form onClose={onClose} base={base} timeZone={timeZone} company={company} /> : null;
}

function Form({ onClose, base, timeZone, company }: Omit<Parameters<typeof InviteSheet>[0], "isOpen">) {
	const t = useT(orgMessages);
	const role = useT(roleMessages);
	const summary = useT(roleSummaryMessages);
	const { send, isBusy } = useSend();
	// 返事が届かずに押し直しても 1 通にする
	const id = useRef(crypto.randomUUID());
	const [name, setName] = useState("");
	const [email, setEmail] = useState("");
	const [roles, setRoles] = useState<GivenRole[]>([NEW_ROLE]);
	const [localRole, setLocalRole] = useState<"staff" | "viewer">("staff");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sent, setSent] = useState<InvitationSent | null>(null);

	const errors = {
		name: name.trim() === "" ? t("needName") : null,
		email: isEmailLike(email) ? null : t("needEmail"),
	};
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setHasTried(true);
		if (errors.name || errors.email || hasSameScope(roles)) return;
		setError(null);
		const person = { id: id.current, name: name.trim(), email: email.trim() };
		const result = await send<InvitationSent>(
			"POST",
			`${base}/invitations`,
			company ? { ...person, roles } : { ...person, role: localRole },
		);
		if (result.ok) setSent(result.data);
		else setError(result.error);
	};
	if (sent) {
		return (
			<Sheet
				isOpen
				onClose={onClose}
				title={t("linkTitle")}
				description={name}
				footer={
					<Button variant="primary" onClick={onClose}>
						{t("linkDone")}
					</Button>
				}>
				<InvitationLink sent={sent} email={email} timeZone={timeZone} />
			</Sheet>
		);
	}
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("inviteTitle")}
			footer={
				<Button variant="primary" type="submit" form="invite" isBusy={isBusy}>
					{t("inviteSend")}
				</Button>
			}>
			<form id="invite" noValidate onSubmit={(event) => void submit(event)}>
				<FormStack>
					{error && (
						<div role="alert">
							<Notice tone="danger">{error}</Notice>
						</div>
					)}
					<Field label={t("memberName")} hint={t("memberNameHint")} error={hasTried ? errors.name : null}>
						<Input value={name} maxLength={100} autoComplete="off" onChange={(event) => setName(event.target.value)} />
					</Field>
					<Field label={t("inviteEmail")} hint={t("inviteEmailHint")} error={hasTried ? errors.email : null}>
						<Input
							type="email"
							inputMode="email"
							autoComplete="off"
							value={email}
							maxLength={254}
							onChange={(event) => setEmail(event.target.value)}
						/>
					</Field>
					{company ? (
						<RolesField
							value={roles}
							onChange={setRoles}
							stores={company.stores}
							groups={company.groups}
							isShowingErrors={hasTried}
						/>
					) : (
						<RadioList
							label={t("role")}
							value={localRole}
							onChange={setLocalRole}
							options={(["staff", "viewer"] as const).map((item) => ({
								value: item,
								label: role(item),
								description: summary(item),
							}))}
						/>
					)}
				</FormStack>
			</form>
		</Sheet>
	);
}
