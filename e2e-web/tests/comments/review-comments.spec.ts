import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/test";
import { PRERENDER_MISS_HYDRATION_NOISE } from "../../utils/consoleNoise";
import {
	CARDS_PATH,
	comment,
	commentId,
	FEED_PATH,
	KENTA,
	MIO,
	mockReviewComments,
	REVIEW_ID,
	THREAD,
	WRITER,
	type CommentScene,
} from "../../utils/reviewComments";

/**
 * #2403 レビューへのコメント・返信と、利用者のブロックの通し。
 *
 * API は `utils/reviewComments.ts` が差し替える。dev の DB にもログインにも依存しない。
 */
test.use({
	viewport: { width: 390, height: 844 },
	// 投稿の画面は prerender されない動的ルートで、ここでは URL で直接開く。送信の失敗は、試験の前提である
	allowedConsoleErrors: [...PRERENDER_MISS_HYDRATION_NOISE, "ERR_INTERNET_DISCONNECTED"],
});

const entry = (page: Page) => page.getByTestId(`review-comments-open-${REVIEW_ID}`);
const row = (page: Page, n: number) => page.getByTestId(`review-comment-${commentId(n)}`);
const input = (page: Page) => page.getByTestId("review-comment-input");

async function openPost(page: Page, scene: CommentScene = {}) {
	const mock = await mockReviewComments(page, scene);
	await page.goto(FEED_PATH);
	await expect(page.getByText(`${WRITER.display_name}のレビュー`)).toBeVisible({ timeout: 30_000 });
	return mock;
}
async function openComments(page: Page, scene: CommentScene = {}) {
	const mock = await openPost(page, scene);
	await entry(page).click();
	await expect(row(page, 1)).toBeVisible();
	return mock;
}

test("公開するまでは、入口を表示しない", async ({ page }) => {
	await openPost(page, { isPublic: false });
	await expect(entry(page)).toHaveCount(0);
});

test("店舗の提案のカードには、入口を表示しない", async ({ page }) => {
	await mockReviewComments(page);
	await page.goto(CARDS_PATH);
	await expect(page.getByText(`${WRITER.display_name}のレビュー`).first()).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId(/^review-comments-open-/)).toHaveCount(0);
});

test("コメントと返信を登録すると、一覧と写真の上の件数に加わる", async ({ page }) => {
	const { sent } = await openComments(page);
	await expect(row(page, 2)).toContainText("店舗");
	await expect(row(page, 2)).toContainText(`${KENTA.display_name}さんへの返信`);

	await expect(page.getByTestId("review-comment-send")).toBeDisabled();
	await page.getByTestId(`review-comment-reply-${commentId(3)}`).click();
	await input(page).fill("同感です");
	await page.getByTestId("review-comment-send").click();
	await expect(page.getByTestId("review-comments-list").getByText("同感です")).toBeVisible();
	await expect(input(page)).toHaveValue("");
	expect(sent).toEqual([expect.objectContaining({ body: "同感です", parentCommentId: commentId(3) })]);

	await page.getByTestId("review-comments-close").click();
	await expect(entry(page)).toHaveText("コメント 4件");
});

test("送信に失敗したら本文を残し、もう一度送信しても 1 件にする", async ({ page }) => {
	const { sent } = await openComments(page, { sendFailures: 1 });
	await input(page).fill("電波が弱い場所から");
	await page.getByTestId("review-comment-send").click();
	await expect(page.getByTestId("review-comment-send-error")).toBeVisible();
	await expect(input(page)).toHaveValue("電波が弱い場所から");

	await page.getByTestId("review-comment-resend").click();
	await expect(input(page)).toHaveValue("");
	expect(sent).toHaveLength(2);
	expect(sent[1]).toEqual(sent[0]);
});

