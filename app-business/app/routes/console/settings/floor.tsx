import { useMemo, useState } from "react";
import type { StoreFloor } from "@shared/contracts/stores";
import { useSettingsQuery } from "../../../features/store-setup/api";
import { FloorEditor } from "../../../features/store-setup/floor/FloorEditor";
import { floorMessages } from "../../../features/store-setup/floor/messages";
import { NEW_AREA } from "../../../features/store-setup/floor/model";
import { Loaded } from "../../../features/store-setup/SettingsPage";
import { SeatCounter } from "../../../features/store-setup/start/SeatCounter";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { Page, Section } from "../../../ui";

export default function FloorSettingsScreen() {
	const t = useT(floorMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const floor = useSettingsQuery<StoreFloor>(store.id, "/floor");
	const [spareAreaId] = useState(() => crypto.randomUUID());
	/** 取り込んだ卓には場所が付いていないことがある。1 つの場所に入っているものとして開く */
	const withArea = useMemo(
		() =>
			floor.data && floor.data.areas.length === 0
				? { ...floor.data, areas: [{ id: spareAreaId, name: t("firstArea"), ...NEW_AREA, decorations: [] }] }
				: floor.data,
		[floor.data, spareAreaId, t],
	);
	return (
		<Page title={nav("floorEdit")} lead={t("lead")}>
			<Loaded query={floor}>
				{(data) =>
					data.tables.length === 0 ? (
						<Section title={t("emptyTitle")} description={t("emptyBody")} className="max-w-form">
							<SeatCounter storeId={store.id} onDone={() => void floor.refetch()} />
						</Section>
					) : (
						<FloorEditor storeId={store.id} saved={withArea ?? data} />
					)
				}
			</Loaded>
		</Page>
	);
}
