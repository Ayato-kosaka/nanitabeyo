/**
 * #2197 «PR» の表示が、ほかの人の投稿を表示するすべての画面にあることを固定する。
 *
 * お店から報酬や無料の提供を受けた投稿は、どの画面で見ても «PR» と分からなければならない（景品表示法）。
 * 投稿の写真を描く画面を新しく追加したら、この検査が落ちる。`PrBadge`（一覧）か `PrButton`（全画面）を置くこと。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");
/** 投稿の写真・動画を描いていると判断する語。サムネイル・全画面の素材・記録の一覧の共通関数 */
const DRAWS_POST = /thumbnailImageUrl|mediaImageUrl|\.mediaUrl\b|resolveMyDishThumbnail\(/;
/** 描いてはいるが、表示が要らない所と、その理由 */
const EXEMPT: Record<string, string> = {
	"app/[locale]/(tabs)/notifications/index.tsx": "自分の投稿へのお知らせで、出るのは自分の写真のみ",
	"app/[locale]/(tabs)/posts.tsx": "写真は DishMediaFeed が描く",
	"components/collapsible-tabs/GridList.tsx": "カードの中身は呼び出し側が描く",
	"features/booking/components/StoreLine.tsx": "店舗名の横の小さな写真で、投稿としては見せない",
	"features/dishMedia/components/DishMediaMap.tsx": "写真は DishMediaContent が描く。地図のピンは店舗の位置",
	"features/dishMedia/components/ExternalEmbedPlayer.tsx": "DishMediaContent の中で再生する",
	"features/map/components/ReviewForm.tsx": "自分が投稿する写真の確認",
	"features/myDishes/components/myDishCard.tsx": "カレンダーと地図のピンの画像を選ぶ関数",
	"features/restaurant/components/SelectedRestaurantDetails.tsx":
		"店舗名の横の小さな写真で、投稿としては見せない。投稿の格子は RestaurantReviewsTab が描く",
};

const listScreens = (directory: string): string[] =>
	readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
		const path = `${directory}/${entry.name}`;
		if (entry.isDirectory()) return listScreens(path);
		return /(?<!\.test)\.tsx$/.test(entry.name) ? [path] : [];
	});
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const screens = ["app", "components", "features"].flatMap(listScreens).filter((path) => DRAWS_POST.test(read(path)));

describe("PR の表示", () => {
	it("投稿の写真を描く画面は、すべて PR を表示する", () => {
		const missing = screens.filter((path) => !(path in EXEMPT) && !/<Pr(Badge|Button)\b/.test(read(path)));
		expect(missing).toEqual([]);
	});

	it("店舗詳細の投稿の格子と、全画面の再生にも表示する", () => {
		expect(read("features/map/components/tabs/RestaurantReviewsTab.tsx")).toContain("<PrBadge");
		expect(read("features/dishMedia/components/DishMediaContent.tsx")).toContain("<PrButton");
	});

	it("対象外の一覧に、無くなったファイルを残さない", () => {
		expect(Object.keys(EXEMPT).filter((path) => !screens.includes(path))).toEqual([]);
	});
});
