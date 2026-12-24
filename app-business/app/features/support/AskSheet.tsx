import { useRef, useState } from "react";
import type { CreateSupportThreadInput, SupportThreadDetail } from "@shared/contracts/alerts";
import { env } from "../../lib/env";
import { useT } from "../../lib/i18n";
import { readLastStore, useMe } from "../../lib/store";
import { Button, Field, FormStack, Input, Notice, Select, Sheet, showToast, Textarea } from "../../ui";
import { useSend } from "../org/api";
import { supportMessages } from "./messages";

const COMPANY = "company";

export function AskSheet({
	from,
	onClose,
	onSent,
}: {
	from: string | null;
	onClose: () => void;
	onSent: (id: string) => void;
}) {
	const t = useT(supportMessages);
	const me = useMe();
	const { send, isBusy } = useSend();
	const organizations = me.data?.organizations ?? [];
	const lastStore = me.data?.stores.find((store) => store.id === readLastStore());
	const [organizationId, setOrganizationId] = useState(lastStore?.organizationId ?? organizations[0]?.id ?? null);
	const stores = me.data?.stores.filter((store) => store.organizationId === organizationId) ?? [];
	const [storeId, setStoreId] = useState<string>(lastStore?.id ?? COMPANY);
	const [subject, setSubject] = useState("");
	const [body, setBody] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// 送り直しても 1 件になるように、開いた時に決めた id を使い続ける
	const id = useRef(crypto.randomUUID());
	const submit = async () => {
		setHasTried(true);
		setError(null);
		if (!organizationId || subject.trim() === "" || body.trim() === "") return;
		const input: CreateSupportThreadInput = {
			id: id.current,
			organizationId,
			storeId: stores.some((store) => store.id === storeId) ? storeId : null,
			subject: subject.trim(),
			body: body.trim(),
			screen: from,
			appVersion: `${env.version} (${env.commit.slice(0, 8)})`,
		};
		const result = await send<SupportThreadDetail>("POST", "/v1/business/me/support-threads", input);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("sent") });
		onSent(result.data.id);
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("ask")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void submit()}>
					{t("send")}
				</Button>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				{organizations.length > 1 && (
					<Field label={t("organization")}>
						<Select
							value={organizationId}
							onChange={(next) => {
								setOrganizationId(next);
								setStoreId(COMPANY);
							}}
							options={organizations.map((item) => ({ value: item.id, label: item.name }))}
						/>
					</Field>
				)}
				<Field label={t("store")}>
					<Select
						value={storeId}
						onChange={setStoreId}
						options={[
							{ value: COMPANY, label: t("noStore") },
							...stores.map((store) => ({ value: store.id, label: store.name })),
						]}
					/>
				</Field>
				<Field label={t("subject")} isRequired error={hasTried && subject.trim() === "" ? t("needSubject") : null}>
					<Input value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} />
				</Field>
				<Field
					label={t("body")}
					hint={t("bodyHint")}
					isRequired
					error={hasTried && body.trim() === "" ? t("needBody") : null}>
					<Textarea
						value={body}
						className="min-h-36"
						maxLength={5000}
						onChange={(event) => setBody(event.target.value)}
					/>
				</Field>
			</FormStack>
		</Sheet>
	);
}