test("自分のコメントは、確認してから削除できる", async ({ page }) => {
	await openComments(page, { comments: [comment(1), comment(2, { isMine: true })] });
	await page.getByTestId(`review-comment-more-${commentId(2)}`).click();
	await expect(page.getByTestId("review-comment-menu-report")).toHaveCount(0);
	await page.getByTestId("review-comment-menu-delete").click();
	await page.getByTestId("dialog-confirm-button").click();
	await expect(row(page, 2)).toHaveCount(0);
	await page.getByTestId("review-comments-close").click();
	await expect(entry(page)).toHaveText("コメント 1件");
});

test("30 件を超えるコメントは、下まで動かすと続きを読み込む", async ({ page }) => {
	await openComments(page, { comments: Array.from({ length: 35 }, (_, index) => comment(index + 1)) });
	await expect(row(page, 30)).toHaveCount(1);
	await expect(row(page, 35)).toHaveCount(0);
	await page.getByTestId("review-comments-list").evaluate((list) => {
		list.scrollTop = list.scrollHeight;
	});
	await expect(row(page, 35)).toHaveCount(1);
});

test("ログインしていなければ、読むことだけができ、画面を閉じてログインへ進む", async ({ page }) => {
	await openComments(page, { isGuest: true });
	await expect(input(page)).toHaveCount(0);
	await page.getByTestId("review-comments-login").click();
	await expect(page).toHaveURL(/\/auth\/login\?/);
	expect(new URL(page.url()).searchParams.get("next")).toContain("/feed");
	await expect(page.getByTestId("review-comments-sheet")).toHaveCount(0);
});

test("コメントした人をブロックすると一覧から消え、元に戻せる", async ({ page }) => {
	const { blocked } = await openComments(page);
	await page.getByTestId(`review-comment-more-${commentId(3)}`).click();
	await page.getByTestId("review-comment-menu-block").click();
	await page.getByTestId("dialog-action-ok").click();
	await expect(row(page, 3)).toHaveCount(0);
	expect([...blocked]).toEqual([MIO.id]);

	await page.getByTestId("review-comments-undo").click();
	await expect(row(page, 3)).toBeVisible();
	expect([...blocked]).toEqual([]);
});

test("投稿者をブロックすると次の投稿に進み、マイページから取り消せる", async ({ page }) => {
	const { blocked } = await openPost(page);
	await page.getByTestId("dish-action-more").first().click();
	await page.getByTestId("dish-action-block-user").click();
	await page.getByTestId("dialog-action-ok").click();
	await expect(page.getByText(`${WRITER.display_name}のレビュー`)).toHaveCount(0);
	await expect(page.getByText(`${KENTA.display_name}のレビュー`)).toBeVisible();

	await page.goto("/ja-JP/profile");
	await page.getByTestId("settings-blocked-users").click();
	await page.getByTestId(`blocked-user-unblock-${WRITER.id}`).click();
	await page.getByTestId("dialog-action-ok").click();
	await expect(page.getByTestId("blocked-users-empty-state")).toBeVisible();
	expect([...blocked]).toEqual([]);
});

test("投稿が 1 件だけの店舗で投稿者をブロックすると、投稿の画面に留まらない", async ({ page }) => {
	await openPost(page, { hasOnePost: true });
	await page.getByTestId("dish-action-more").first().click();
	await page.getByTestId("dish-action-block-user").click();
	await page.getByTestId("dialog-action-ok").click();
	// URL で直接開いたため、戻る画面が無い。さがす画面へ進む
	await expect(page).toHaveURL(/\/search$/);
	await expect(page.getByTestId("restaurant-feed-empty")).toHaveCount(0);
});

test("お知らせから、投稿とそのコメントを開く。表示できないコメントは、その旨を伝える", async ({ page }) => {
	await mockReviewComments(page, { comments: THREAD });
	await page.goto("/ja-JP/notifications");
	await page.getByTestId("notification-item-comment").click();
	await expect(page.getByText("このコメントは表示できません")).toBeVisible();

	await page.getByTestId("notification-item-reply").click();
	await expect(page).toHaveURL(/\/notifications\/feed\?/);
	await expect(row(page, 3)).toBeVisible();
	await page.getByTestId("review-comments-close").click();
	await expect(page.getByTestId("notification-feed-screen").or(entry(page)).first()).toBeVisible();
});
