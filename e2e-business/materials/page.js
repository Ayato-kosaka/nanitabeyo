(() => {
	const all = (query, root = document) => [...root.querySelectorAll(query)];
	const chapters = all(".ch");
	const buttons = all(".filter button");

	// フロントエンドの絞り込み
	const filter = (key) => {
		for (const button of buttons) button.setAttribute("aria-pressed", button.dataset.f === key);
		for (const chapter of chapters) chapter.hidden = key !== "all" && chapter.dataset.ch !== key;
		for (const intro of all("[data-intro]")) intro.hidden = key !== "all";
	};
	for (const button of buttons) {
		button.addEventListener("click", () => {
			filter(button.dataset.f);
			scrollTo({
				top: button.dataset.f === "all" ? 0 : document.querySelector(".filter").offsetTop,
				behavior: "instant",
			});
		});
	}

	// 画像の拡大。左右の矢印のキーで、表示中の章の画像を順に表示する
	const dialog = document.querySelector("dialog");
	const image = dialog.querySelector("img");
	let list = [];
	let at = 0;
	const show = (index) => {
		at = (index + list.length) % list.length;
		const shot = list[at];
		const small = shot.querySelector("img");
		for (const name of ["src", "width", "height", "alt"]) image.setAttribute(name, small.getAttribute(name));
		image.className = shot.classList.contains("pc") ? "pc" : "phone";
		dialog.querySelector("b").textContent = shot.dataset.title;
		dialog.querySelector("span").textContent = shot.dataset.text;
		dialog.style.setProperty("--c", getComputedStyle(shot).getPropertyValue("--c"));
		dialog.querySelector(".big").scrollTo(0, 0);
	};
	const actions = { prev: () => show(at - 1), next: () => show(at + 1), close: () => dialog.close() };
	for (const shot of all(".shot")) {
		shot.addEventListener("click", () => {
			list = all(".ch:not([hidden]) .shot");
			dialog.showModal();
			show(list.indexOf(shot));
		});
	}
	dialog.addEventListener("click", (event) => actions[event.target.dataset.a]?.());
	dialog.addEventListener("keydown", (event) => {
		const action = { ArrowLeft: "prev", ArrowRight: "next" }[event.key];
		if (!action) return;
		event.preventDefault();
		actions[action]();
	});
	dialog.addEventListener("close", () => list[at]?.focus());

	// 動画は、同時に 1 本だけ再生する
	document.addEventListener(
		"play",
		(event) => {
			for (const video of all("video")) if (video !== event.target) video.pause();
		},
		true,
	);
})();
