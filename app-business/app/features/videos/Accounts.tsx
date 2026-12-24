import {
	parseSocialAccount,
	SOCIAL_PLATFORMS,
	type SocialAccount,
	type SocialPlatform,
} from "@shared/contracts/storeVideos";
import { Copy, MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import {
	Badge,
	Button,
	ChipGroup,
	ConfirmDialog,
	EmptyState,
	Field,
	FormStack,
	IconButton,
	Input,
	Menu,
	Sheet,
	showToast,
} from "../../ui";
import { videoMessages } from "./messages";
import type { Videos } from "./useVideos";

const REFUSALS = ["no_code", "other_account", "unsupported", "unreadable"] as const;
type Refusal = (typeof REFUSALS)[number];
const nameOf = (account: SocialAccount) => (account.handle.startsWith("UC") ? account.handle : `@${account.handle}`);

/** 店舗の SNS アカウント。確認が済むと、そのアカウントの投稿に «公式» が付く */
export function Accounts({ accounts, videos }: { accounts: readonly SocialAccount[]; videos: Videos }) {
	const t = useT(videoMessages);
	const [isAdding, setIsAdding] = useState(false);
	const [confirmingId, setConfirmingId] = useState<string | null>(null);
	const [removing, setRemoving] = useState<SocialAccount | null>(null);
	const confirming = accounts.find((account) => account.id === confirmingId && !account.isConfirmed);
	const remove = async (account: SocialAccount) => {
		setRemoving(null);
		if ((await videos.send("DELETE", `/social-accounts/${account.id}`)).ok)
			showToast({ message: t("accountRemoved", { name: nameOf(account) }) });
	};
	return (
		<div className="flex max-w-[720px] flex-col gap-4">
			{accounts.length === 0 ? (
				<EmptyState
					title={t("accountsEmptyTitle")}
					body={t("accountsEmptyBody")}
					action={
						<Button variant="primary" onClick={() => setIsAdding(true)}>
							{t("accountAdd")}
						</Button>
					}
				/>
			) : (
				<>
					<p className="text-body text-ink-3">{t("accountsBody")}</p>
					<ul className="divide-y divide-line border-y border-line">
						{accounts.map((account) => (
							<li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
								<div className="flex min-w-0 flex-1 basis-48 flex-col items-start">
									<span className="text-body font-semibold [overflow-wrap:anywhere]">{nameOf(account)}</span>
									<span className="flex flex-wrap items-center gap-2 text-note text-ink-3">
										{t(`platform_${account.platform}`)}
										{account.isConfirmed ? (
											<Badge tone="ok">{t("confirmed")}</Badge>
										) : (
											<Badge>{t(account.confirmCode ? "unconfirmedBadge" : "linkOnly")}</Badge>
										)}
									</span>
								</div>
								{account.confirmCode && (
									<Button onClick={() => setConfirmingId(account.id)}>{t("accountConfirm")}</Button>
								)}
								<Menu
									label={t("accountMore", { name: nameOf(account) })}
									align="end"
									trigger={
										<IconButton label={t("accountMore", { name: nameOf(account) })}>
											<MoreHorizontal aria-hidden className="size-5" />
										</IconButton>
									}
									groups={[
										{
											items: [
												{
													key: "open",
													label: t("openProfile"),
													onSelect: () => window.open(account.url, "_blank", "noopener,noreferrer"),
												},
												{
													key: "remove",
													label: t("accountRemove"),
													isDanger: true,
													onSelect: () => setRemoving(account),
												},
											],
										},
									]}
								/>
							</li>
						))}
					</ul>
					<Button className="w-fit" onClick={() => setIsAdding(true)}>
						{t("accountAdd")}
					</Button>
				</>
			)}
			{isAdding && <AddAccountSheet videos={videos} onClose={() => setIsAdding(false)} />}
			{confirming && (
				<ConfirmAccountSheet
					key={confirming.id}
					account={confirming}
					videos={videos}
					onClose={() => setConfirmingId(null)}
				/>
			)}
			<ConfirmDialog
				isOpen={removing !== null}
				onClose={() => setRemoving(null)}
				onConfirm={() => removing && void remove(removing)}
				title={t("accountRemoveTitle", { name: removing ? nameOf(removing) : "" })}
				body={t("accountRemoveBody")}
				confirmLabel={t("accountRemove")}
			/>
		</div>
	);
}

function AddAccountSheet({ videos, onClose }: { videos: Videos; onClose: () => void }) {
	const t = useT(videoMessages);
	const [platform, setPlatform] = useState<SocialPlatform>("instagram");
	const [account, setAccount] = useState("");
	const [error, setError] = useState<string | null>(null);
	const add = async () => {
		if (account.trim() === "") return setError(t("needAccount"));
		if (!parseSocialAccount(platform, account)) return setError(t("accountInvalid"));
		const result = await videos.send<SocialAccount>("POST", "/social-accounts", { platform, account });
		if (!result.ok) return;
		showToast({ message: t("accountAdded", { name: nameOf(result.data) }) });
		onClose();
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("accountTitle")}
			footer={
				<Button variant="primary" isBusy={videos.isBusy} onClick={() => void add()}>
					{t("accountAdd")}
				</Button>
			}>
			<FormStack>
				<div className="flex flex-col gap-1.5">
					<span className="text-body font-semibold">{t("platform")}</span>
					<ChipGroup
						label={t("platform")}
						options={SOCIAL_PLATFORMS.map((value) => ({ value, label: t(`platform_${value}`) }))}
						value={platform}
						onChange={(value) => {
							setPlatform(value);
							setError(null);
						}}
					/>
				</div>
				<Field label={t("accountName")} hint={t("accountHint")} error={error}>
					<Input
						value={account}
						maxLength={300}
						autoCapitalize="off"
						autoComplete="off"
						spellCheck={false}
						onChange={(event) => {
							setAccount(event.target.value);
							setError(null);
						}}
					/>
				</Field>
			</FormStack>
		</Sheet>
	);
}

