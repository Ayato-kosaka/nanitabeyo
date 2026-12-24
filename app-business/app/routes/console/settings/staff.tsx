import { useSearchParams } from "react-router";
import { AuditLog } from "../../../features/org/AuditLog";
import { DevicesTab } from "../../../features/org/DevicesTab";
import { LoginsTab } from "../../../features/org/LoginsTab";
import { staffMessages } from "../../../features/org/staffMessages";
import { StaffTab } from "../../../features/org/StaffTab";
import { storePath } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Page, Tabs } from "../../../ui";

const TABS = ["staff", "devices", "logins", "log"] as const;
type Tab = (typeof TABS)[number];

/** 店の人と端末。どのタブを見ていたかは URL に残す（«端末の登録コード» の案内から直に開ける） */
export default function StaffScreen() {
	const t = useT(staffMessages);
	const { store, can } = useStore();
	const [params, setParams] = useSearchParams();
	const items = [
		{ value: "staff" as const, label: t("tabStaff") },
		...(can("device:write") ? [{ value: "devices" as const, label: t("tabDevices") }] : []),
		...(can("member:read") ? [{ value: "logins" as const, label: t("tabLogins") }] : []),
		...(can("audit:read") ? [{ value: "log" as const, label: t("tabLog") }] : []),
	];
	const asked = params.get("tab");
	const tab: Tab = items.find((item) => item.value === asked)?.value ?? "staff";
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			backTo={{ to: `/app/${store.id}/settings`, label: t("back") }}
			width={tab === "log" ? undefined : "form"}>
			<Tabs
				label={t("title")}
				items={items}
				value={tab}
				onChange={(next) => setParams(next === "staff" ? {} : { tab: next }, { replace: true })}>
				{tab === "staff" && <StaffTab />}
				{tab === "devices" && <DevicesTab />}
				{tab === "logins" && <LoginsTab />}
				{tab === "log" && <AuditLog base={storePath(store.id)} timeZone={store.timeZone} />}
			</Tabs>
		</Page>
	);
}
