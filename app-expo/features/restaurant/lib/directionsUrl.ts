/**
 * 現在地からこの店までの経路を開く Google マップの URL。
 *
 * #2194 【設計】行き先は座標で渡し、店の ID を添える。ID が古くなっていて引けないときも、
 * 座標へは案内できる（店名で渡すと、同じ名前の別の店へ案内しうる）。
 */
export function buildDirectionsUrl(restaurant: {
	latitude: number;
	longitude: number;
	google_place_id: string;
}): string {
	const params = new URLSearchParams({
		api: "1",
		destination: `${restaurant.latitude},${restaurant.longitude}`,
	});
	if (restaurant.google_place_id) params.set("destination_place_id", restaurant.google_place_id);
	return `https://www.google.com/maps/dir/?${params.toString()}`;
}
