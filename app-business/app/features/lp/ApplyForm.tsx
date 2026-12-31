import { LEAD_PRIVACY_VERSION } from "@shared/contracts/leads";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "../../lib/cx";
import { env } from "../../lib/env";
import { ctaClass } from "./parts";
import { LEAD_TYPES } from "./site/ui";

/**
 * #2194 お問い合わせと申込みのフォーム。動きは public/lp.js、文言はここの data 属性が持つ。
 *
 * 【設計】紹介のページは React を載せない。フォーム 1 つのために画面の部品一式を読ませると、最初の表示が遅くなる。
 * lp.js が動くまで送信ボタンは無効にする。動かないまま送信すると、入力した連絡先が URL に付いてしまう。
 */
const inputClass =
	"mt-2 block w-full rounded-m border border-line-input bg-surface px-3 text-input aria-invalid:border-2 aria-invalid:border-danger";

const Requirement = ({ isRequired = false }) => (
	<span className={cx("text-note", isRequired ? "font-bold text-danger" : "font-normal text-ink-3")}>
		{isRequired ? "必須" : "任意"}
	</span>
);

function LeadField({
	name,
	label,
	isRequired,
	hint,
	children,
}: {
	name: string;
	label: string;
	isRequired?: boolean;
	hint?: string;
	children: (props: { id: string; name: string; "aria-describedby": string }) => ReactNode;
}) {
	const id = `lead-${name}`;
	return (
		<div>
			<label htmlFor={id} className="flex items-center gap-2 font-bold">
				{label}
				<Requirement isRequired={isRequired} />
			</label>
			{hint && (
				<p id={`${id}-hint`} className="text-note text-ink-3">
					{hint}
				</p>
			)}
			{children({ id, name, "aria-describedby": hint ? `${id}-hint ${id}-error` : `${id}-error` })}
			<p id={`${id}-error`} hidden className="mt-1 whitespace-pre-line text-note font-bold text-danger" />
		</div>
	);
}

const text = (props: ComponentProps<"input"> & Record<`data-${string}`, string>) => (
	<input {...props} className={cx(inputClass, "h-12")} />
);

export function ApplyForm() {
	return (
		<div>
			<form
				id="lead-form"
				noValidate
				data-endpoint={`${env.apiBaseUrl}/v1/business/leads`}
				data-privacy={LEAD_PRIVACY_VERSION}
				data-sending="送信しています"
				data-offline="インターネットに接続されていないため、送信できませんでした。入力した内容は残っています。接続を確認してから、再度送信してください。"
				data-failed="送信できませんでした。入力した内容は残っています。時間をおいて、再度送信してください。"
				data-busy="短い時間に送信が続いたため、受け付けられませんでした。1時間ほどおいて、再度送信してください。"
				data-invalid="入力内容を確認してください。"
				className="grid gap-6">
				<div>
					<label htmlFor="lead-type" className="font-bold">
						ご用件
					</label>
					<div className="select">
						<select id="lead-type" className={cx(inputClass, "h-12 appearance-none pr-12")}>
							{Object.entries(LEAD_TYPES).map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
					</div>
					<p hidden className="mt-2 font-bold">
						見積もりの条件: <span id="lead-conditions" />
					</p>
				</div>
				<LeadField name="storeName" label="店舗名" isRequired>
					{(props) =>
						text({
							...props,
							required: true,
							maxLength: 100,
							autoComplete: "organization",
							"data-required": "店舗名を入力してください。",
							"data-invalid": "店舗名は、URL を含めずに100文字以内で入力してください。",
						})
					}
				</LeadField>
				<LeadField name="contactName" label="お名前" isRequired>
					{(props) =>
						text({
							...props,
							required: true,
							maxLength: 50,
							autoComplete: "name",
							"data-required": "お名前を入力してください。",
							"data-invalid": "お名前は、50文字以内で入力してください。",
						})
					}
				</LeadField>
				<LeadField name="email" label="メールアドレス" isRequired>
					{(props) =>
						text({
							...props,
							type: "email",
							required: true,
							maxLength: 254,
							inputMode: "email",
							autoComplete: "email",
							"data-required": "メールアドレスを入力してください。",
							"data-invalid": "メールアドレスの形式を確認してください。\n例: name@example.com",
						})
					}
				</LeadField>
				<LeadField name="phone" label="電話番号" hint="電話での連絡を希望する場合に入力してください。">
					{(props) =>
						text({
							...props,
							type: "tel",
							maxLength: 30,
							inputMode: "tel",
							autoComplete: "tel",
							"data-invalid": "電話番号を、市外局番から入力してください。\n例: 03-1234-5678",
						})
					}
				</LeadField>
				<LeadField
					name="message"
					label="ご相談の内容"
					hint="席の数や、使用中のPOS・グルメサイト・予約台帳の名称などを入力してください。">
					{(props) => (
						<textarea
							{...props}
							rows={4}
							maxLength={800}
							data-invalid="ご相談の内容は、800文字以内で入力してください。"
							className={cx(inputClass, "py-3")}
						/>
					)}
				</LeadField>
				{/* 自動投稿だけが入力する欄。読み上げと Tab の移動からは外す */}
				<div aria-hidden="true" className="absolute left-[-9999px]">
					<label>
						Website
						<input name="website" tabIndex={-1} autoComplete="off" />
					</label>
				</div>
				<div>
					<label className="flex min-h-tap items-start gap-3">
						<input
							id="lead-hasConsented"
							name="hasConsented"
							type="checkbox"
							required
							aria-describedby="lead-hasConsented-error"
							data-required="個人情報の取扱いに同意する場合は、チェックを入れてください。"
							className="mt-0.5 size-6 shrink-0 accent-ink"
						/>
						<span>
							個人情報の取扱いに
							{/* 狭い画面で「必須」だけが次の行に残らないよう、まとめて改行する */}
							<span className="whitespace-nowrap">
								同意します。 <Requirement isRequired />
							</span>
						</span>
					</label>
					<p id="lead-hasConsented-error" hidden className="mt-1 text-note font-bold text-danger" />
					<p className="mt-1 text-note text-ink-3">
						入力した情報は、お問い合わせ・申込みへの回答と導入の相談にのみ利用し、受付から1年で削除します。
						<a href="/privacy" className="inline-block font-bold text-ink underline underline-offset-4">
							個人情報の取扱いを確認する
						</a>
					</p>
				</div>
				<p id="lead-problem" role="alert" hidden className="rounded-m bg-danger-tint p-4 font-bold text-danger" />
				<div>
					<button type="submit" disabled className={cx(ctaClass, "w-full disabled:opacity-60 md:w-auto md:min-w-60")}>
						送信する
					</button>
					<noscript>
						<p className="mt-3 font-bold text-danger">
							このフォームの送信には JavaScript が必要です。ブラウザの設定で有効にしてください。
						</p>
					</noscript>
				</div>
			</form>
			<div id="lead-done" hidden tabIndex={-1} className="rounded-l border border-line-strong p-6">
				<h3 className="text-h3 font-bold">送信を受け付けました</h3>
				<p className="mt-2">
					担当者が内容を確認し、入力したメールアドレス宛てに連絡します。自動返信のメールは送信していません。
				</p>
			</div>
		</div>
	);
}
