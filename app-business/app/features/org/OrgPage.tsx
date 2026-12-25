import type { ReactNode } from "react";
import type { Me } from "@shared/contracts/identity";
import type { BusinessPermission } from "@shared/domain/permissions";
import { createExternalStore, useExternalStore } from "../../lib/externalStore";
import { useT } from "../../lib/i18n";
import { useMe } from "../../lib/store";
import { Page, Select } from "../../ui";
import { LineDown } from "./LineDown";
import { orgMessages } from "./messages";

export type Organization = Me["organizations"][number] & {
	stores: Me["stores"];
	can: (permission: BusinessPermission) => boolean;
};

const chosen = createExternalStore<string | null>(null);

/**
 * 会社の画面の 1 枚。会社が 2 つ以上ある人は、題の下でどの会社かを選ぶ。
 * 並ぶのは 「この画面を開ける会社」 だけ（権限の無い会社を選ばせて断らない）。
 */
export function OrgPage({
	title,
	lead,
	permission,
	width,
	actions,
	children,
}: {
	title: string;
	lead?: ReactNode;
	permission: BusinessPermission;
	width?: "form" | "wide";
	actions?: (organization: Organization) => ReactNode;
	children: (organization: Organization) => ReactNode;
}) {
	const t = useT(orgMessages);
	const me = useMe();
	const chosenId = useExternalStore(chosen);
	const organizations = (me.data?.organizations ?? []).filter((item) => item.permissions.includes(permission));
	const current = organizations.find((item) => item.id === chosenId) ?? organizations[0];
	if (!me.data || !current) return null;
	const organization: Organization = {
		...current,
		stores: me.data.stores.filter((store) => store.organizationId === current.id),
		can: (item) => current.permissions.includes(item),
	};
	return (
		<Page
			title={title}
			lead={lead}
			width={width}
			actions={actions?.(organization)}
			toolbar={
				organizations.length > 1 && (
					<Select
						look="filter"
						aria-label={t("chooseOrg")}
						className="max-w-80 pb-3"
						value={current.id}
						onChange={chosen.set}
						options={organizations.map((item) => ({ value: item.id, label: item.name }))}
					/>
				)
			}>
			{/* 会社を替えたら、開いていた窓と打ちかけの入力を持ち越さない */}
			<div key={current.id} className="flex min-w-0 flex-col gap-5">
				<LineDown />
				{children(organization)}
			</div>
		</Page>
	);
}
