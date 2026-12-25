import { useState } from "react";
import {
	DEVICE_END_REASONS,
	type DeviceCode,
	type DeviceEndReason,
	type DeviceSummary,
} from "@shared/contracts/identity";
import { storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import {
	Badge,
	Button,
	ConfirmDialog,
	EmptyState,
	ErrorState,
	Facts,
	Field,
	FormStack,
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
import { usePeopleQuery, useSend } from "./api";
import { deviceReasonMessages } from "./messages";
import { Failure } from "./StaffTab";
import { staffMessages } from "./staffMessages";
import { useWhen } from "./when";

type MaxRole = "manager" | "staff" | "viewer";
/** 端末は 60 秒ごとに状態を送ってくる。3 回続けて届かなければ未接続とみなす */
const ONLINE_MS = 3 * 60_000;
const isOnline = (device: DeviceSummary) =>
	device.lastSeenAt !== null && Date.now() - Date.parse(device.lastSeenAt) < ONLINE_MS;

export function DevicesTab() {
	const t = useT(staffMessages);
	const { store } = useStore();
	const when = useWhen(store.timeZone);
	const [isAdding, setIsAdding] = useState(false);
	const [openedId, setOpenedId] = useState<string | null>(null);
	// コードを出している間は、登録が済んだことにすぐ気づけるように短い間隔で見る
	const devices = usePeopleQuery<DeviceSummary[]>(storePath(store.id, "/devices"), {
		refetchMs: isAdding ? 4_000 : 60_000,
	});
	if (devices.isPending) return <SkeletonRows />;
	if (!devices.data) return <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />;
	const active = devices.data.filter((device) => device.status === "active");
	const opened = active.find((device) => device.id === openedId);
	const add = (
		<Button variant="primary" onClick={() => setIsAdding(true)}>
			{t("addDevice")}
		</Button>
	);
	const maxText = { manager: t("maxManager"), staff: t("maxStaff"), viewer: t("maxViewer") } as const;
	return (
		<>
			{active.length === 0 ? (
				<EmptyState title={t("devicesEmpty")} body={t("devicesEmptyBody")} action={add} />
			) : (
				<Section>
					<div>{add}</div>
					<List label={t("tabDevices")}>
						{active.map((device) => (
							<ListRow
								key={device.id}
								onClick={() => setOpenedId(device.id)}
								title={
									<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
										{device.name}
										{device.pendingCount > 0 && <Badge tone="warn">{t("pending", { n: device.pendingCount })}</Badge>}
									</span>
								}
								description={[
									isOnline(device)
										? t("online")
										: device.lastSeenAt
											? t("seenAt", { time: when.dateTime(device.lastSeenAt) })
											: t("neverSeen"),
									maxText[device.maxRole as MaxRole],
								].join("・")}
							/>
						))}
					</List>
				</Section>
			)}
			{isAdding && <NewDeviceSheet known={active} onClose={() => setIsAdding(false)} />}
			{opened && <DeviceSheet key={opened.id} device={opened} onClose={() => setOpenedId(null)} />}
		</>
	);
}

function MaxRoleChoice({ value, onChange }: { value: MaxRole; onChange: (value: MaxRole) => void }) {
	const t = useT(staffMessages);
	return (
		<div className="flex flex-col gap-1.5">
			<p className="text-body font-semibold">{t("maxRole")}</p>
			<RadioList
				label={t("maxRole")}
				value={value}
				onChange={onChange}
				options={[
					{ value: "manager", label: t("maxManager"), description: t("maxManagerHint") },
					{ value: "staff", label: t("maxStaff"), description: t("maxStaffHint") },
					{ value: "viewer", label: t("maxViewer"), description: t("maxViewerHint") },
				]}
			/>
		</div>
	);
}

/** 名前と権限の上限を決める → コードを発行する → 端末で入力されると、登録完了の表示に替わる */
function NewDeviceSheet({ known, onClose }: { known: readonly DeviceSummary[]; onClose: () => void }) {
	const t = useT(staffMessages);
	const { store } = useStore();
	const when = useWhen(store.timeZone);
	const { send, isBusy } = useSend();
	const [before] = useState(() => new Set(known.map((device) => device.id)));
	const [name, setName] = useState("");
	const [maxRole, setMaxRole] = useState<MaxRole>("manager");
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [issued, setIssued] = useState<DeviceCode | null>(null);
	const registered = issued && known.find((device) => !before.has(device.id) && device.name === name.trim());
	const isExpired = issued !== null && Date.parse(issued.expiresAt) < Date.now();

	const issue = async () => {
		setHasTried(true);
		if (name.trim() === "") return;
		setError(null);
		const result = await send<DeviceCode>("POST", storePath(store.id, "/device-codes"), {
			name: name.trim(),
			maxRole,
		});
		if (result.ok) setIssued(result.data);
		else setError(result.error);
	};
	const close = (
		<Button variant="primary" onClick={onClose}>
			{t("done")}
		</Button>
	);
	if (registered) {
		return (
			<Sheet isOpen onClose={onClose} title={t("codeUsed", { name: registered.name })} footer={close}>
				<Facts items={[{ label: t("maxRole"), value: t(MAX_KEYS[maxRole]) }]} />
			</Sheet>
		);
	}
	if (issued) {
		return (
			<Sheet
				isOpen
				onClose={onClose}
				title={t("codeTitle")}
				description={name}
				footer={
					<Button isBusy={isBusy} onClick={() => void issue()}>
						{t("codeAgain")}
					</Button>
				}>
				<div className="flex flex-col gap-5">
					<Failure text={error} />
					<div className="flex flex-col items-center gap-1.5 rounded-m border border-line-strong py-6">
						<p className="text-[40px] leading-tight font-bold tracking-[0.08em] tabular-nums select-all">
							{issued.code}
						</p>
						<p className="text-note text-ink-3">
							{isExpired ? t("codeExpired") : t("codeUntil", { time: when.clock(issued.expiresAt) })}
						</p>
					</div>
					<ol className="flex list-decimal flex-col gap-2 pl-6 text-body">
						<li>{t("codeStep1")}</li>
						<li>{t("codeStep2")}</li>
						<li>{t("codeStep3")}</li>
					</ol>
					<p role="status" className="text-note text-ink-3">
						{t("codeWaiting")}
					</p>
				</div>
			</Sheet>
		);
	}
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("addDevice")}
			footer={
				<Button variant="primary" isBusy={isBusy} onClick={() => void issue()}>
					{t("issue")}
				</Button>
			}>
			<FormStack>
				<Failure text={error} />
				<Field
					label={t("deviceName")}
					hint={t("deviceNameHint")}
					error={hasTried && name.trim() === "" ? t("needName") : null}>
					<Input value={name} maxLength={50} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
				<MaxRoleChoice value={maxRole} onChange={setMaxRole} />
			</FormStack>
		</Sheet>
	);
}
const MAX_KEYS = { manager: "maxManager", staff: "maxStaff", viewer: "maxViewer" } as const;

