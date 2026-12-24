jest.mock("@/constants/Env", () => ({ Env: { APP_VERSION: "1.0.0", BACKEND_BASE_URL: "https://api.example.com" } }));
jest.mock("@/lib/i18n", () => ({ __esModule: true, default: { locale: "ja" } }));

import { fetchWithAuth } from "./fetchWithAuth";

describe("fetchWithAuth の宛先", () => {
	const fetchMock = jest.fn(async () => ({ ok: true }));
	const originalFetch = global.fetch;

	beforeAll(() => {
		global.fetch = fetchMock as unknown as typeof fetch;
	});
	afterAll(() => {
		global.fetch = originalFetch;
	});

	it.each(["v1/users/me", "/v1/users/me", "//v1/users/me"])("%s でも区切りは 1 つになる", async (endpointName) => {
		const { endpoint } = await fetchWithAuth(endpointName, { method: "GET", requestPayload: { limit: 10 } }, "token");

		expect(endpoint).toBe("https://api.example.com/v1/users/me?limit=10");
		expect(fetchMock).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ method: "GET" }));
	});
});
