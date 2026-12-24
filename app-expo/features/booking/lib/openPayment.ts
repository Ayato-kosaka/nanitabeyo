import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { openExternalUrl } from "@/lib/openExternalUrl";

/**
 * カードの手続きの画面（店向けの web の /pay/:token）を開く。閉じたら返る。
 *
 * 【設計】アプリではアプリ内のブラウザで開く。別のアプリへ移ると、手続きのあとに予約の画面へ戻れない人が出る。
 * カード番号を入れる画面そのものは、アプリの中に作らない（決済の会社の画面だけが番号に触れる）。
 */
export async function openPayment(url: string): Promise<void> {
	if (Platform.OS === "web") return openExternalUrl(url);
	await WebBrowser.openBrowserAsync(url, {
		dismissButtonStyle: "close",
		presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
	});
}
