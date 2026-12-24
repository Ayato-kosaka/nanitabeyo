import type { BillingPlan, ContractInput, ContractList, StoreContractRow } from "@shared/contracts/billing";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import {
	Badge,
	Button,
	Checkbox,
	EmptyState,
	ErrorState,
	Field,
	Input,
	List,
	ListRow,
	Notice,
	SearchField,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	useDebounced,
} from "../../ui";
import { KEY, usePaymentsSend } from "../payments/api";
import { billingMessages } from "./messages";
import { billingOpsMessages } from "./opsMessages";
import { CONTRACT_TONES } from "./words";

/** 店舗ごとの契約。料金そのものは «料金の版»（DB）にあり、この画面では選ぶだけ */
export function OpsContracts() {
	const t = useT(billingOpsMessages);
	const say = useT(billingMessages);
	const [text, setText] = useState("");
	const q = useDebounced(text.trim());
	const [openedId, setOpenedId] = useState<string | null>(null);
	const contracts = useInfiniteQuery({
		queryKey: [KEY, "ops", "contracts", q],
		networkMode: "always",
		initialPageParam: undefined as string | undefined,
		queryFn: ({ pageParam, signal }) =>
			apiFetch<ContractList>("/v1/admin/billing/contracts", {
				query: { q: q || undefined, cursor: pageParam },
				signal,
			}),
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	});
	const items = contracts.data?.pages.flatMap((page) => page.items) ?? [];
	const plans = contracts.data?.pages[0]?.plans ?? [];
	const opened = items.find((item) => item.storeId === openedId);
	return (
		<div className="flex flex-col gap-4">
			<SearchField label={t("search")} value={text} onChange={setText} />
			{contracts.isPending && <SkeletonRows />}
			{contracts.isError && !contracts.data && (
				<ErrorState error={contracts.error} onRetry={() => void contracts.refetch()} />
			)}
			{contracts.data && plans.length === 0 && <Notice tone="warn">{t("noPlans")}</Notice>}
			{contracts.data && items.length === 0 && <EmptyState title={t("noContracts")} />}
			{items.length > 0 && (
				<List label={t("tab_contracts")}>
					{items.map((item) => (
						<ListRow
							key={item.storeId}
							title={item.storeName}
							description={`${item.organizationName} / ${item.contract?.planName ?? t("noContract")}`}
							trailing={
								item.contract && (
									<Badge tone={CONTRACT_TONES[item.contract.status]}>{say(`status_${item.contract.status}`)}</Badge>
								)
							}
							onClick={plans.length > 0 ? () => setOpenedId(item.storeId) : undefined}
						/>
					))}
				</List>
			)}
			{contracts.hasNextPage && (
				<Button
					className="self-start"
					isBusy={contracts.isFetchingNextPage}
					onClick={() => void contracts.fetchNextPage()}>
					{t("more")}
				</Button>
			)}
			{opened && (
				<Sheet isOpen onClose={() => setOpenedId(null)} title={opened.storeName} description={opened.organizationName}>
					{/* ほかの担当者が先に変えたら、最新の値で入力欄を作り直す */}
					<ContractForm key={opened.contract?.lockNo ?? "new"} row={opened} plans={plans} />
					{opened.contract && <AdjustmentForm storeId={opened.storeId} />}
				</Sheet>
			)}
		</div>
	);
}

const todayInJapan = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(Date.now());

