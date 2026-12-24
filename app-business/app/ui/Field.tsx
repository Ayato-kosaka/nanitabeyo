import { createContext, useContext, useId, type ComponentProps, type ReactNode } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";

type FieldContextValue = { id: string; describedBy: string | undefined; isInvalid: boolean; isRequired: boolean };
const FieldContext = createContext<FieldContextValue | null>(null);

/**
 * 入力欄の外枠。名前は欄の上にいつも出す（入力例で代用しない。打ち始めると何の欄か分からなくなる）。
 * 中に置いた Input / Select などへ、名前・説明・間違いが自動でつながる。
 */
export function Field({
	label,
	hint,
	error,
	isRequired = false,
	showOptional = false,
	aside,
	children,
	className,
}: {
	label: ReactNode;
	hint?: ReactNode;
	/** «何が・どう直すか» を 1 文で */
	error?: string | null;
	isRequired?: boolean;
	showOptional?: boolean;
	aside?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	const t = useT(uiMessages);
	const id = useId();
	const hintId = `${id}-hint`;
	const errorId = `${id}-error`;
	const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
	return (
		<div className={cx("flex flex-col gap-1.5", className)}>
			<div className="flex items-center justify-between gap-2">
				<label htmlFor={id} className="text-body font-semibold text-ink">
					{label}
					{isRequired && <span className="ml-1.5 text-sub font-semibold text-danger">{t("required")}</span>}
					{showOptional && <span className="ml-1.5 text-sub font-normal text-ink-3">{t("optional")}</span>}
				</label>
				{aside}
			</div>
			<FieldContext value={{ id, describedBy, isInvalid: Boolean(error), isRequired }}>{children}</FieldContext>
			{hint && (
				<p id={hintId} className="text-note text-ink-3">
					{hint}
				</p>
			)}
			{error && (
				<p id={errorId} className="text-note font-semibold text-danger">
					{error}
				</p>
			)}
		</div>
	);
}

/** 自作の入力を Field につなぐとき、これを展開して渡す */
export function useFieldProps(
	own: { id?: string; "aria-describedby"?: string; "aria-invalid"?: ComponentProps<"input">["aria-invalid"] } = {},
) {
	const field = useContext(FieldContext);
	return {
		id: own.id ?? field?.id,
		"aria-describedby": own["aria-describedby"] ?? field?.describedBy,
		// Field で包まない欄（表の中など）が、自分で «直す所» だと言えるように
		"aria-invalid": own["aria-invalid"] ?? (field?.isInvalid || undefined),
		"aria-required": field?.isRequired || undefined,
	};
}

export const controlClass = cx(
	"w-full min-h-tap rounded-m border border-line-input bg-surface px-3 text-input text-ink",
	"placeholder:text-ink-disabled aria-invalid:border-danger aria-invalid:border-2",
	"disabled:bg-surface-2 disabled:text-ink-3 [&[readonly]]:bg-surface-2",
);

export function Input({ className, ...rest }: ComponentProps<"input">) {
	return <input {...rest} {...useFieldProps(rest)} className={cx(controlClass, className)} />;
}

/** 中身に合わせて伸びる。短いメモのために大きな箱を置かない */
export function Textarea({ className, rows = 2, ...rest }: ComponentProps<"textarea">) {
	return (
		<textarea
			{...rest}
			{...useFieldProps(rest)}
			rows={rows}
			className={cx(controlClass, "field-sizing-content resize-none py-2.5 leading-body", className)}
		/>
	);
}

/** 単位や記号を欄の中に付ける（«名» «分» «円»） */
export function InputWithUnit({ unit, className, ...rest }: ComponentProps<"input"> & { unit: string }) {
	return (
		<div className={cx("relative", className)}>
			<Input {...rest} className="pr-12 text-right" />
			<span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-body text-ink-3">
				{unit}
			</span>
		</div>
	);
}
