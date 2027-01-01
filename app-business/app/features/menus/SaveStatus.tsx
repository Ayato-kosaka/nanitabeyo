import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { menuMessages } from "./messages";

type Unsaved = {
	/** 保存すると変わる、お客様への表示。直前の保存に失敗した場合は、その旨。該当が無い場合は null */
	notice: { text: string; isFailure: boolean } | null;
	/** 保存していない項目の名前 */
	names: readonly string[];
};

/**
 * 保存の帯の文。注意の文と、保存していない項目の名前を、どちらも省略せずに示す。
 *
 * 【設計】狭い幅では、注意の文・名前・操作を、それぞれ全幅の行に置く。名前を操作の左に並べると、語の途中で折り返し、行数が増える。
 * 帯が入力欄を隠す高さを抑えるため、名前は 2 行までとし、入り切らない後ろの名前だけを件数にまとめる。何件入るかは、
 * 名前の長さと端末の幅で変わるため、描画した高さで決める。
 */
export function SaveStatus({ busy, notice, names }: Unsaved & { /** 保存の途中の文 */ busy: string | null }) {
	const [width, setWidth] = useState(innerWidth);
	useEffect(() => {
		const onResize = () => setWidth(innerWidth);
		addEventListener("resize", onResize);
		return () => removeEventListener("resize", onResize);
	}, []);
	return (
		<div role="status" className="min-w-0 flex-1 text-note text-ink-2 max-md:contents">
			{busy !== null ? (
				<p className={LINE}>{busy}</p>
			) : (
				<>
					{notice && (
						<p className={cx(LINE, "font-semibold", notice.isFailure ? "text-danger" : "text-ink")}>
							{/* 2 行になる場合は、読点か、並べた価格の間で折り返す */}
							{notice.text.split(/(?<=、|）と)/).map((part) => (
								<span key={part} className="inline-block">
									{part}
								</span>
							))}
						</p>
					)}
					{names.length > 0 && <Names key={[width, ...names].join()} names={names} />}
				</>
			)}
		</div>
	);
}
/** 狭い幅では、1 つの文で 1 行を使う */
const LINE = "max-md:basis-full max-md:leading-[18px]";

function Names({ names }: Pick<Unsaved, "names">) {
	const t = useT(menuMessages);
	const lines = useRef<HTMLParagraphElement>(null);
	const [count, setCount] = useState(names.length);
	useLayoutEffect(() => {
		const { scrollHeight, clientHeight } = lines.current!;
		if (count > 1 && scrollHeight > clientHeight + 1) setCount(count - 1);
	}, [count]);
	const rest = names.length - count;
	return (
		// 名前の途中で折り返さない。英語の区切りの後の空白は残す
		<p
			ref={lines}
			className={cx(LINE, "max-md:max-h-9 max-md:overflow-hidden [&>span]:inline-block [&>span]:whitespace-pre")}>
			<span>{t("unsaved")}</span>{" "}
			{names.slice(0, count).map((name, index) => (
				<span key={name}>
					{name}
					{index < count - 1 && t("unsavedAnd")}
				</span>
			))}
			{rest > 0 && <span>{t("unsavedMore", { n: rest })}</span>}
		</p>
	);
}
