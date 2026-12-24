import { device } from "detox";

import { adbSync } from "./adb";
import { waitUntil } from "./waits";

/**
 * ⌨️ ソフトウェアキーボード（IME）を **本当に出すため**のヘルパ（Android 専用）
 *
 * ## なぜ要るのか — 前のテストは «絶対に落ちないテスト» だった
 *
 * `scripts/setup-android-locale.sh` は CI のエミュレータで **IME を全部 disable し、
 * `show_ime_with_hard_keyboard` を 0 にしている**（#1027。日本語 IME の初回セットアップ画面が
 * 画面下半分を覆い、その裏を Detox が可視判定できなかったため）。
 *
 * その状態では **タップしてもキーボードが 1 度も出ない**。
 * #1629 の「価格入力がキーボードに隠れる」を検証したつもりのテストは、
 * キーボードが出ない画面で「入力欄が見えている」を確認しており、**構造上、絶対に落ちなかった**。
 * 実際、テストは緑のままオーナーの実機では隠れ続けていた。
 *
 * ## このヘルパがやること
 *
 * 1. IME を有効化し、`show_ime_with_hard_keyboard` を 1 に戻す（キーボードが出る余地を作る）
 * 2. **本当に出たかを `dumpsys input_method` の `mInputShown` で確かめる**
 *
 * 2 が要点である。1 だけでは «出したつもり» にしかならず、同じ嘘を繰り返す。
 * 出せなかったときは呼び出し側が **テストを失敗させる**こと（黙って素通りさせない）。
 *
 * ## 日本語 IME を使わない
 *
 * #1027 が踏んだのは **日本語 IME のセットアップウィザード**である。ここで有効化するのは
 * ASCII の Latin IME だけで、文字入力は従来どおり `replaceText` を使う
 *（キーボードに «場所を占有させる» のが目的であって、打鍵させるためではない）。
 */

/** Latin IME（AOSP / Google 版のどちらか。イメージによって片方しか無い） */
const LATIN_IME_CANDIDATES = [
	"com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME",
	"com.android.inputmethod.latin/.LatinIME",
];

/**
 * #1629 直前の {@link enableAndroidSoftKeyboard} が何を見て何を選んだか。
 *
 * 失敗メッセージへ **実測値** を載せるために持つ。以前のメッセージは
 * 「エミュレータの IME が無効のままの可能性」と **推測**を書いており、
 * API 35 で落ちたときに次の一手を決められなかった。
 */
let lastEnableAttempt: { available: string[]; target: string | null; enabled: string[] } | null = null;

/** 現在の Detox デバイスに対して adb を実行する。失敗しても例外を投げない */
function adbQuiet(args: string[]): string {
	try {
		// #1579 実体は上限付きの adbSync。**ここで execFileSync を直に呼ばないこと**
		return adbSync(args, {
			/*
			#1629 ⚠️ **maxBuffer を既定（1 MB）のままにしないこと。**
			`dumpsys input_method` の全文は 1 MB を超えることがあり、超えると execFileSync が
			例外を投げる → ここで握り潰されて空文字が返る → «観測できなかった» が
			«キーボードが出ている» と区別できなくなる。実際に 1 度これで素通しした。
			端末側で grep して小さくするのが本筋だが、保険として広げておく。
			*/
			maxBuffer: 16 * 1024 * 1024,
		});
	} catch {
		return "";
	}
}

/**
 * ソフトウェアキーボードが出られる状態にする（Android 専用。iOS では何もしない）。
 *
 * `beforeAll` / `beforeEach` で 1 回呼べばよい。**この関数は «出せる状態にした» までしか保証しない。**
 * 実際に出たかは {@link expectSoftKeyboardShown} で確かめること。
 */
