import type { AnnouncementAudience, OrganizationHit } from "@shared/contracts/ops";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { apiFetch } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import {
	Button,
	Checkbox,
	Combobox,
	ConfirmDialog,
	Field,
	FormStack,
	IconButton,
	RadioList,
	showToast,
	Textarea,
	TextInput,
	useDebounced,
} from "../../../ui";
import { useSettingsSend } from "../api";
import { FormError } from "../SettingsPage";
import { announcementMessages } from "./reviewMessages";

type Target = Pick<OrganizationHit, "id" | "name">;
const PATH = "/v1/admin/announcements";

/** お知らせの作成。取り消せないため、届く会社と人の数を確かめてから送信する */
export function AnnouncementForm() {
	const t = useT(announcementMessages);
	const { sendTo, isBusy } = useSettingsSend();
	// 送信が途中で切れて送り直しても、同じお知らせを 2 件にしない
	const [id, setId] = useState(() => crypto.randomUUID());
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [scope, setScope] = useState<"all" | "some">("all");
	const [targets, setTargets] = useState<readonly Target[]>([]);
	const [sendsEmail, setSendsEmail] = useState(false);
	const [audience, setAudience] = useState<AnnouncementAudience | null>(null);
	const [isChecked, setIsChecked] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const missing = {
		title: isChecked && !title.trim() ? t("needTitle") : undefined,
		body: isChecked && !body.trim() ? t("needBody") : undefined,
		targets: isChecked && scope === "some" && targets.length === 0 ? t("noOrganization") : undefined,
	};
	const organizationIds = scope === "all" ? null : targets.map((target) => target.id);
	const check = async () => {
		setError(null);
		setIsChecked(true);
		if (!title.trim() || !body.trim() || (scope === "some" && targets.length === 0)) return;
		const result = await sendTo<AnnouncementAudience>(
			"POST",
			`${PATH}/audience`,
			{ organizationIds },
			{ isReadOnly: true },
		);
		if (!result.ok) setError(result.code === "NOT_FOUND" ? t("adminOnly") : result.error);
		else if (result.data.people === 0) setError(t("nobody"));
		else setAudience(result.data);
	};
	const send = async () => {
		const result = await sendTo("POST", PATH, { id, title, body, organizationIds, sendsEmail });
		setAudience(null);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("sent") });
		setId(crypto.randomUUID());
		setTitle("");
		setBody("");
		setTargets([]);
		setScope("all");
		setSendsEmail(false);
		setIsChecked(false);
	};
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				void check();
			}}>
			<FormError text={error} />
			<FormStack>
				<Field label={t("name")} error={missing.title}>
					<TextInput value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} />
				</Field>
				<Field label={t("body")} hint={t("bodyHint")} error={missing.body}>
					<Textarea rows={6} value={body} maxLength={1000} onChange={(event) => setBody(event.target.value)} />
				</Field>
				<RadioList
					label={t("audience")}
					value={scope}
					onChange={setScope}
					options={[
						{ value: "all", label: t("audienceAll") },
						{ value: "some", label: t("audienceSome") },
					]}
				/>
				{scope === "some" && <Targets targets={targets} onChange={setTargets} error={missing.targets} />}
				<Checkbox label={t("email")} description={t("emailHint")} checked={sendsEmail} onChange={setSendsEmail} />
				<Button type="submit" variant="primary" isBusy={isBusy} className="self-start">
					{t("check")}
				</Button>
			</FormStack>
			<ConfirmDialog
				isOpen={audience !== null}
				onClose={() => setAudience(null)}
				onConfirm={() => void send()}
				title={t("confirmTitle")}
				body={
					<>
						<p>{audience && t("confirmBody", { ...audience, title: title.trim() })}</p>
						{sendsEmail && <p>{t("confirmEmail")}</p>}
					</>
				}
				confirmLabel={t("send")}
				isDanger={false}
				isBusy={isBusy}
			/>
		</form>
	);
}

function Targets({
	targets,
	onChange,
	error,
}: {
	targets: readonly Target[];
	onChange: (targets: readonly Target[]) => void;
	error?: string;
}) {
	const t = useT(announcementMessages);
	const [text, setText] = useState("");
	const query = useDebounced(text.trim(), 300);
	const found = useQuery({
		queryKey: ["store-settings", "ops", "organizations", query],
		enabled: query !== "",
		networkMode: "always",
		queryFn: ({ signal }) => apiFetch<OrganizationHit[]>(`${PATH}/organizations`, { query: { q: query }, signal }),
	});
	const chosen = new Set(targets.map((target) => target.id));
	const items = (found.data ?? []).filter((item) => !chosen.has(item.id));
	return (
		<div className="flex flex-col gap-3">
			<Field
				label={t("search")}
				error={error}
				hint={query && found.data && items.length === 0 ? t("searchNone") : undefined}>
				<Combobox
					text={text}
					onTextChange={setText}
					inputMode="search"
					isLoading={found.isFetching}
					items={items.map((item) => ({ value: item.id, label: item.name, description: item.storeNames.join("、") }))}
					onSelect={(item) => {
						onChange([...targets, { id: item.value, name: item.label }]);
						setText("");
					}}
				/>
			</Field>
			{targets.length > 0 && (
				<ul className="divide-y divide-line border-y border-line">
					{targets.map((target) => (
						<li key={target.id} className="flex min-h-tap items-center justify-between gap-2 pl-3">
							<span className="text-body font-semibold [overflow-wrap:anywhere]">{target.name}</span>
							<IconButton
								label={t("remove", { name: target.name })}
								onClick={() => onChange(targets.filter((item) => item.id !== target.id))}>
								<X aria-hidden className="size-5" />
							</IconButton>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
