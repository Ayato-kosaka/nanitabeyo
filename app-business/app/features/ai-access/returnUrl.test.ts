import { expect, it } from "vitest";
import { isReturnable } from "./returnUrl";

it.each([
	["https://claude.ai/api/mcp/auth_callback?code=1", true],
	["http://localhost:33418/callback?code=1", true],
	["http://example.com/callback", false],
	["javascript:alert(1)", false],
	["data:text/html,x", false],
	["", false],
])("接続の後に %s へ移動してよいか: %s", (url, expected) => {
	expect(isReturnable(url)).toBe(expected);
});
