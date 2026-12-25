import type { OrganizationProfile } from "@shared/contracts/company";
import { AgreementsSection } from "../../../features/org/AgreementsSection";
import { orgPath, usePeopleQuery } from "../../../features/org/api";
import { companyMessages } from "../../../features/org/companyMessages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { ProfileForm } from "../../../features/org/ProfileForm";
import { RetentionSection } from "../../../features/org/RetentionSection";
import { timeZoneOf, useWhen } from "../../../features/org/when";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { useT } from "../../../lib/i18n";
import { LinkButton, Section } from "../../../ui";

export default function OrgProfileScreen() {
	const t = useT(companyMessages);
	return (
		<OrgPage title={t("profileTitle")} lead={t("profileLead")} permission="billing:read" width="form">
			{(organization) => <Profile organization={organization} />}
		</OrgPage>
	);
}

function Profile({ organization: { id, stores, can } }: { organization: Organization }) {
	const t = useT(companyMessages);
	const when = useWhen(timeZoneOf(stores));
	const profile = usePeopleQuery<OrganizationProfile>(orgPath(id, "/profile"));
	const canEdit = can("organization:write");
	return (
		<Loaded query={profile}>
			{(data) => (
				<>
					<ProfileForm organizationId={id} profile={data} canEdit={canEdit} refetch={() => profile.refetch()} />
					<RetentionSection organizationId={id} months={data.guestRetentionMonths} canEdit={canEdit} />
					<AgreementsSection
						organizationId={id}
						agreements={data.agreements}
						canSign={can("agreement:sign")}
						when={when}
					/>
					{can("store:close") && (
						<Section title={t("leaveTitle")} description={t("leaveLead")}>
							<div>
								<LinkButton to="/app/org/leave">{t("leaveOpen")}</LinkButton>
							</div>
						</Section>
					)}
				</>
			)}
		</Loaded>
	);
}
