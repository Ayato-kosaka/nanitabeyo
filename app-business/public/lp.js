/**
 * #2194 店舗向けサイトの動き。文言は HTML にある。どのページでも、動かす対象が無い処理は何もしない。
 *
 * 【設計】申込みの id はページを開いたときに 1 つだけ作る。返事が届かずに送信し直しても、申込みは 1 件になる。
 * 入力した内容は、画面の外（URL・端末の保存領域・ログ）へ出さない。
 */
import { newId, referrerHost } from "./lp-measure.js";

/** トップページに移動したページ。広告の計測の値を付けたまま移動する（lp-measure.js がリンクに付ける） */
const moved = document.getElementById("moved");
if (moved) location.replace(moved.href);

const isCalm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const behavior = isCalm ? "instant" : "smooth";
const toNumber = (text) => Number(text.replace(/,/g, ""));
const toText = (value) => value.toLocaleString("ja-JP");
const pressed = (group) => [...group.children].findIndex((button) => button.classList.contains("is-on"));

// 同じページの中の移動では画面が切り替わらないため、メニューを閉じる
const menu = document.getElementById("menu");
menu?.addEventListener("click", ({ target }) => {
	if (target.closest("a")) menu.open = false;
});

// 「すべて表示する」で開いた内容を閉じ、開いた位置へ戻る
document.addEventListener("click", ({ target }) => {
	const close = target.closest(".close-button");
	if (close) {
		const details = close.closest("details");
		details.open = false;
		details.querySelector("summary").focus({ preventScroll: true });
		details.parentElement.scrollIntoView({ block: "start", behavior });
	}
	target.closest(".more-button")?.parentElement.classList.toggle("is-all");
});

startCarousel(document.getElementById("solve-tabs"), document.getElementById("solve-items"));
for (const element of document.querySelectorAll("[data-price]")) startSimulation(element);
startBottomBar(document.getElementById("bottom-bar"));
startForm(document.getElementById("lead-form"));

/** 横に並べた項目と、上の見出し。マウスでは、つかんで動かせる */
function startCarousel(tabs, items) {
	if (!tabs || !items) return;
	const buttons = [...tabs.children];
	const cards = [...items.children];
	const leftOf = (index) => cards[index].offsetLeft - cards[0].offsetLeft;
	const current = () => {
		if (items.scrollLeft + items.clientWidth >= items.scrollWidth - 4) return cards.length - 1;
		const gaps = cards.map((_, index) => Math.abs(leftOf(index) - items.scrollLeft));
		return gaps.indexOf(Math.min(...gaps));
	};
	const mark = () => {
		const active = current();
		buttons.forEach((button, index) => {
			button.classList.toggle("is-on", index === active);
			button.setAttribute("aria-pressed", String(index === active));
		});
	};
	items.addEventListener("scroll", mark, { passive: true });
	buttons.forEach((button, index) => {
		button.addEventListener("click", () => items.scrollTo({ left: leftOf(index), behavior }));
	});
	mark();

	let grabbed = null;
	items.addEventListener("dragstart", (event) => event.preventDefault());
	items.addEventListener("pointerdown", (event) => {
		if (event.pointerType !== "mouse") return;
		grabbed = { x: event.clientX, left: items.scrollLeft };
		items.style.scrollSnapType = "none";
	});
	items.addEventListener("pointermove", (event) => {
		if (grabbed) items.scrollLeft = grabbed.left + grabbed.x - event.clientX;
	});
	const release = () => {
		if (!grabbed) return;
		grabbed = null;
		items.scrollTo({ left: leftOf(current()), behavior });
		setTimeout(() => (items.style.scrollSnapType = ""), 400);
	};
	items.addEventListener("pointerup", release);
	items.addEventListener("pointerleave", release);
}

