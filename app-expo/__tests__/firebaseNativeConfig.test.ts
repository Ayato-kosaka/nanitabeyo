import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * iOS のビルドが、React Native Firebase の設定（`app-expo/firebase.json`）を読み込めること。
 *
 * React Native Firebase は iOS のビルド中に `ios_config.sh` を実行し、`ios/` の親から順に
 * `firebase.json` を探す。見つけた内容は `ruby -e "… JSON.parse('<内容>') …"` へそのまま展開するため、
 * **一重引用符を含む JSON を見つけると、正しい JSON でもビルドが失敗する**。
 * リポジトリ直下の `firebase.json` は Firebase Hosting の設定で、CSP（`default-src 'self'`）が一重引用符を
 * 含む。`app-expo/firebase.json` を先に見つけさせて、2 つの設定を分ける。
 *
 * 引用符の有無だけでなく、ビルドで動くスクリプトそのものを実行して確かめる（ruby と python3 が必要）。
 */
const APP_ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(path.dirname(require.resolve("@react-native-firebase/app/package.json")), "ios_config.sh");

describe("React Native Firebase の設定", () => {
	it("app-expo/firebase.json があり、一重引用符を含まない", () => {
		expect(readFileSync(path.join(APP_ROOT, "firebase.json"), "utf8")).not.toContain("'");
	});

	it("iOS のビルドのスクリプトが成功する", () => {
		const products = mkdtempSync(path.join(tmpdir(), "firebase-config-"));
		try {
			mkdirSync(path.join(products, "app"));
			const output = execFileSync("bash", [SCRIPT], {
				encoding: "utf8",
				env: {
					...process.env,
					PROJECT_DIR: path.join(APP_ROOT, "ios"),
					BUILT_PRODUCTS_DIR: products,
					INFOPLIST_PATH: "app/Info.plist",
					DWARF_DSYM_FOLDER_PATH: products,
					DWARF_DSYM_FILE_NAME: "app.dSYM",
				},
			});
			expect(output).toContain(`firebase.json found at ${path.join(APP_ROOT, "firebase.json")}`);
			expect(output).toContain("RNFB build script finished");
		} finally {
			rmSync(products, { recursive: true, force: true });
		}
	});
});
