import assert from "node:assert/strict";
import test from "node:test";
import { isSameAccount, parseSocialAccount } from "../storeVideos";

test("アカウント名と URL のどちらで入力しても、同じアカウントになる", () => {
	const expected = { handle: "mihon_sakaba", url: "https://www.instagram.com/mihon_sakaba/" };
	for (const input of [
		"mihon_sakaba",
		"@mihon_sakaba",
		" ＠mihon_sakaba ",
		"https://www.instagram.com/mihon_sakaba/?hl=ja",
		"instagram.com/mihon_sakaba",
	])
		assert.deepEqual(parseSocialAccount("instagram", input), expected, input);
	assert.equal(parseSocialAccount("x", "https://twitter.com/mihon")?.url, "https://x.com/mihon");
});

test("YouTube は、ハンドルとチャンネル ID の両方を受け付ける", () => {
	const channel = `UC${"a".repeat(22)}`;
	assert.equal(parseSocialAccount("youtube", "https://www.youtube.com/@mihon")?.handle, "mihon");
	assert.deepEqual(parseSocialAccount("youtube", `https://www.youtube.com/channel/${channel}`), {
		handle: channel,
		url: `https://www.youtube.com/channel/${channel}`,
	});
});

test("投稿の URL・別のサービス・似た名前のドメイン・壊れた URL は受け付けない", () => {
	for (const input of [
		"https://www.instagram.com/p/ABC123/",
		"https://www.instagram.com/reel/ABC123/",
		"https://www.tiktok.com/@mihon",
		"https://instagram.com.example.com/mihon",
		"https://www.instagram.com/%E3%8",
		"https://",
		"名前 です",
		"",
	])
		assert.equal(parseSocialAccount("instagram", input), null, input);
});

test("URL が登録済みのアカウントと同じかどうかは、大文字と小文字を区別せずに判定する", () => {
	const account = { platform: "tiktok", handle: "Mihon_Sakaba" } as const;
	assert.equal(isSameAccount(account, "https://www.tiktok.com/@mihon_sakaba"), true);
	assert.equal(isSameAccount(account, "https://www.tiktok.com/@mihon_sakaba2"), false);
	assert.equal(isSameAccount(account, "https://www.instagram.com/mihon_sakaba"), false);
	assert.equal(isSameAccount(account, null), false);
});
