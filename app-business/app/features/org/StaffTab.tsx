import { ArrowDown, ArrowUp } from "lucide-react";
import { useRef, useState } from "react";
import { pinLengthOf, type MemberSummary, type StaffSummary } from "@shared/contracts/identity";
import { storePath } from "../../lib/api";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { roleMessages } from "../../nav/messages";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Field,
	FormStack,
	IconButton,
	Input,
	List,
	ListRow,
	Notice,
	RadioList,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
} from "../../ui";
import { useMembers, usePeopleQuery, useSend } from "./api";
import { roleSummaryMessages } from "./messages";
import { staffMessages } from "./staffMessages";

type StaffRole = "manager" | "staff" | "viewer";

/** 店の名簿。共用端末の 「担当者の選択」 に並ぶ人 */
export function StaffTab() {
	const t = useT(staffMessages);
	const role = useT(roleMessages);
	const locale = useLocale();
	const { store } = useStore();
	const path = storePath(store.id, "/staff");
	const staff = usePeopleQuery<StaffSummary[]>(path);
	const { send } = useSend();
	const [opened, setOpened] = useState<string | "new" | null>(null);
	const [order, setOrder] = useState<readonly string[] | null>(null);
	if (staff.isPending) return <SkeletonRows />;
	if (!staff.data) return <ErrorState error={staff.error} onRetry={() => void staff.refetch()} />;

	const active = staff.data.filter((person) => person.isActive);
	const left = staff.data.filter((person) => !person.isActive);
	const shown = order ? order.flatMap((id) => active.find((person) => person.id === id) ?? []) : active;
	const move = (index: number, by: -1 | 1) => {
		const next = shown.map((person) => person.id);
		[next[index], next[index + by]] = [next[index + by]!, next[index]!];
		setOrder(next);
	};
	const finishOrder = async () => {
		if (order && order.join() !== active.map((person) => person.id).join()) {
			const result = await send("PUT", storePath(store.id, "/staff-order"), { staffIds: order });
			if (!result.ok) {
				if (result.error) showToast({ message: result.error, tone: "failed" });
				return;
			}
			await staff.refetch();
			showToast({ message: t("saved") });
		}
		setOrder(null);
	};
	const bringBack = async (person: StaffSummary) => {
		const result = await send("POST", `${path}/${person.id}/return`);
		if (result.ok) showToast({ message: t("returnDone", { name: person.name }) });
		else if (result.error) showToast({ message: result.error, tone: "failed" });
	};
	const add = (
		<Button variant="primary" onClick={() => setOpened("new")}>
			{t("addStaff")}
		</Button>
	);
	const openedPerson = staff.data.find((person) => person.id === opened);
	return (
		<>
			{active.length === 0 ? (
				<EmptyState title={t("staffEmpty")} body={t("staffEmptyBody")} action={add} />
			) : (
				<Section>
					{order && <p className="text-note text-ink-3">{t("reorderHint")}</p>}
					<div className="flex flex-wrap items-center justify-between gap-2">
						{order ? <p className="text-note text-ink-3">{t("reorderHint")}</p> : add}
						{active.length > 1 && (
							<Button
								variant={order ? "primary" : "quiet"}
								onClick={() => (order ? void finishOrder() : setOrder(active.map((person) => person.id)))}>
								{t(order ? "reorderDone" : "reorder")}
							</Button>
						)}
					</div>
					<List label={t("tabStaff")}>
						{shown.map((person, index) => (
							<ListRow
								key={person.id}
								onClick={order ? undefined : () => setOpened(person.id)}
								title={
									<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
										{person.name}
										{person.isPinBlocked ? (
											<Badge tone="danger">{t("pinBlocked")}</Badge>
										) : (
											!person.hasPin && <Badge tone="warn">{t("pinNone")}</Badge>
										)}
									</span>
								}
								description={[role(person.role), person.memberId && t("linked")].filter(Boolean).join("・")}
								trailing={
									order && (
										<span className="flex">
											{index > 0 && (
												<IconButton label={t("moveUp", { name: person.name })} onClick={() => move(index, -1)}>
													<ArrowUp aria-hidden className="size-5" />
												</IconButton>
											)}
											{index < shown.length - 1 ? (
												<IconButton label={t("moveDown", { name: person.name })} onClick={() => move(index, 1)}>
													<ArrowDown aria-hidden className="size-5" />
												</IconButton>
											) : (
												<span className="size-tap" />
											)}
										</span>
									)
								}
							/>
						))}
					</List>
				</Section>
			)}
			{left.length > 0 && !order && (
				<Section title={t("leftSection")}>
					<List label={t("leftSection")}>
						{left.map((person) => (
							<ListRow
								key={person.id}
								title={<span className="font-normal text-ink-2">{person.name}</span>}
								description={
									person.leftOn ? t("leftOn", { date: formatDate(person.leftOn, locale) }) : role(person.role)
								}
								trailing={<Button onClick={() => void bringBack(person)}>{t("returnStaff")}</Button>}
							/>
						))}
					</List>
				</Section>
			)}
			{opened === "new" && <NewStaffSheet onClose={() => setOpened(null)} />}
			{openedPerson && <StaffSheet key={openedPerson.id} person={openedPerson} onClose={() => setOpened(null)} />}
		</>
	);
}

