/**
 * #2194 店の電話番号（E.164 で保存してある）を、その国の人が読める書き方へ直す。
 *
 * `+81368251234` → `03-6825-1234`。日本の市外局番は 2〜5 桁で、どこで区切るかは
 * 番号計画の表を引かないと決まらない（`0471234567` は `04-7123-4567`、
 * `0997123456` は `0997-12-3456`）。表を自前で持つと改定のたびに古くなるので、
 * 番号計画をデータとして持っている libphonenumber に任せる。
 *
 * 【設計】ライブラリを使う直前に読む。番号計画のデータが 100KB を超えるため、
 * 電話を出さない処理（API の起動・ほかの口）に読み込みの時間を払わせない。
 */
type PhoneLibrary = typeof import("libphonenumber-js");

let library: PhoneLibrary | null | undefined;

function loadLibrary(): PhoneLibrary | null {
	if (library === undefined) {
		try {
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			library = require("libphonenumber-js") as PhoneLibrary;
		} catch {
			// 依存に入っていない実行環境でも、番号そのものは出す（区切りの無い表記へ落ちるだけ）
			library = null;
		}
	}
	return library;
}

/** 国番号つきの番号として読める最低限の形。国番号は 0 で始まらない */
const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

/**
 * 表示用の番号を返す。**番号計画に合わない番号は null**（押しても掛からない番号を店の
 * 電話として出さない）。
 *
 * 日本以外の番号は国際表記にする。国内表記（`02-555-1234`）だけを見せると、
 * 日本の番号と見分けが付かない。
 */
export function formatPhoneForDisplay(e164: string): string | null {
	if (!E164_PATTERN.test(e164)) return null;

	const lib = loadLibrary();
	if (!lib) return e164.startsWith("+81") ? `0${e164.slice(3)}` : e164;

	const parsed = lib.parsePhoneNumberFromString(e164);
	if (!parsed?.isValid()) return null;
	return parsed.countryCallingCode === "81" ? parsed.formatNational() : parsed.formatInternational();
}