function ContractForm({ row, plans }: { row: StoreContractRow; plans: readonly BillingPlan[] }) {
	const t = useT(billingOpsMessages);
	const { send, isBusy } = usePaymentsSend();
	const { contract } = row;
	const [draft, setDraft] = useState<ContractInput>(() => ({
		planVersionId: contract?.planVersionId ?? plans[0]!.id,
		enabledItems: [...(contract?.enabledItems ?? [])],
		startedOn: contract?.startedOn ?? todayInJapan(),
		trialEndsOn: contract?.trialEndsOn ?? null,
		cancelOn: contract?.cancelOn ?? null,
		lockNo: contract?.lockNo ?? null,
	}));
	const [error, setError] = useState<string | null>(null);
	const change = (next: Partial<ContractInput>) => setDraft((current) => ({ ...current, ...next }));
	const plan = plans.find((item) => item.id === draft.planVersionId);
	const optional = plan?.optionalItems ?? [];
	const save = async () => {
		setError(null);
		const enabledItems = draft.enabledItems.filter((item) => optional.some((entry) => entry.item === item));
		const result = await send("PUT", `/v1/admin/billing/stores/${row.storeId}/contract`, { ...draft, enabledItems });
		if (result.ok) return showToast({ message: t("saved") });
		if (result.code === "BILLING_CONTRACT_INVALID") return setError(t("invalid"));
		if (result.code === "EDITED_BY_OTHERS") return showToast({ tone: "failed", message: t("conflict") });
		setError(result.error);
	};
	const dateField = (key: "startedOn" | "trialEndsOn" | "cancelOn", hint?: string) => (
		<Field label={t(key)} hint={hint} showOptional={key !== "startedOn"}>
			<Input
				type="date"
				value={draft[key] ?? ""}
				onChange={(event) => {
					const value = event.target.value || null;
					if (key === "startedOn") {
						if (value) change({ startedOn: value });
					} else change({ [key]: value });
				}}
			/>
		</Field>
	);
	return (
		<Section title={t("edit")}>
			<div className="flex flex-col gap-5">
				<Field label={t("plan")}>
					<Select
						value={draft.planVersionId}
						onChange={(planVersionId) => change({ planVersionId })}
						options={plans.map((item) => ({
							value: item.id,
							label: t("planOption", { name: item.name, code: item.code, version: item.version }),
						}))}
					/>
				</Field>
				{optional.length > 0 && (
					<fieldset className="flex flex-col">
						<legend className="text-body font-semibold">{t("optionalItems")}</legend>
						{optional.map(({ item, name }) => (
							<Checkbox
								key={item}
								label={name}
								checked={draft.enabledItems.includes(item)}
								onChange={(isOn) =>
									change({
										enabledItems: isOn
											? [...draft.enabledItems, item]
											: draft.enabledItems.filter((entry) => entry !== item),
									})
								}
							/>
						))}
					</fieldset>
				)}
				{dateField("startedOn")}
				{dateField("trialEndsOn", t("trialHint"))}
				{dateField("cancelOn", t("cancelHint"))}
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Button variant="primary" className="self-start" isBusy={isBusy} onClick={() => void save()}>
					{t("save")}
				</Button>
			</div>
		</Section>
	);
}

function AdjustmentForm({ storeId }: { storeId: string }) {
	const t = useT(billingOpsMessages);
	const { send, isBusy } = usePaymentsSend();
	// 送り直しで 2 行にならないよう、通るまで同じ番号で送る
	const [id, setId] = useState(() => crypto.randomUUID());
	const [amount, setAmount] = useState("");
	const [reason, setReason] = useState("");
	const [isChecked, setIsChecked] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const plain = amount.normalize("NFKC").replace(/[,\s円]/g, "");
	const amountMinor = /^[-−]?\d{1,8}$/.test(plain) ? Number(plain.replace("−", "-")) : 0;
	const save = async () => {
		setIsChecked(true);
		setError(null);
		if (amountMinor === 0 || reason.trim() === "") return;
		const result = await send("POST", `/v1/admin/billing/stores/${storeId}/adjustments`, { id, amountMinor, reason });
		if (!result.ok) return setError(result.error);
		showToast({ message: t("adjusted") });
		setId(crypto.randomUUID());
		setAmount("");
		setReason("");
		setIsChecked(false);
	};
	return (
		<Section title={t("adjust")} description={t("adjustHint")}>
			<div className="flex flex-col gap-5">
				<Field label={t("adjustAmount")} error={isChecked && amountMinor === 0 ? t("adjustInvalid") : null}>
					<Input value={amount} inputMode="text" onChange={(event) => setAmount(event.target.value)} />
				</Field>
				<Field
					label={t("adjustReason")}
					hint={t("adjustReasonHint")}
					error={isChecked && reason.trim() === "" ? t("reasonRequired") : null}>
					<Input value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} />
				</Field>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				<Button className="self-start" isBusy={isBusy} onClick={() => void save()}>
					{t("adjustSave")}
				</Button>
			</div>
		</Section>
	);
}
