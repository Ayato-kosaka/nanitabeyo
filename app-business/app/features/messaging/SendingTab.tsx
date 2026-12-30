import type { MessageSettings, MessageSettingsInput } from "@shared/contracts/messaging";
import { isEmailLike } from "@shared/domain/guestBooking";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Field, FormStack, Input, SaveBar, Section, Select, showToast, Switch } from "../../ui";
import { useSend } from "../guests/request";
import { messagingMessages } from "./messages";

const HOURS = [2, 3, 6, 12, 24, 48, 72] as const;

/** 前日の確認を送るか・いつ送るか・返信先 */
export function SendingTab({ settings }: { settings: MessageSettings }) {
	const t = useT(messagingMessages);
	const { send, isBusy } = useSend("messages");
	const saved = {
		remindEnabled: settings.remindEnabled,
		remindHoursBefore: settings.remindHoursBefore,
		replyToEmail: settings.replyToEmail ?? "",
	};
	const [draft, setDraft] = useState(saved);
	const [isTried, setIsTried] = useState(false);
	const isDirty = JSON.stringify(draft) !== JSON.stringify(saved);
	const email = draft.replyToEmail.trim();
	const error = email !== "" && !isEmailLike(email) ? t("replyToBad") : null;
	const label = (hours: number) =>
		hours < 24
			? t("remindBefore", { n: hours })
			: hours === 24
				? t("remindDay")
				: hours % 24 === 0
					? t("remindDays", { n: hours / 24 })
					: t("remindBefore", { n: hours });
	const save = async () => {
		setIsTried(true);
		if (error) return;
		const input: MessageSettingsInput = { ...draft, replyToEmail: email || null };
		const sent = await send("PATCH", "/messages/settings", input);
		if (sent.ok) {
			setDraft({ ...draft, replyToEmail: email.toLowerCase() });
			showToast({ message: t("settingsSaved") });
		}
	};
	const hours = [...new Set([...HOURS, saved.remindHoursBefore])].sort((a, b) => a - b);
	return (
		<div>
			<Section>
				<FormStack>
					<Switch
						label={t("remind")}
						description={t("remindHint")}
						checked={draft.remindEnabled}
						onChange={(remindEnabled) => setDraft({ ...draft, remindEnabled })}
					/>
					{draft.remindEnabled && (
						<Field label={t("remindWhen")} hint={t("remindNote")} className="max-w-72">
							<Select
								value={String(draft.remindHoursBefore)}
								onChange={(next) => setDraft({ ...draft, remindHoursBefore: Number(next) })}
								options={hours.map((value) => ({ value: String(value), label: label(value) }))}
							/>
						</Field>
					)}
					<Field label={t("replyTo")} hint={t("replyToHint")} error={isTried ? error : null}>
						<Input
							type="email"
							inputMode="email"
							autoComplete="off"
							value={draft.replyToEmail}
							onChange={(event) => setDraft({ ...draft, replyToEmail: event.target.value })}
						/>
					</Field>
				</FormStack>
			</Section>
			<SaveBar
				isDirty={isDirty}
				isSaving={isBusy}
				errorCount={isTried && error ? 1 : 0}
				onSave={() => void save()}
				onDiscard={() => setDraft(saved)}
			/>
		</div>
	);
}
