import { X } from "lucide-react";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, ChipMultiGroup, Input } from "../../../ui";
import { bookingMessages } from "./messages";

/** よくある言葉は押すだけ、無い言葉は打って足す（アレルギー・札） */
export function WordPicker({
	label,
	common,
	value,
	onChange,
	otherLabel,
}: {
	label: string;
	common: readonly string[];
	value: readonly string[];
	onChange: (value: readonly string[]) => void;
	/** 一覧に無いものを打つ欄の名前 */
	otherLabel: string;
}) {
	const t = useT(bookingMessages);
	const [text, setText] = useState("");
	const others = value.filter((word) => !common.includes(word));
	const add = () => {
		const word = text.trim();
		setText("");
		if (word && !value.includes(word)) onChange([...value, word]);
	};
	return (
		<div className="flex flex-col gap-2">
			{common.length > 0 && (
				<ChipMultiGroup
					label={label}
					value={value.filter((word) => common.includes(word))}
					onChange={(next) => onChange([...next, ...others])}
					options={common.map((word) => ({ value: word, label: word }))}
				/>
			)}
			{others.length > 0 && (
				<ul className="flex flex-wrap gap-2">
					{others.map((word) => (
						<li key={word}>
							<Button
								aria-label={t("remove", { name: word })}
								icon={<X aria-hidden className="order-1 size-4" />}
								onClick={() => onChange(value.filter((other) => other !== word))}>
								{word}
							</Button>
						</li>
					))}
				</ul>
			)}
			<div className="flex gap-2">
				<Input
					aria-label={otherLabel}
					placeholder={otherLabel}
					autoComplete="off"
					value={text}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={(event) => {
						if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
						event.preventDefault();
						add();
					}}
					// 打ったまま次へ進んでも、アレルギーを落とさない
					onBlur={add}
				/>
				<Button onClick={add}>{t("add")}</Button>
			</div>
		</div>
	);
}
