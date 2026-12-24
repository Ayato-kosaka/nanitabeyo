import { useEffect, useMemo } from "react";
import { Outlet, useParams } from "react-router";
import { useT } from "../../lib/i18n";
import { useSession } from "../../lib/session";
import { StoreProvider, useMe, writeLastStore } from "../../lib/store";
import { navMessages } from "../../nav/messages";
import { LedgerProvider } from "../../offline";
import { DEMO_STAFF, demoStore, isDemoStoreId } from "../../offline/demo/account";
import { StoreShell } from "../../shell/StoreShell";
import { EmptyState, ErrorState, LinkButton, SkeletonRows } from "../../ui";

/** /app/:storeId。店と権限を決めて、枠と台帳の入れ物を用意する */
export default function StoreLayout() {
	const { storeId = "" } = useParams();
	return isDemoStoreId(storeId) ? <DemoStoreLayout storeId={storeId} /> : <SignedInStoreLayout storeId={storeId} />;
}

function DemoStoreLayout({ storeId }: { storeId: string }) {
	const store = useMemo(() => demoStore(storeId), [storeId]);
	return (
		<StoreProvider
			key={storeId}
			store={store}
			stores={[store]}
			userId={null}
			userName={null}
			isDemo
			isSharedDevice
			initialOperator={DEMO_STAFF[0]}>
			<LedgerProvider ownerId="demo">
				<StoreShell>
					<Outlet />
				</StoreShell>
			</LedgerProvider>
		</StoreProvider>
	);
}

function SignedInStoreLayout({ storeId }: { storeId: string }) {
	const t = useT(navMessages);
	const session = useSession();
	const me = useMe();
	const store = me.data?.stores.find((item) => item.id === storeId);
	useEffect(() => {
		if (store) writeLastStore(store.id);
	}, [store]);
	if (session.status !== "signed_in") return null;
	if (!me.data) {
		return (
			<main className="mx-auto w-full max-w-form p-gutter pt-16">
				{me.error ? <ErrorState error={me.error} onRetry={() => void me.refetch()} /> : <SkeletonRows />}
			</main>
		);
	}
	if (!store) {
		// 外されたのか、打ち間違いなのかは区別して伝えない（よその店があるかどうかを教えない）
		return (
			<main>
				<EmptyState
					title={t("notFoundTitle")}
					body={t("notFoundBody")}
					action={<LinkButton to="/app">{t("allStores")}</LinkButton>}
				/>
			</main>
		);
	}
	return (
		<StoreProvider
			key={storeId}
			store={store}
			stores={me.data.stores}
			userId={session.userId}
			userName={me.data.user.name ?? session.email}
			isSharedDevice={session.via === "device"}>
			<LedgerProvider ownerId={session.userId}>
				<StoreShell>
					<Outlet />
				</StoreShell>
			</LedgerProvider>
		</StoreProvider>
	);
}
