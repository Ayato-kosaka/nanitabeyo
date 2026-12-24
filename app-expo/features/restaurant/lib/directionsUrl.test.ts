import { buildDirectionsUrl } from "./directionsUrl";

describe("#2194 buildDirectionsUrl", () => {
	it("座標と place_id の両方で行き先を決める", () => {
		const url = new URL(
			buildDirectionsUrl({ name: "店", latitude: 35.6581, longitude: 139.6975, google_place_id: "p1" } as never),
		);
		expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
		expect(url.searchParams.get("destination")).toBe("35.6581,139.6975");
		expect(url.searchParams.get("destination_place_id")).toBe("p1");
	});
});
