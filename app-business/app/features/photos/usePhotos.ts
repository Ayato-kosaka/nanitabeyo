import type { PhotoList, StorePhoto } from "@shared/contracts/storeMedia";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { useWrite } from "./useWrite";

export function usePhotos() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const key = useMemo(() => ["photos", store.id] as const, [store.id]);
	const query = useQuery({
		queryKey: key,
		queryFn: ({ signal }) => apiFetch<PhotoList>(storePath(store.id, "/photos"), { signal }),
	});
	const refresh = () => client.invalidateQueries({ queryKey: key });
	const send = async (...args: Parameters<typeof write>) => {
		const result = await write(...args);
		await refresh();
		return result;
	};
	/** 並びは待たせずに動かし、断られたら読み直した並びへ戻る */
	const reorder = (photos: readonly StorePhoto[]) => {
		const place = new Map(photos.map((photo, index) => [photo.id, index]));
		client.setQueryData<PhotoList>(
			key,
			(current) =>
				current && {
					...current,
					photos: [...current.photos].sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0)),
				},
		);
		return send("PUT", "/photos/order", { ids: photos.map((photo) => photo.id) });
	};
	return { ...query, send, reorder, refresh, isBusy };
}