function RoleChoice({ value, onChange }: { value: StaffRole; onChange: (value: StaffRole) => void }) {
	const t = useT(staffMessages);
	const role = useT(roleMessages);
	const summary = useT(roleSummaryMessages);
	return (
		<div className="flex flex-col gap-1.5">
			<p className="text-body font-semibold">{t("role")}</p>
			<RadioList
				label={t("role")}
				value={value}
				onChange={onChange}
				options={(["staff", "manager", "viewer"] as const).map((item) => ({
					value: item,
					label: role(item),
					description: summary(item),
				}))}
			/>
		</div>
	);
}

function PinField({
	label,
	role,
	value,
	onChange,
	hint,
	error,
}: {
	label: string;
	role: StaffRole;
	value: string;
	onChange: (value: string) => void;
	hint?: string;
	error?: string | null;
}) {
	const t = useT(staffMessages);
	const length = pinLengthOf(role);
	return (
		<Field
			label={label}
			error={error}
			hint={[t(length === 6 ? "pinHintLong" : "pinHint"), hint].filter(Boolean).join(" ")}>
			<Input
				className="max-w-48"
				inputMode="numeric"
				// ブラウザに 「店の番号」 をこの人のパスワードとして覚えさせない
				autoComplete="off"
				maxLength={length}
				value={value}
				onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, length))}
			/>
		</Field>
	);
}

function NewStaffSheet({ onClose }: { onClose: () => void }) {
	const t = useT(staffMessages);
	const { store } = useStore();
	const { send, isBusy } = useSend();
	const id = useRef(crypto.randomUUID());
	const [name, setName] = useState("");
	const [role, setRole] = useState<StaffRole>("staff");
	const [pin, setPin] = useState("");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const isPinBad = pin !== "" && pin.length !== pinLengthOf(role);
	const save = async () => {
		setHasTried(true);
		if (name.trim() === "" || isPinBad) return;
		const result = await send("POST", storePath(store.id, "/staff"), {
			id: id.current,
			name: name.trim(),
			role,
			pin: pin || null,
		});
		if (!result.ok) return setError(result.error);
		showToast({ message: t("saved") });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("addStaff")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
			}>
			<FormStack>
				<Failure text={error} />
				<Field
					label={t("staffName")}
					hint={t("staffNameHint")}
					error={hasTried && name.trim() === "" ? t("needName") : null}>
					<Input value={name} maxLength={50} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
				<RoleChoice
					value={role}
					onChange={(next) => {
						setRole(next);
						setPin("");
					}}
				/>
				<PinField
					label={t("pin")}
					role={role}
					value={pin}
					onChange={setPin}
					hint={t("pinLater")}
					error={hasTried && isPinBad ? t("pinDigits", { n: pinLengthOf(role) }) : null}
				/>
			</FormStack>
		</Sheet>
	);
}

