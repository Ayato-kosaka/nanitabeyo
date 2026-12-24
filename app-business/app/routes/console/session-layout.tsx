import { useEffect } from "react";
import { Navigate, Outlet, useLocation, useParams } from "react-router";
import { registerServiceWorker } from "../../lib/appUpdate";
import { ApiProvider } from "../../lib/query";
import { useSession } from "../../lib/session";
import { isDemoStoreId } from "../../offline/demo/account";
import { ForgetLostStores } from "../../shell/ForgetLostStores";
import { SecondFactorGate } from "../../shell/SecondFactorGate";

/** ログインの内側。お試しの店だけは、ログイン無しで開く */
export default function SessionLayout() {
	const session = useSession();
	const { storeId } = useParams();
	const { pathname, search } = useLocation();
	const isDemo = isDemoStoreId(storeId);
	useEffect(registerServiceWorker, []);
	if (!isDemo) {
		if (session.status === "loading") return null;
		if (session.status === "signed_out") {
			return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />;
		}
	}
	return (
		<ApiProvider>
			<Outlet />
			<SecondFactorGate />
			{!isDemo && <ForgetLostStores />}
		</ApiProvider>
	);
}
