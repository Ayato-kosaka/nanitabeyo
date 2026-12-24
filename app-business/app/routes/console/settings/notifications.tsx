import { useState } from "react";
import type { AlertRecipient, AlertRuleSetting, AlertSettings } from "@shared/contracts/alerts";
import {
	alertEventHints,
	alertEventMessages,
	alertMessages,
	isKnownAlertEvent,
} from "../../../features/alerts/messages";
import { CodeDialog, RecipientSheet, type CodeRequest } from "../../../features/alerts/RecipientSheet";
import { usePeopleQuery, useSend } from "../../../features/org/api";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMinute } from "../../../lib/time";
import {
	Badge,
	Button,
	EmptyState,
	Field,
	List,
	ListRow,
	Notice,
	Page,
	Section,
	Select,
	showToast,
	Switch,
} from "../../../ui";

export default function NotificationSettingsScreen() {
	const t = useT(alertMessages);
	const { store } = useStore();
	const settings = usePeopleQuery<AlertSettings>(storePath(store.id, "/alert-settings"));
	return (
		<Page title={t("settingsTitle")} lead={t("settingsLead")} width="form" isDemo={settings.data?.isPractice}>
			<Loaded query={settings}>{(data) => <Settings storeId={store.id} settings={data} />}</Loaded>
		</Page>
	);
}

function Settings({ storeId, settings }: { storeId: string; settings: AlertSettings }) {
	const t = useT(alertMessages);
	const eventName = useT(alertEventMessages);
	const [editing, setEditing] = useState<AlertRecipient | "new" | null>(null);
	const [code, setCode] = useState<CodeRequest | null>(null);
	const { recipients, rules, unreachable } = settings;
	return (
		<>
			{settings.isPractice && (
				<div className="pb-5">
					<Notice tone="warn">{t("practice")}</Notice>
				</div>
			)}
			{unreachable.length > 0 && (
				<div role="status" className="pb-5">
					<Notice tone="danger" title={t("unreachable")}>
						<p>
							{unreachable
								.filter(isKnownAlertEvent)
								.map((event) => eventName(event))
								.join("、")}
						</p>
						<p>{t("unreachableBody")}</p>
					</Notice>
				</div>
			)}
			<Section
				title={t("recipients")}
				description={t("recipientsHint")}
				aside={<Button onClick={() => setEditing("new")}>{t("addRecipient")}</Button>}>
				{recipients.length === 0 ? (
					<EmptyState title={t("noRecipients")} body={t("noRecipientsBody")} />
				) : (
					<List label={t("recipients")}>
						{recipients.map((recipient) => (
							<ListRow
								key={recipient.id}
								onClick={recipient.isCompanyWide ? undefined : () => setEditing(recipient)}
								title={
									<span className="flex flex-wrap items-center gap-2">
										<span className="break-all">{recipient.email}</span>
										{recipient.isStopped ? (
											<Badge tone="danger">{t("stopped")}</Badge>
										) : (
											!recipient.isVerified && <Badge tone="warn">{t("unverified")}</Badge>
										)}
										{recipient.isCompanyWide && <Badge>{t("companyWide")}</Badge>}
									</span>
								}
								description={[
									recipient.memberName && t("memberOf", { name: recipient.memberName }),
									recipient.events.length === 0
										? t("allEvents")
										: recipient.events.length <= 2 && recipient.events.every(isKnownAlertEvent)
											? recipient.events.map((event) => eventName(event)).join("、")
											: t("someEvents", { n: recipient.events.length }),
								]
									.filter(Boolean)
									.join("・")}
							/>
						))}
					</List>
				)}
			</Section>
			{(["reservation", "operation"] as const).map((group) => (
				<Section key={group} title={t(group === "reservation" ? "groupReservation" : "groupOperation")}>
					<div className="divide-y divide-line border-y border-line">
						{rules
							.filter((rule) => rule.group === group && isKnownAlertEvent(rule.event))
							.map((rule) => (
								<Rule key={rule.event} storeId={storeId} rule={rule} defaultDailyMinute={settings.defaultDailyMinute} />
							))}
					</div>
				</Section>
			))}
			{editing && (
				<RecipientSheet
					storeId={storeId}
					recipient={editing === "new" ? null : editing}
					onClose={() => setEditing(null)}
					onAdded={setCode}
				/>
			)}
			{code && <CodeDialog storeId={storeId} request={code} onClose={() => setCode(null)} />}
		</>
	);
}

const DEFAULT = "default";
const MINUTES = Array.from({ length: 48 }, (_, index) => index * 30);

function Rule({
	storeId,
	rule,
	defaultDailyMinute,
}: {
	storeId: string;
	rule: AlertRuleSetting;
	defaultDailyMinute: number;
}) {
	const t = useT(alertMessages);
	const eventName = useT(alertEventMessages);
	const hints = useT(alertEventHints);
	const { send, isBusy } = useSend();
	const save = async (input: { sendsEmail: boolean; sendAtMinute: number | null }) => {
		const result = await send("PUT", storePath(storeId, `/alert-settings/rules/${rule.event}`), input);
		if (result.ok) showToast({ message: t("saved") });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const hint = isHinted(rule.event) ? hints(rule.event) : undefined;
	if (rule.isFixed) {
		return (
			<div className="flex min-h-tap items-center justify-between gap-4 py-2.5">
				<span className="flex flex-col">
					<span className="text-body font-semibold">{eventName(rule.event)}</span>
					{hint && <span className="text-note text-ink-3">{hint}</span>}
				</span>
				<Badge>{t("fixed")}</Badge>
			</div>
		);
	}
	const minutes = [...new Set([...MINUTES, ...(rule.sendAtMinute === null ? [] : [rule.sendAtMinute])])];
	return (
		<div className="py-0.5">
			<Switch
				label={eventName(rule.event)}
				description={hint}
				checked={rule.sendsEmail}
				onChange={(sendsEmail) => !isBusy && void save({ sendsEmail, sendAtMinute: rule.sendAtMinute })}
			/>
			{rule.isTimed && rule.sendsEmail && (
				<Field label={t("sendAt")} className="max-w-72 pb-3">
					<Select
						value={rule.sendAtMinute === null ? DEFAULT : String(rule.sendAtMinute)}
						disabled={isBusy}
						onChange={(value) =>
							void save({ sendsEmail: true, sendAtMinute: value === DEFAULT ? null : Number(value) })
						}
						options={[
							{ value: DEFAULT, label: t("sendAtDefault", { time: formatMinute(defaultDailyMinute) }) },
							...minutes
								.sort((a, b) => a - b)
								.map((minute) => ({ value: String(minute), label: formatMinute(minute) })),
						]}
					/>
				</Field>
			)}
		</div>
	);
}

const isHinted = (event: string): event is keyof typeof alertEventHints.ja => event in alertEventHints.ja;
