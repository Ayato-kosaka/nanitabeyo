// 端末に合うストアだけを表示する。判別できない端末では両方を表示したままにする
const agent = navigator.userAgent;
// iPadOS の Safari は Mac と同じ名前を送るため、タッチの有無も見る
if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) {
	document.documentElement.dataset.device = "ios";
} else if (/Android/.test(agent)) {
	document.documentElement.dataset.device = "android";
}

const pick = document.querySelector(".pick");
// 選択した時に待たせないよう、料理の写真に触れた時点でほかの画面を読み込む
for (const name of ["pointerenter", "touchstart", "focusin"])
	pick?.addEventListener(
		name,
		() => pick.querySelectorAll(".phone img").forEach((image) => (image.loading = "eager")),
		{ once: true, passive: true },
	);
pick?.addEventListener("change", ({ target }) =>
	document.dispatchEvent(new CustomEvent("lp", { detail: { name: "demo_action", id: target.value } })),
);
