// 端末に合うストアだけを表示する。判別できない端末では両方を表示したままにする
const agent = navigator.userAgent;
// iPadOS の Safari は Mac と同じ名前を送るため、タッチの有無も見る
if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) {
	document.documentElement.dataset.device = "ios";
} else if (/Android/.test(agent)) {
	document.documentElement.dataset.device = "android";
}