function StaffSheet({ person, onClose }: { person: StaffSummary; onClose: () => void }) {
	const t = useT(staffMessages);
	const { store, can } = useStore();
	const { send, isBusy } = useSend();
	const path = storePath(store.id, `/staff/${person.id}`);
	const [name, setName] = useState(person.name);
	const [role, setRole] = useState(person.role as StaffRole);
	const [memberId, setMemberId] = useState(person.memberId);
	const [pin, setPin] = useState("");
	const [isPinTried, setIsPinTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isLeaving, setIsLeaving] = useState(false);
	const isPinDropped = person.hasPin && pinLengthOf(role) !== pinLengthOf(person.role);

	const save = async () => {
		if (name.trim() === "") return;
		setError(null);
		if (name.trim() !== person.name || role !== person.role || memberId !== person.memberId) {
			const result = await send("PATCH", path, { name: name.trim(), role, memberId });
			if (!result.ok) return setError(result.error);
			showToast({ message: t("saved") });
		}
		onClose();
	};
	const savePin = async () => {
		setIsPinTried(true);
		if (pin.length !== pinLengthOf(person.role)) return;
		setError(null);
		const result = await send("PUT", `${path}/pin`, { pin });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("pinDone") });
		onClose();
	};
	const leave = async () => {
		const result = await send("POST", `${path}/leave`);
		setIsLeaving(false);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("leaveDone", { name: person.name }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={person.name}
			footer={
				<>
					<Button variant="quiet" className="mr-auto text-danger" onClick={() => setIsLeaving(true)}>
						{t("leave")}
					</Button>
					<Button variant="primary" isBusy={isBusy && !isLeaving} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<Failure text={error} />
				{person.isPinBlocked && <Notice tone="warn">{t("pinBlockedBody")}</Notice>}
				<Field label={t("staffName")} hint={t("staffNameHint")} error={name.trim() === "" ? t("needName") : null}>
					<Input value={name} maxLength={50} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
				<RoleChoice value={role} onChange={setRole} />
				{isPinDropped && <Notice tone="warn">{t("pinWillReset")}</Notice>}
				{can("member:read") && <LinkField value={memberId} onChange={setMemberId} />}
				{role === person.role && (
					<div className="flex flex-col gap-3 border-t border-line pt-5">
						<PinField
							label={t(person.hasPin ? "pinNew" : "pin")}
							role={role}
							value={pin}
							onChange={setPin}
							error={isPinTried && pin.length !== pinLengthOf(role) ? t("pinDigits", { n: pinLengthOf(role) }) : null}
						/>
						<div>
							<Button onClick={() => void savePin()}>{t(person.hasPin ? "pinReset" : "pinSet")}</Button>
						</div>
					</div>
				)}
			</FormStack>
			<ConfirmDialog
				isOpen={isLeaving}
				onClose={() => setIsLeaving(false)}
				onConfirm={() => void leave()}
				isBusy={isBusy}
				title={t("leaveTitle", { name: person.name })}
				body={t("leaveBody")}
				confirmLabel={t("leave")}
			/>
		</Sheet>
	);
}

/** 自分のログインも持っている人なら、つないでおく */
function LinkField({ value, onChange }: { value: string | null; onChange: (value: string | null) => void }) {
	const t = useT(staffMessages);
	const { store } = useStore();
	const members = useMembers(storePath(store.id));
	const people: readonly MemberSummary[] = members.data ?? [];
	if (people.length === 0) return null;
	return (
		<Field label={t("link")} hint={t("linkHint")}>
			<Select
				value={value ?? ""}
				onChange={(next) => onChange(next || null)}
				options={[
					{ value: "", label: t("linkNone") },
					...people.map((member) => ({ value: member.id, label: member.name })),
				]}
			/>
		</Field>
	);
}

export const Failure = ({ text }: { text: string | null }) =>
	text && (
		<div role="alert">
			<Notice tone="danger">{text}</Notice>
		</div>
	);
