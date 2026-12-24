const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
class Html extends String {}

/** 文字をすべて無害にして組み立てる。html`…` の入れ子だけがそのまま入る */
export function html(strings, ...values) {
	const text = (value) => {
		if (value === null || value === undefined || value === false) return "";
		if (value instanceof Html) return value.toString();
		if (Array.isArray(value)) return value.map(text).join("");
		return String(value).replace(/[&<>"']/g, (letter) => ESCAPES[letter]);
	};
	return new Html(
		strings.reduce((all, part, index) => all + part + (index < values.length ? text(values[index]) : ""), ""),
	);
}

export const yen = (amount) => `¥${amount.toLocaleString("ja-JP")}`;
export const clock = (value) =>
	new Date(value).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });
export function elapsed(fromMs, nowMs = Date.now()) {
	const minutes = Math.max(0, Math.floor((nowMs - fromMs) / 60_000));
	return minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${String(minutes % 60).padStart(2, "0")}分`;
}
