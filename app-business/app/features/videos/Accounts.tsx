import {
	parseSocialAccount,
	SOCIAL_PLATFORMS,
	type SocialAccount,
	type SocialPlatform,
} from "@shared/contracts/storeVideos";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import {
	Button,
	ChipGroup,
	ConfirmDialog,
	ErrorState,
	Field,
	FormStack,
	IconButton,
	Input,
	List,
	Menu,
	Sheet,
	showToast,
	SkeletonRows,
} from "../../ui";
import { videoMessages } from "./messages";
import { useSocialAccounts, type SocialAccounts } from "./useVideos";

const nameOf = (account: SocialAccount) => (account.handle.startsWith("UC") ? account.handle : `@${account.handle}`);

/**
 * 店舗の SNS アカウント。店舗ページにリンクとして表示する。基本情報の連絡先に続けて置く。
 *
 * 【設計】ほかの欄は «保存する» で保存するが、アカウントは追加・削除を操作した時点で保存する。違いが分かるように、
 * 入力欄とは別の見出しを付け、その下に示す。一覧を面の幅に合わせるため、囲まずに面の直下へ置く。
 */
export function Accounts() {
	const t = useT(videoMessages);
	const accounts = useSocialAccounts();
	return (
		<>
			<div className="flex flex-col gap-0.5">
				<h3 className="text-body font-semibold">{t("accountsTitle")}</h3>
				<p className="text-note text-ink-3">{t("accountsBody")}</p>
			</div>
			{accounts.error && !accounts.data ? (
				<ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />
			) : !accounts.data ? (
				<SkeletonRows count={1} />
			) : (
				<AccountList accounts={accounts.data.accounts} send={accounts.send} isBusy={accounts.isBusy} />
			)}
		</>
	);
}

type Sending = Pick<SocialAccounts, "send" | "isBusy">;

function AccountList({ accounts, send, isBusy }: Sending & { accounts: readonly SocialAccount[] }) {
	const t = useT(videoMessages);
	const [isAdding, setIsAdding] = useState(false);
	const [removing, setRemoving] = useState<SocialAccount | null>(null);
	const remove = async (account: SocialAccount) => {
		setRemoving(null);
		const target = new URLSearchParams({ platform: account.platform, url: account.url });
		if ((await send("DELETE", `/social-accounts?${target}`)).ok)
			showToast({ message: t("accountRemoved", { name: nameOf(account) }) });
	};
	return (
		<>
			{accounts.length === 0 ? (
				<p className="text-body">{t("accountsEmpty")}</p>
			) : (
				<List label={t("accountsTitle")}>
					{accounts.map((account) => (
						<li
							key={`${account.platform}:${account.url}`}
							className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
							<div className="flex min-w-0 flex-1 basis-48 flex-col items-start">
								<span className="text-body font-semibold [overflow-wrap:anywhere]">{nameOf(account)}</span>
								<span className="flex flex-wrap items-center gap-2 text-note text-ink-3">
									{t(`platform_${account.platform}`)}
								</span>
							</div>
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
				</List>
			)}
			<Button className="w-fit" onClick={() => setIsAdding(true)}>
				{t("accountAdd")}
			</Button>
			{isAdding && <AddAccountSheet send={send} isBusy={isBusy} onClose={() => setIsAdding(false)} />}
			<ConfirmDialog
				isOpen={removing !== null}
				onClose={() => setRemoving(null)}
				onConfirm={() => removing && void remove(removing)}
				title={t("accountRemoveTitle", { name: removing ? nameOf(removing) : "" })}
				body={t("accountRemoveBody")}
				confirmLabel={t("accountRemove")}
			/>
		</>
	);
}

function AddAccountSheet({ send, isBusy, onClose }: Sending & { onClose: () => void }) {
	const t = useT(videoMessages);
	const [platform, setPlatform] = useState<SocialPlatform>("instagram");
	const [account, setAccount] = useState("");
	const [error, setError] = useState<string | null>(null);
	const add = async () => {
		if (account.trim() === "") return setError(t("needAccount"));
		if (!parseSocialAccount(platform, account)) return setError(t("accountInvalid"));
		const result = await send<SocialAccount>("POST", "/social-accounts", { platform, account });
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
				<Button variant="primary" isBusy={isBusy} onClick={() => void add()}>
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