/** 料金シミュレーション。金額は data-price（連携なし・サイトコントローラーあり・POS 連携あり・両方あり）から読む */
function startSimulation(element) {
	const prices = element.dataset.price.split(" ").map(toNumber);
	const groups = [...element.querySelectorAll("[data-sim]")];
	const count = element.querySelector("output");
	const out = (name) => element.querySelector(`[data-sim-out=${name}]`);
	const render = () => {
		const [pos, site] = groups.map(pressed);
		const stores = Number(count.textContent);
		const each = prices[pos * 2 + site];
		const mark = site ? element.dataset.provisional : "";
		for (const place of element.querySelectorAll("[data-sim-mark]")) place.textContent = mark;
		out("total").textContent = toText(each * stores);
		out("tax").textContent = toText(Math.round(each * stores * 1.1));
		out("formula").textContent = `${toText(each)}円${mark} × ${stores}店舗`;
		const checked = [pos && "POS", site && "グルメサイト"].filter(Boolean);
		out("check").hidden = checked.length === 0;
		out("check").textContent = `対応する${checked.join("・")}かどうかを、お申し込み後に当社が確認します。`;
		// 準備中の連携を選択した場合は、利用開始日の代わりに、準備中であることを表示する
		const preparing = [pos, site].flatMap((isChosen, at) => (isChosen && groups[at].dataset.soon) || []);
		out("start").hidden = preparing.length > 0;
		if (!out("soon")) return;
		out("soon").hidden = preparing.length === 0;
		out("soon").firstElementChild.textContent = preparing.join("と");
	};
	// スマートフォンでは、計算の欄を料金の節の中に折りたたむ。ほかの節のリンクから移動した時は、開いて表示する
	const fold = element.closest(".fold");
	if (fold) {
		const open = () => (fold.open = true);
		for (const link of document.querySelectorAll(`a[href="#${fold.id}"]`)) link.addEventListener("click", open);
		if (["#sim", `#${fold.id}`].includes(location.hash) && element.closest(".lp").checkVisibility()) {
			open();
			// #sim は、パソコンだけにある節
			location.replace(`#${fold.id}`);
		}
	}
	for (const button of element.querySelectorAll("[data-step]"))
		button.addEventListener("click", () => {
			count.textContent = Math.min(99, Math.max(1, Number(count.textContent) + Number(button.dataset.step)));
			render();
		});
	for (const group of groups)
		group.addEventListener("click", ({ target }) => {
			const chosen = target.closest("button");
			if (!chosen) return;
			for (const button of group.children) {
				button.classList.toggle("is-on", button === chosen);
				button.setAttribute("aria-pressed", String(button === chosen));
			}
			render();
		});
	render();
}
/** 申込みに添える、シミュレーションの条件。金額は含めない */
const conditionsOf = (element) =>
	[
		`店舗数 ${element.querySelector("output").textContent}店舗`,
		...[...element.querySelectorAll("[data-sim]")].map(
			(group) => `${group.getAttribute("aria-label")} ${group.children[pressed(group)].textContent}`,
		),
	].join("、");

/** 最初の画面と、その下の説明文のボタンが見えなくなってから表示し、お問い合わせの節より後では表示しない */
function startBottomBar(bar) {
	const first = document.getElementById("before-bar");
	const last = document.getElementById("contact");
	if (!bar || !first || !last) return;
	// 固定するボタンと同じ操作のボタンが、本文にある間は、重ねて表示しない
	const targets = [...bar.children].map((link) => link.dataset.lpId.replace("fixed-", ""));
	// 図の全体がリンクの場合は、ボタンの外側の要素に、行き先の名前がある
	const same = [...document.querySelectorAll("main .lp-sp .btn")].filter((button) =>
		targets.includes(button.closest("[data-lp-id]")?.dataset.lpId),
	);
	const isInView = (link) => {
		const { top, bottom } = link.getBoundingClientRect();
		return bottom > 56 && top < innerHeight;
	};
	const update = () => {
		const isPast = first.getBoundingClientRect().bottom < 56;
		const isBefore = last.getBoundingClientRect().top >= innerHeight - bar.offsetHeight;
		bar.classList.toggle("is-shown", isPast && isBefore && !same.some(isInView));
	};
	addEventListener("scroll", update, { passive: true });
	addEventListener("resize", update);
	update();
}

