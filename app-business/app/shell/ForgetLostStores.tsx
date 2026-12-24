import { useEffect } from "react";
import { useSession } from "../lib/session";
import { useMe } from "../lib/store";

/** 担当から外れた店の台帳を、この端末から消す。ログインは残っているので、ログアウトの片付けは通らない */
export function ForgetLostStores() {
	const session = useSession();
	const me = useMe();
	const ownerId = session.status === "signed_in" ? session.userId : null;
	const stores = me.isFetchedAfterMount ? me.data?.stores : undefined;
	useEffect(() => {
		if (!ownerId || !stores) return;
		void import("../offline/disk").then(({ removeLostDisks }) =>
			removeLostDisks(
				ownerId,
				stores.map((store) => store.id),
			),
		);
	}, [ownerId, stores]);
	return null;
}
