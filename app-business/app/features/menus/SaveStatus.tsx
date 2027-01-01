import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { menuMessages } from "./messages";

/** 影響の文の行の高さ（px）。狭い幅の class と同じ値 */
const EFFECT_LINE = 18;
type Unsaved = {
	/** 保存すると変わる、お客様への表示。該当が無い場合は null */
	effect: string | null;
	/** 保存していない項目の名前 */
	names: readonly string[];
};

/**
 * 保存の帯の文。影響の文と、保存していない項目の名前を、どちらも省略せずに示す。
 *
 * 【設計】狭い幅では、帯が入力欄を隠す高さを抑えるため、名前に使う行数を決めておき、入り切らない後ろの名前だけを件数にまとめる。
 * 名前は、影響の文が 1 行なら全幅の 1 行に、それ以外は操作の左に並べる。何件入るかは、名前の長さと端末の幅で変わるため、
 * 描画した高さで決める。
 */
export function SaveStatus({ busy, effect, names }: Unsaved & { /** 保存の途中の文 */ busy: string | null }) {
	const [width, setWidth] = useState(innerWidth);
	useEffect(() => {
		const onResize = () => setWidth(innerWidth);
		addEventListener("resize", onResize);
		return () => removeEventListener("resize", onResize);
	}, []);
	return (
		<div role="status" className="min-w-0 flex-1 text-note text-ink-2 max-md:contents">
			{busy === null ? (
				<Fitted key={[width, effect, ...names].join()} effect={effect} names={names} />
			) : (
				<p className="max-md:min-w-0 max-md:flex-1">{busy}</p>
			)}
		</div>
	);
}

function Fitted({ effect, names }: Unsaved) {
	const t = useT(menuMessages);
	const effectLine = useRef<HTMLParagraphElement>(null);
	const nameLines = useRef<HTMLParagraphElement>(null);
	const [fit, setFit] = useState({ isWide: false, count: names.length });
	useLayoutEffect(() => {
		const lines = nameLines.current!;
		const isWide = effectLine.current !== null && effectLine.current.offsetHeight < EFFECT_LINE * 2;
		if (isWide !== fit.isWide) setFit({ ...fit, isWide });
		else if (fit.count > 1 && lines.scrollHeight > lines.clientHeight + 1) setFit({ isWide, count: fit.count - 1 });
	}, [fit]);
	const rest = names.length - fit.count;
	return (
		<>
			{effect !== null && (
				<p ref={effectLine} className="font-semibold text-ink max-md:basis-full max-md:leading-[18px]">
					{effect}
				</p>
			)}
			<p
				ref={nameLines}
				className={cx(
					// 名前の途中で折り返さない。英語の区切りの後の空白は残す
					"max-md:overflow-hidden max-md:text-sub max-md:leading-4 [&>span]:inline-block [&>span]:whitespace-pre",
					fit.isWide ? "max-md:max-h-4 max-md:basis-full" : "max-md:max-h-12 max-md:min-w-0 max-md:flex-1",
				)}>
				<span>{t("unsaved")}</span>{" "}
				{names.slice(0, fit.count).map((name, index) => (
					<span key={name}>
						{name}
						{index < fit.count - 1 && t("unsavedAnd")}
					</span>
				))}
				{rest > 0 && <span>{t("unsavedMore", { n: rest })}</span>}
			</p>
		</>
	);
}
