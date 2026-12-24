import type { SharedStore, SharedStoreView as View } from "@shared/contracts/ops";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { sharedMessages } from "../../features/store-setup/ops/reviewMessages";
import { SharedStoreView } from "../../features/store-setup/ops/SharedStoreView";
import { Loaded } from "../../features/store-setup/SettingsPage";
import { apiFetch, isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { EmptyState, List, ListRow, Page } from "../../ui";

const PATH = "/v1/admin/shared-stores";
/** 店舗が共有を終えたことを、1 分以内に画面へ反映する */
const REFETCH_MS = 60_000;

/** 店舗が共有している設定と予約の確認 */
export default function OpsSharedScreen() {
	const [params] = useSearchParams();
	const storeId = params.get("store");
	return storeId ? <Detail storeId={storeId} date={params.get("date")} /> : <Stores />;
}

function Stores() {
	const t = useT(sharedMessages);
	const stores = useQuery({
		queryKey: ["store-settings", "ops", "shared"],
		networkMode: "always",
		refetchInterval: REFETCH_MS,
		queryFn: ({ signal }) => apiFetch<SharedStore[]>(PATH, { signal }),
	});
	return (
		<Page title={t("title")} lead={t("lead")} width="form">
			<Loaded query={stores}>
				{(items) =>
					items.length === 0 ? (
						<EmptyState title={t("none")} body={t("noneBody")} />
					) : (
						<List label={t("list")}>
							{items.map((item) => (
								<ListRow
									key={item.storeId}
									to={`/ops/shared?store=${item.storeId}`}
									title={item.storeName}
									description={[
										item.organizationName,
										t("left", { n: Math.max(0, Math.ceil((item.expiresMs - Date.now()) / 60_000)) }),
										item.includesGuests && t("withGuests"),
									]
										.filter(Boolean)
										.join("・")}
								/>
							))}
						</List>
					)
				}
			</Loaded>
		</Page>
	);
}

function Detail({ storeId, date }: { storeId: string; date: string | null }) {
	const t = useT(sharedMessages);
	const [, setParams] = useSearchParams();
	const store = useQuery({
		queryKey: ["store-settings", "ops", "shared", storeId, date],
		networkMode: "always",
		refetchInterval: REFETCH_MS,
		placeholderData: keepPreviousData,
		// お客様の情報を、共有を終えた後の画面に残さない
		gcTime: 0,
		queryFn: ({ signal }) =>
			apiFetch<View>(`${PATH}/${encodeURIComponent(storeId)}`, { query: { date: date ?? undefined }, signal }),
	});
	const isEnded = isApiError(store.error) && store.error.kind === "not_found";
	return (
		<Page
			title={(!isEnded && store.data?.storeName) || t("title")}
			backTo={{ to: "/ops/shared", label: t("back") }}
			lead={isEnded ? undefined : store.data?.organizationName}>
			{isEnded ? (
				<EmptyState title={t("ended")} body={t("endedBody")} />
			) : (
				<Loaded query={store}>
					{(data) => (
						<SharedStoreView
							store={data}
							onDateChange={(next) => setParams({ store: storeId, date: next }, { replace: true })}
						/>
					)}
				</Loaded>
			)}
		</Page>
	);
}