function startForm(form) {
	const done = document.getElementById("lead-done");
	const problem = document.getElementById("lead-problem");
	if (!form || !done || !problem) return;
	const id = newId();
	const submit = form.querySelector("button[type=submit]");
	const label = submit.textContent;
	const fields = [...form.querySelectorAll("[aria-describedby]")];
	const touched = new Set();
	let isSending = false;

	// ご用件は、選択されたボタンに合わせる。ほかのページからは、URL の type で受け取る
	const type = document.getElementById("lead-type");
	const conditions = document.getElementById("lead-conditions");
	const setType = (value, simulated) => {
		if (![...type.options].some((option) => option.value === value)) return;
		type.value = value;
		conditions.textContent = simulated ? conditionsOf(simulated) : "";
		conditions.parentElement.hidden = !simulated;
	};
	type.addEventListener("change", () => setType(type.value));
	setType(new URLSearchParams(location.search).get("type"));
	// スマートフォンでは、ご用件を選択するまでフォームを表示しない。一度表示した後は、ほかの節へ移動しても閉じない
	const open = () => form.closest(".join").classList.add("is-open");
	if (location.hash === "#join") open();
	document.addEventListener("click", ({ target }) => {
		const link = target.closest("[data-lead-type]");
		if (!link) return;
		setType(link.dataset.leadType, link.closest("[data-price]"));
		open();
	});

	const messageOf = (field) => {
		const value = field.type === "checkbox" ? field.checked : field.value.trim();
		if (!value) return field.required ? field.dataset.required : "";
		if (field.type === "email" && !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value)) return field.dataset.invalid;
		if (field.type === "tel") {
			// 全角の数字も受け付ける
			const digits = value.normalize("NFKC").replace(/\D/g, "");
			if (digits.length < 8 || digits.length > 15) return field.dataset.invalid;
		}
		return "";
	};
	const show = (field, message) => {
		const target = document.getElementById(`${field.id}-error`);
		target.textContent = message;
		target.hidden = !message;
		if (message) field.setAttribute("aria-invalid", "true");
		else field.removeAttribute("aria-invalid");
	};
	const record = (name, id) => document.dispatchEvent(new CustomEvent("lp", { detail: { name, id } }));
	const report = (message) => {
		problem.textContent = message;
		problem.hidden = !message;
	};
	const setSending = (value) => {
		isSending = value;
		submit.textContent = value ? form.dataset.sending : label;
		submit.setAttribute("aria-disabled", String(value));
	};

	// 一度間違いを示した欄は、直した時点で表示を消す。入力の途中では間違いを示さない
	form.addEventListener("input", ({ target }) => {
		record("form_start");
		if (touched.has(target)) show(target, messageOf(target));
	});
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		if (isSending) return;
		report("");
		const wrong = fields.filter((field) => {
			const message = messageOf(field);
			show(field, message);
			touched.add(field);
			return message;
		});
		// 記録するのは項目の名前だけ。入力した内容は渡さない
		for (const field of wrong) record("form_error", field.name);
		if (wrong.length > 0) return wrong[0].focus();
		if (!navigator.onLine) return report(form.dataset.offline);
		setSending(true);
		let response = null;
		try {
			response = await fetch(form.dataset.endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(leadOf()),
				signal: AbortSignal.timeout(20_000),
			});
		} catch {
			// 下でまとめて案内する
		}
		setSending(false);
		if (response?.ok) {
			record("lead_submit");
			return finish();
		}
		if (!response) return report(navigator.onLine ? form.dataset.failed : form.dataset.offline);
		if (response.status === 429) return report(form.dataset.busy);
		if (response.status !== 400 && response.status !== 422) return report(form.dataset.failed);
		const body = await response.json().catch(() => null);
		const names = (body?.details?.issues ?? body?.error?.details?.issues ?? []).map((issue) => issue.path);
		const refused = fields.filter((field) => names.includes(field.name));
		for (const field of refused) show(field, field.dataset.invalid ?? field.dataset.required);
		report(form.dataset.invalid);
		refused[0]?.focus();
	});
	submit.disabled = false;

	function leadOf() {
		const values = new FormData(form);
		const read = (name) => String(values.get(name) ?? "").trim();
		const params = new URLSearchParams(location.search);
		const utm = {};
		for (const key of ["source", "medium", "campaign", "term", "content"]) {
			const value = params.get(`utm_${key}`)?.trim().slice(0, 100);
			if (value) utm[key] = value;
		}
		return {
			id,
			storeName: read("storeName"),
			contactName: read("contactName"),
			email: read("email"),
			phone: read("phone") || null,
			message: messageWithType(),
			hasConsented: true,
			privacyVersion: form.dataset.privacy,
			landingPath: location.pathname,
			referrerHost: referrerHost(),
			utm,
			website: read("website"),
			elapsedMs: Math.min(Math.round(performance.now()), 604_800_000),
		};
	}
	/** 用件の種別を受け取る項目が API に無いため、ご相談の内容の先頭に書く */
	function messageWithType() {
		const lines = [
			`ご用件: ${type.selectedOptions[0].textContent}`,
			conditions.textContent && `見積もりの条件: ${conditions.textContent}`,
			String(new FormData(form).get("message") ?? "").trim(),
		];
		return lines.filter(Boolean).join("\n");
	}
	function finish() {
		form.hidden = true;
		form.reset();
		done.hidden = false;
		done.focus();
		done.scrollIntoView({ block: "center" });
	}
}