function DeviceSheet({ device, onClose }: { device: DeviceSummary; onClose: () => void }) {
	const t = useT(staffMessages);
	const reasonText = useT(deviceReasonMessages);
	const { store } = useStore();
	const when = useWhen(store.timeZone);
	const { send, isBusy } = useSend();
	const path = storePath(store.id, `/devices/${device.id}`);
	const [name, setName] = useState(device.name);
	const [maxRole, setMaxRole] = useState(device.maxRole as MaxRole);
	const [error, setError] = useState<string | null>(null);
	const [isRevoking, setIsRevoking] = useState(false);
	const [reason, setReason] = useState<DeviceEndReason>("lost");
	const save = async () => {
		if (name.trim() === "") return;
		if (name.trim() !== device.name || maxRole !== device.maxRole) {
			const result = await send("PATCH", path, { name: name.trim(), maxRole });
			if (!result.ok) return setError(result.error);
			showToast({ message: t("saved") });
		}
		onClose();
	};
	const revoke = async () => {
		const result = await send("DELETE", `${path}?reason=${reason}`);
		setIsRevoking(false);
		if (!result.ok) return setError(result.error);
		showToast({ message: t("revokeDone", { name: device.name }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={device.name}
			footer={
				<>
					<Button variant="quiet" className="mr-auto text-danger!" onClick={() => setIsRevoking(true)}>
						{t("revoke")}
					</Button>
					<Button variant="primary" isBusy={isBusy && !isRevoking} onClick={() => void save()}>
						{t("save")}
					</Button>
				</>
			}>
			<FormStack>
				<Failure text={error} />
				<Facts
					items={[
						{
							label: t("lastSeen"),
							value: device.lastSeenAt
								? isOnline(device)
									? t("online")
									: when.dateTime(device.lastSeenAt)
								: t("neverSeen"),
						},
						{ label: t("registeredOn"), value: when.date(device.createdAt) },
						...(device.pendingCount > 0
							? [{ label: "", value: <Badge tone="warn">{t("pending", { n: device.pendingCount })}</Badge> }]
							: []),
					]}
				/>
				<Field label={t("deviceName")} hint={t("deviceNameHint")} error={name.trim() === "" ? t("needName") : null}>
					<Input value={name} maxLength={50} autoComplete="off" onChange={(event) => setName(event.target.value)} />
				</Field>
				<MaxRoleChoice value={maxRole} onChange={setMaxRole} />
			</FormStack>
			<ConfirmDialog
				isOpen={isRevoking}
				onClose={() => setIsRevoking(false)}
				onConfirm={() => void revoke()}
				isBusy={isBusy}
				title={t("revokeTitle", { name: device.name })}
				confirmLabel={t("revoke")}
				body={
					<div className="flex flex-col gap-4">
						<p>{t("revokeBody")}</p>
						{device.pendingCount > 0 && <Notice tone="warn">{t("pendingBody", { n: device.pendingCount })}</Notice>}
						<Field label={t("reason")}>
							<Select
								value={reason}
								onChange={setReason}
								options={DEVICE_END_REASONS.map((item) => ({ value: item, label: reasonText(item) }))}
							/>
						</Field>
					</div>
				}
			/>
		</Sheet>
	);
}