export function enableAndroidSoftKeyboard(): void {
	if (device.getPlatform() !== "android") return;

	// ハードウェアキーボード（エミュレータは既定で有効）が繋がっていても IME を出す
	adbQuiet(["shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "1"]);

	const available = adbQuiet(["shell", "ime", "list", "-a", "-s"]).split(/\s+/).filter(Boolean);
	const target = LATIN_IME_CANDIDATES.find((id) => available.includes(id)) ?? available[0];
	if (!target) {
		lastEnableAttempt = { available, target: null, enabled: [] };
		return;
	}

	adbQuiet(["shell", "ime", "enable", target]);
	adbQuiet(["shell", "ime", "set", target]);

	/*
	#1629 **何をしたのかを覚えておく。** 出なかったときの原因が «候補が 1 つも無い» のか
	«有効化はできたが出ない» のかで、次にやることが正反対になる。
	失敗してから adb を叩き直すことはできない（その頃には端末が落ちている）ので、
	ここで取った実測値を持ち回る。
	*/
	lastEnableAttempt = {
		available,
		target,
		enabled: adbQuiet(["shell", "ime", "list", "-s"]).split(/\s+/).filter(Boolean),
	};
}

/**
 * ソフトウェアキーボードが開かない状態にする（Android 専用。iOS では何もしない）。
 * `fixtures/e2e.ts` が**アプリを起動する直前に毎回**呼ぶ。
 *
 * #1579 【設計】`setup-android-locale.sh` による無効化は、ジョブの最初に 1 回だけ行われ、
 * **最初の試験が始まる前に有効へ戻っている**（run 51671140978・51676330747 で、
 * 無効化の直後は 0 件、最初の起動の直前は 2 件。戻る契機は特定していない）。
 * エミュレータのプロセスが終了し、Detox が代わりのエミュレータを起動した場合も有効である。
 * このため、起動のたびに確認する。
 *
 * キーボードは別のウィンドウなので、覆われた要素も Detox は可視と判定し、タップは**キーボードに届く**。
 * run 51663991383 の再試行では、開いたキーボードの空白キーが「食べたい/食べた」タブと同じ位置にあり、
 * タブへのタップが検索欄への空白の入力になって、画面が切り替わらずに失敗した
 * （失敗時の画面とキーの座標から判断）。
 *
 * キーボードを必要とする spec は、起動した後に {@link enableAndroidSoftKeyboard} を呼ぶ。
 */
export function disableAndroidSoftKeyboard(): void {
	if (device.getPlatform() !== "android") return;

	const enabled = adbQuiet(["shell", "ime", "list", "-s"]).split(/\s+/).filter(Boolean);
	if (enabled.length === 0) return;

	for (const id of enabled) adbQuiet(["shell", "ime", "disable", id]);
	adbQuiet(["shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "0"]);
	console.log(`⌨️ 有効だった IME を無効化しました（${enabled.length} 件）`);
}

/**
 * いまソフトウェアキーボードが表示されているかを読む（Android 専用）。
 *
 * `dumpsys input_method` の `mInputShown=true` が «IME のウィンドウが出ている» の唯一の観測点である。
 * iOS では読む手段が無いので `null` を返す（呼び出し側は判定をスキップする）。
 */
export function isAndroidSoftKeyboardShown(): boolean | null {
	if (device.getPlatform() !== "android") return null;
	/*
	#1629 **端末側で grep して 1 行だけ持ってくる。**
	`dumpsys input_method` の全文は大きく、ホスト側で受けると maxBuffer に当たって
	«観測できなかった» に化ける。欲しいのは `mInputShown=` の 1 行だけである。
	*/
	const line = adbQuiet(["shell", "dumpsys input_method | grep -m 1 mInputShown"]);
	if (!line) return null;
	return /mInputShown=true/.test(line);
}

/** 自動フォーカスによるキーボードが開くのを待つ上限（ms）。開かない環境ではこの時間だけ余分に掛かる */
const AUTOFOCUS_KEYBOARD_TIMEOUT_MS = 3_000;

/** キーボードの表示状態を読む。**読み取れなければ例外を投げる**（«出ていない» と取り違えないため） */
function readAndroidSoftKeyboardShown(): boolean {
	const shown = isAndroidSoftKeyboardShown();
	if (shown === null) {
		throw new Error("ソフトウェアキーボードの状態を読めなかった（adb / dumpsys input_method）。");
	}
	return shown;
}

/**
 * 画面を開いたときに自動で開いたキーボードを、戻る操作で閉じる（Android 専用。iOS では何もしない）。
 *
 * Android では、キーボードが出ている間の戻る操作は**キーボードを閉じるためだけに使われ**、
 * アプリには届かない（OS の標準の動作）。入力欄へ自動でフォーカスする画面で `device.pressBack()` を
 * 1 回だけ送ると、画面が閉じず «戻る操作が効かない» ように見える
 * （実測: https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/51621926009 ）。
 *
 * `setup-android-locale.sh` は IME を無効にするが、それでもキーボードが開く実行がある。
 * 開くかどうかを決めつけず、**表示状態を読んで**、出ているときだけ閉じる。
 *
 * ⚠️ «離脱できるまで何度も戻る» 形にしないこと。戻る操作を画面が受け付けない不具合を見逃す。
 *
 * @失敗時 状態を読めない場合と、戻る操作を送ってもキーボードが閉じない場合は例外を投げる
 */
export async function closeAutofocusedAndroidKeyboard(): Promise<void> {
	if (device.getPlatform() !== "android") return;

	const deadline = Date.now() + AUTOFOCUS_KEYBOARD_TIMEOUT_MS;
	while (!readAndroidSoftKeyboardShown()) {
		if (Date.now() >= deadline) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}

	await device.pressBack();
	await waitUntil(async () => !readAndroidSoftKeyboardShown(), {
		description: "戻る操作でソフトウェアキーボードが閉じること",
	});
}

/**
 * ソフトウェアキーボードが **実際に出ていること** を要求する（Android 専用）。
 *
 * ⚠️ **キーボードが出ていないのに «隠れていない» を確認してはいけない。**
 * それはこのファイル冒頭に書いた «絶対に落ちないテスト» そのものである。
 *
 * @param onMissing 出ていなかったときに投げるエラーメッセージを組み立てる関数
 */
export function expectSoftKeyboardShown(onMissing: () => string): void {
	// iOS は観測手段が無いので素通しする（この関数を «iOS でも守っている» と読まないこと）
	if (device.getPlatform() !== "android") return;

	const shown = isAndroidSoftKeyboardShown();
	/*
	⚠️ #1629 **«読めなかった» を «出ている» 扱いにしないこと。**
	ここを `null` で素通しにしていたため、`dumpsys` の取得に失敗した回が
	そのまま緑になった。読めないなら «守れていない» のだから落とすのが正しい。
	*/
	if (shown === null) {
		throw new Error(
			"ソフトウェアキーボードの状態を読めなかった（adb / dumpsys input_method）。" +
				"出ているかどうか分からないまま «隠れていない» を確認しても意味が無いので落とす。",
		);
	}
	if (!shown) {
		/*
		#1629 **推測ではなく実測を載せる。** API 35 のイメージで «出なかった» とだけ言われても、
		候補が無いのか / 選べたのに出ないのかが分からず、次の一手を決められない。
		（実測: run 33348085300 / API 35 でここに到達した）
		*/
		const a = lastEnableAttempt;
		const detail = a
			? ` [IME: 選んだ=${a.target ?? "(候補なし)"} / 利用可能=${a.available.length}件${
					a.available.length ? `(${a.available.join(",")})` : ""
				} / 有効=${a.enabled.length}件${a.enabled.length ? `(${a.enabled.join(",")})` : ""}]`
			: " [IME: enableAndroidSoftKeyboard() が呼ばれていない]";
		throw new Error(onMissing() + detail);
	}
}
