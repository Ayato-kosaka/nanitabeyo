import { expect, test } from "vitest";
import { deviceLabel } from "@shared/domain/deviceLabel";

test.each([
	[
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1",
		"iPhone の Chrome",
	],
	[
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0",
		"Windows の Edge",
	],
	[
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
		"Mac か iPad の Safari",
	],
	["curl/8.5.0", null],
	[null, null],
])("%s → %s", (userAgent, label) => expect(deviceLabel(userAgent)).toBe(label));
