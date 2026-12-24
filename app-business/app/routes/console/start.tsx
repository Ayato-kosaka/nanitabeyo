import { useSearchParams } from "react-router";
import { LineDown } from "../../features/org/LineDown";
import { FindStore } from "../../features/store-setup/start/FindStore";
import { wizardMessages } from "../../features/store-setup/start/messages";
import { SetupWizard } from "../../features/store-setup/start/SetupWizard";
import { useT } from "../../lib/i18n";
import { useMe } from "../../lib/store";
import { AccountFrame } from "../../shell/AccountFrame";
import { EmptyState, ErrorState, LinkButton, SkeletonRows } from "../../ui";

/** 店を探して選ぶ → 7 つの設定 → 公開。店を選んだ後は `?store=` で続きを開く */
export default function StartScreen() {
	const t = useT(wizardMessages);
	const [params] = useSearchParams();
	const me = useMe();
	const storeId = params.get("store");
	const store = me.data?.stores.find((item) => item.id === storeId);
	// 招待された人にも «はじめての設定» のリンクは渡る。直せない人に、押せない画面を見せない
	const canSetUp = store?.permissions.includes("booking_settings:write") ?? false;
	return (
		<AccountFrame>
			<div className="px-gutter pt-4 empty:hidden">
				<LineDown />
			</div>
			{!me.data ? (
				me.isError ? (
					<ErrorState error={me.error} onRetry={() => void me.refetch()} />
				) : (
					<div className="mx-auto max-w-form px-gutter py-8">
						<SkeletonRows />
					</div>
				)
			) : !store ? (
				<div className="mx-auto w-full max-w-[672px]">
					<FindStore unfinished={me.data.stores.filter((item) => item.status === "unverified")} />
				</div>
			) : canSetUp ? (
				<SetupWizard store={store} />
			) : (
				<EmptyState
					title={t("noPermission")}
					action={<LinkButton to={`/app/${store.id}/ledger`}>{t("openLedger")}</LinkButton>}
				/>
			)}
		</AccountFrame>
	);
}
