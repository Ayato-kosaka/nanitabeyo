import { forLog, isPrivateEndpoint, maskEndpoint } from "./privateEndpoint";

describe("予約の API は、記録に中身を残さない", () => {
	it.each([
		"v1/booking/mine",
		"v1/booking/nbm_abc/confirm",
		"v1/restaurants/x/booking",
		"v1/restaurants/x/booking/holds",
		"v1/restaurants/x/booking?partySize=2",
	])("%s は隠す", (endpoint) => {
		expect(isPrivateEndpoint(endpoint)).toBe(true);
		expect(forLog(endpoint, { name: "見本 花子" })).toBe("[private]");
	});
	it.each(["v1/restaurants/x/profile", "v1/dish-media/search"])("%s は今までどおり残す", (endpoint) => {
		expect(forLog(endpoint, { a: 1 })).toEqual({ a: 1 });
	});
	it("予約を開く鍵を URL から消す", () => {
		expect(maskEndpoint("https://api/v1/booking/nbm_aB-9_x/cancel?x=1")).toBe(
			"https://api/v1/booking/:secret/cancel?x=1",
		);
		expect(maskEndpoint("v1/booking/waitlist/nbw_aaa")).toBe("v1/booking/waitlist/:secret");
	});
});
