import { Delete } from "lucide-react";
import { useEffect } from "react";
import { cx } from "../lib/cx";
import { useT } from "../lib/i18n";
import { uiMessages } from "./messages";

/** 数字の並び。PIN と電話番号に使う。端末のキーボードを出さないので、台帳が隠れない */
export function PinPad({
	label,
	length,
	value,
	onChange,
	isInvalid,
}: {
	label: string;
	length: number;
	value: string;
	onChange: (value: string) => void;
	isInvalid?: boolean;
}) {
	const t = useT(uiMessages);
	const press = (digit: string) => value.length < length && onChange(value + digit);
	useEffect(() => {
		// 外付けのキーボードとテンキーでも打てるようにする
		const onKeyDown = (event: KeyboardEvent) => {
			if (/^\d$/.test(event.key)) press(event.key);
			else if (event.key === "Backspace") onChange(value.slice(0, -1));
		};
		addEventListener("keydown", onKeyDown);
		return () => removeEventListener("keydown", onKeyDown);
	});
	const key =
		"flex h-16 items-center justify-center rounded-m border border-line-input bg-surface text-figure font-semibold hover-fine:bg-surface-2 active:bg-surface-3";
	return (
		<div role="group" aria-label={label} className="mx-auto flex w-[264px] flex-col gap-5">
			<div
				role="status"
				aria-label={`${label} ${value.length}/${length}`}
				className="flex h-6 items-center justify-center gap-4">
				{Array.from({ length }, (_, index) => (
					<span
						key={index}
						className={cx(
							"size-3.5 rounded-full border-2",
							isInvalid ? "border-danger" : "border-ink",
							index < value.length && (isInvalid ? "bg-danger" : "bg-ink"),
						)}
					/>
				))}
			</div>
			<div className="grid grid-cols-3 gap-2">
				{["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
					<button key={digit} type="button" className={key} onClick={() => press(digit)}>
						{digit}
					</button>
				))}
				<span />
				<button type="button" className={key} onClick={() => press("0")}>
					0
				</button>
				<button
					type="button"
					aria-label={t("pinDelete")}
					className="flex h-16 items-center justify-center rounded-m hover-fine:bg-surface-2"
					onClick={() => onChange(value.slice(0, -1))}>
					<Delete aria-hidden className="size-6" />
				</button>
			</div>
		</div>
	);
}
