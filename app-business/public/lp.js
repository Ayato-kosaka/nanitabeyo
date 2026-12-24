/**
 * #2194 店舗向けサイトの申込みフォーム。文言は HTML の data 属性にある。
 *
 * 【設計】id はページを開いたときに 1 つだけ作る。返事が届かずに送信し直しても、申込みは 1 件になる。
 * 入力した内容は、画面の外（URL・端末の保存領域・ログ）へ出さない。
 */
const form = document.getElementById("lead-form");
const done = document.getElementById("lead-done");
const problem = document.getElementById("lead-problem");
if (form && done && problem) {
	const id = newId();
	const submit = form.querySelector("button[type=submit]");
	const label = submit.textContent;
	const fields = [...form.querySelectorAll("[aria-describedby]")];
	const touched = new Set();
	let isSending = false;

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
		if (response?.ok) return finish();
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
			message: read("message") || null,
			hasConsented: true,
			privacyVersion: form.dataset.privacy,
			landingPath: location.pathname,
			referrerHost: referrerHost(),
			utm,
			website: read("website"),
			elapsedMs: Math.min(Math.round(performance.now()), 604_800_000),
		};
	}
	function finish() {
		form.hidden = true;
		form.reset();
		done.hidden = false;
		done.focus();
		done.scrollIntoView({ block: "center" });
	}
}

function referrerHost() {
	try {
		const { host } = new URL(document.referrer);
		return host === location.host ? null : host;
	} catch {
		return null;
	}
}
/** randomUUID は https でだけ使える */
function newId() {
	if (crypto.randomUUID) return crypto.randomUUID();
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}
