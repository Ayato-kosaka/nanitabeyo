import { useState } from "react";
import {
	STORE_COPY_PARTS,
	type StoreCopyChange,
	type StoreCopyPart,
	type StoreCopyPreview,
} from "@shared/contracts/company";
import { useT } from "../../lib/i18n";
import { Badge, Button, Checkbox, Field, FormStack, List, Notice, Select, Sheet, showToast } from "../../ui";
import { orgPath, useSend } from "./api";
import { companyMessages, copyPartMessages } from "./companyMessages";

/** 選ぶ → 変更される内容を読む → コピーする。何が変わるかを見ないまま、ほかの店舗の設定を置き換えさせない */
export function StoreCopySheet({
	organizationId,
	stores,
	onClose,
}: {
	organizationId: string;
	stores: readonly { id: string; name: string }[];
	onClose: () => void;
}) {
	const t = useT(companyMessages);
	const partName = useT(copyPartMessages);
	const { send, isBusy } = useSend();
	const [fromStoreId, setFrom] = useState<string | null>(null);
	const [toStoreId, setTo] = useState<string | null>(null);
	const [parts, setParts] = useState<readonly StoreCopyPart[]>(["reception", "hours", "messages"]);
	const [preview, setPreview] = useState<StoreCopyPreview | null>(null);
	const [hasTried, setHasTried] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const isSame = fromStoreId !== null && fromStoreId === toStoreId;
	const isReady = fromStoreId !== null && toStoreId !== null && !isSame && parts.length > 0;
	const input = { fromStoreId, toStoreId, parts };
	const path = orgPath(organizationId, "/store-copies");

	const load = async () => {
		setHasTried(true);
		setError(null);
		if (!isReady) return;
		const result = await send<StoreCopyPreview>("POST", `${path}/preview`, input);
		if (result.ok) setPreview(result.data);
		else setError(result.error);
	};
	const copy = async () => {
		if (!preview) return;
		const result = await send("POST", path, { ...input, revision: preview.revision });
		if (result.ok) {
			showToast({ message: t("copyDone") });
			return onClose();
		}
		if (result.code === "EDITED_BY_OTHERS") {
			await load();
			return setError(t("copyStale"));
		}
		setError(result.error);
	};
	const changing = preview?.changes.filter((row) => row.kind === "add" || row.kind === "replace") ?? [];
	const options = stores.map((store) => ({ value: store.id, label: store.name }));
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("copyTitle")}
			footer={
				preview ? (
					<>
						<Button onClick={() => setPreview(null)}>{t("copyBack")}</Button>
						{changing.length > 0 && (
							<Button variant="primary" isBusy={isBusy} onClick={() => void copy()}>
								{t("copyRun")}
							</Button>
						)}
					</>
				) : (
					<Button variant="primary" isBusy={isBusy} onClick={() => void load()}>
						{t("copyPreview")}
					</Button>
				)
			}>
			<FormStack>
				{error && (
					<div role="alert">
						<Notice tone="danger">{error}</Notice>
					</div>
				)}
				{preview ? (
					<Preview
						changes={preview.changes}
						count={changing.length}
						from={stores.find((store) => store.id === fromStoreId)?.name ?? ""}
						to={stores.find((store) => store.id === toStoreId)?.name ?? ""}
					/>
				) : (
					<>
						<p className="text-body text-ink-2">{t("copyLead")}</p>
						<Field label={t("copyFrom")} isRequired error={hasTried && !fromStoreId ? t("copyChoose") : null}>
							<Select value={fromStoreId} onChange={setFrom} placeholder={t("copyChoose")} options={options} />
						</Field>
						<Field
							label={t("copyTo")}
							isRequired
							error={isSame ? t("copySame") : hasTried && !toStoreId ? t("copyChoose") : null}>
							<Select value={toStoreId} onChange={setTo} placeholder={t("copyChoose")} options={options} />
						</Field>
						<fieldset>
							<legend className="text-body font-semibold">{t("copyParts")}</legend>
							{STORE_COPY_PARTS.map((part) => (
								<Checkbox
									key={part}
									label={partName(part)}
									checked={parts.includes(part)}
									onChange={(isOn) =>
										setParts(STORE_COPY_PARTS.filter((item) => (item === part ? isOn : parts.includes(item))))
									}
								/>
							))}
							{hasTried && parts.length === 0 && <p className="text-note font-semibold text-danger">{t("copyNeed")}</p>}
						</fieldset>
					</>
				)}
			</FormStack>
		</Sheet>
	);
}

function Preview({
	changes,
	count,
	from,
	to,
}: {
	changes: readonly StoreCopyChange[];
	count: number;
	from: string;
	to: string;
}) {
	const t = useT(companyMessages);
	const partName = useT(copyPartMessages);
	const parts = STORE_COPY_PARTS.filter((part) => changes.some((row) => row.part === part && row.kind !== "same"));
	const isAdding = (part: StoreCopyPart) => changes.some((row) => row.part === part && row.kind === "add");
	return (
		// 内容に選択できるものが無いため、キーボードでスクロールできるように一覧そのものを選択できるようにする
		<div role="region" aria-label={t("copyTitle")} tabIndex={0} className="flex flex-col gap-5">
			<div>
				<p className="text-body font-bold break-words">
					{from} → {to}
				</p>
				<p className="text-body text-ink-2">{count === 0 ? t("copyNothing") : t("copyCount", { n: count })}</p>
			</div>
			{(isAdding("courses") || isAdding("menus")) && (
				<Notice>
					<p>{t("copyCoursesNote")}</p>
					{isAdding("courses") && <p>{t("copyCourseLimitsNote")}</p>}
					{isAdding("menus") && <p>{t("copyAllergyNote")}</p>}
				</Notice>
			)}
			{parts.map((part) => (
				<section key={part} className="flex flex-col gap-1">
					<h3 className="text-body font-bold">{partName(part)}</h3>
					<List>
						{changes
							.filter((row) => row.part === part && row.kind !== "same")
							.map((row, index) => (
								<li key={`${row.label}:${index}`} className="flex flex-col gap-0.5 py-2.5">
									<span className="flex flex-wrap items-center gap-2 text-body font-semibold">
										{row.label}
										{row.kind === "add" && <Badge tone="ok">{t("copyAdded")}</Badge>}
									</span>
									{row.kind === "skip" ? (
										<span className="text-note text-ink-3">{t("copySkipped")}</span>
									) : (
										row.kind === "replace" && (
											<span className="grid grid-cols-[auto_1fr] gap-x-3 text-note">
												<span className="text-ink-3">{t("copyBefore")}</span>
												<span className="break-words whitespace-pre-line">{row.before ?? t("copyUnset")}</span>
												<span className="text-ink-3">{t("copyAfter")}</span>
												<span className="font-semibold break-words whitespace-pre-line">
													{row.after ?? t("copyUnset")}
												</span>
											</span>
										)
									)}
								</li>
							))}
					</List>
				</section>
			))}
		</div>
	);
}
