import { useRef, useState } from "react";
import type { StoreGroupSummary } from "@shared/contracts/identity";
import { orgPath, useSend, useStoreGroups } from "../../../features/org/api";
import { orgMessages } from "../../../features/org/messages";
import { OrgPage, type Organization } from "../../../features/org/OrgPage";
import { useT } from "../../../lib/i18n";
import {
	Button,
	Checkbox,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Field,
	FormStack,
	Input,
	List,
	ListRow,
	Notice,
	Sheet,
	showToast,
	SkeletonRows,
} from "../../../ui";

export default function OrgGroupsScreen() {
	const t = useT(orgMessages);
	return (
		<OrgPage title={t("groupsTitle")} lead={t("groupsLead")} permission="store:create" width="form">
			{(organization) => <Groups organization={organization} />}
		</OrgPage>
	);
}

function Groups({ organization }: { organization: Organization }) {
	const t = useT(orgMessages);
	const groups = useStoreGroups(organization.id);
	const [opened, setOpened] = useState<StoreGroupSummary | "new" | null>(null);
	if (groups.isPending) return <SkeletonRows />;
	if (!groups.data) return <ErrorState error={groups.error} onRetry={() => void groups.refetch()} />;
	const nameOf = new Map(organization.stores.map((store) => [store.id, store.name]));
	const add = (
		<Button variant="primary" onClick={() => setOpened("new")}>
			{t("addGroup")}
		</Button>
	);
	return (
		<>
			{groups.data.length === 0 ? (
				<EmptyState title={t("groupsEmpty")} body={t("groupsEmptyBody")} action={add} />
			) : (
				<div className="flex flex-col gap-5">
					<List label={t("groupsTitle")}>
						{groups.data.map((group) => (
							<ListRow
								key={group.id}
								title={group.name}
								onClick={() => setOpened(group)}
								description={
									<span className="flex flex-col">
										<span>
											{group.storeIds.length === 0
												? t("groupEmptyStores")
												: group.storeIds.map((id) => nameOf.get(id) ?? t("unknownScope")).join("、")}
										</span>
										<span>
											{[
												group.memberCount > 0 && t("groupMembers", { n: group.memberCount }),
												group.sharesAvailability && t("groupSharesOn"),
											]
												.filter(Boolean)
												.join("・")}
										</span>
									</span>
								}
								trailing={
									<span className="text-body whitespace-nowrap">{t("groupCount", { n: group.storeIds.length })}</span>
								}
							/>
						))}
					</List>
					<div>{add}</div>
				</div>
			)}
			{opened && (
				<GroupSheet
					group={opened === "new" ? null : opened}
					organization={organization}
					onClose={() => setOpened(null)}
				/>
			)}
		</>
	);
}

function GroupSheet({
	group,
	organization,
	onClose,
}: {
	group: StoreGroupSummary | null;
	organization: Organization;
	onClose: () => void;
}) {
	const t = useT(orgMessages);
	const { send, isBusy } = useSend();
	const newId = useRef(crypto.randomUUID());
	const [name, setName] = useState(group?.name ?? "");
	const [storeIds, setStoreIds] = useState<readonly string[]>(group?.storeIds ?? []);
	const [shares, setShares] = useState(group?.sharesAvailability ?? false);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isDeleting, setIsDeleting] = useState(false);
	const path = orgPath(organization.id, "/store-groups");
	const save = async () => {
		setHasTried(true);
		if (name.trim() === "") return;
		const input = { name: name.trim(), storeIds, sharesAvailability: shares };
		const result = group
			? await send("PUT", `${path}/${group.id}`, input)
			: await send("POST", path, { ...input, id: newId.current });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("saved") });
		onClose();
	};
	const remove = async () => {
		const result = await send("DELETE", `${path}/${group!.id}`);
		setIsDeleting(false);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("deleteGroupDone") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={group?.name ?? t("addGroup")}
			footer={
				<>
					{group && (
						<Button variant="quiet" className="mr-auto text-danger!" onClick={() => setIsDeleting(true)}>
							{t("deleteGroup")}
						</Button>
					)}
					<Button variant="primary" isBusy={isBusy && !isDeleting} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Field
					label={t("groupName")}
					hint={t("groupNameHint")}
					error={hasTried && name.trim() === "" ? t("needName") : null}>
					<Input value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
				</Field>
				<div role="group" aria-label={t("groupStores")}>
					<p className="text-body font-semibold">{t("groupStores")}</p>
					{group && group.memberCount > 0 && (
						<p className="text-note text-ink-3">{t("groupAffects", { n: group.memberCount })}</p>
					)}
					<div className="mt-1 divide-y divide-line border-y border-line">
						{organization.stores.map((store) => (
							<Checkbox
								key={store.id}
								label={store.name}
								checked={storeIds.includes(store.id)}
								onChange={(isIn) =>
									setStoreIds(isIn ? [...storeIds, store.id] : storeIds.filter((id) => id !== store.id))
								}
							/>
						))}
					</div>
				</div>
				<Checkbox label={t("groupShares")} description={t("groupSharesHint")} checked={shares} onChange={setShares} />
			</FormStack>
			<ConfirmDialog
				isOpen={isDeleting}
				onClose={() => setIsDeleting(false)}
				onConfirm={() => void remove()}
				isBusy={isBusy}
				title={t("deleteGroupTitle", { name: group?.name ?? "" })}
				body={t("deleteGroupBody")}
				confirmLabel={t("deleteGroup")}
			/>
		</Sheet>
	);
}