function ConfirmAccountSheet({
	account,
	videos,
	onClose,
}: {
	account: SocialAccount;
	videos: Videos;
	onClose: () => void;
}) {
	const t = useT(videoMessages);
	const [url, setUrl] = useState("");
	const [refusal, setRefusal] = useState<Refusal | null>(null);
	const confirm = async () => {
		if (url.trim() === "") return setRefusal("unsupported");
		setRefusal(null);
		const result = await videos.send("POST", `/social-accounts/${account.id}/confirm`, { url: url.trim() }, [
			"SOCIAL_ACCOUNT_NOT_CONFIRMED",
			"VALIDATION_FAILED",
		]);
		if (result.ok) {
			showToast({ message: t("confirmDone") });
			return onClose();
		}
		if (!isApiError(result.error)) return;
		if (result.error.code === "VALIDATION_FAILED") return setRefusal("unsupported");
		const reason = (result.error.details as { reason?: Refusal } | null)?.reason;
		if (reason && REFUSALS.includes(reason)) setRefusal(reason);
	};
	const copy = async () => {
		await navigator.clipboard.writeText(account.confirmCode ?? "");
		showToast({ message: t("copied") });
	};
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("confirmTitle")}
			description={`${t(`platform_${account.platform}`)} ${nameOf(account)}`}
			footer={
				<Button variant="primary" isBusy={videos.isBusy} onClick={() => void confirm()}>
					{t("accountConfirm")}
				</Button>
			}>
			<FormStack>
				<ol className="flex list-decimal flex-col gap-3 pl-5 text-body">
					<li>
						{t("confirmStep1")}
						<span className="mt-2 flex flex-wrap items-center gap-2">
							<code className="rounded-s bg-surface-2 px-3 py-2 text-section font-bold">{account.confirmCode}</code>
							<Button icon={<Copy aria-hidden className="size-4" />} onClick={() => void copy()}>
								{t("copyCode")}
							</Button>
						</span>
					</li>
					<li>{t("confirmStep2")}</li>
					<li>{t("confirmStep3")}</li>
				</ol>
				<Field label={t("url")} error={refusal ? t(`refused_${refusal}`, { name: nameOf(account) }) : null}>
					<Input
						type="url"
						inputMode="url"
						autoComplete="off"
						placeholder={t("urlPlaceholder")}
						value={url}
						onChange={(event) => setUrl(event.target.value)}
					/>
				</Field>
			</FormStack>
		</Sheet>
	);
}
