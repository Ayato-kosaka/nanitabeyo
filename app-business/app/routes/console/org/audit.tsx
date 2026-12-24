import { orgPath } from "../../../features/org/api";
import { AuditLog } from "../../../features/org/AuditLog";
import { auditMessages } from "../../../features/org/auditMessages";
import { OrgPage } from "../../../features/org/OrgPage";
import { timeZoneOf } from "../../../features/org/when";
import { useT } from "../../../lib/i18n";

export default function OrgAuditScreen() {
	const t = useT(auditMessages);
	return (
		<OrgPage title={t("title")} lead={t("lead")} permission="audit:read">
			{({ id, stores }) => <AuditLog base={orgPath(id)} timeZone={timeZoneOf(stores)} stores={stores} />}
		</OrgPage>
	);
}
