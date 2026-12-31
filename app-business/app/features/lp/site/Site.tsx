import type { ReactNode } from "react";
import type { PriceText } from "../pricing";
import { BottomBar, SiteFrame } from "./Frame";
import { Contact, Faq, Flow, Functions } from "./Guide";
import { About, Demo, Hero, Offline, Pain, Solve } from "./Intro";
import { Join } from "./Join";
import { Benefit, Price, Simulation } from "./Pricing";
import { type Width, WIDTHS } from "./ui";

/** id は、ページ内のリンクと計測（public/lp-measure.js）で使う */
const Part = ({ id, children }: { id: string; children: (d: Width) => ReactNode }) => (
	<section id={id}>
		{WIDTHS.map((d) => (
			<div key={d} className={`lp lp-${d}`}>
				{children(d)}
			</div>
		))}
	</section>
);

/**
 * #2238 店舗向けサイトのトップページ。
 *
 * 【設計】パソコンとスマートフォンでは、画像と表の構成が異なる。幅ごとの内容を両方とも HTML に入れ、CSS で一方を
 * display: none にする。JavaScript を使わずに切り替わり、読み上げられるのは表示している方だけになる。文は copy.ts で共有する。
 */
export function Site({ price }: { price: PriceText | null }) {
	return (
		<>
			<SiteFrame home="" hasPrice={price !== null}>
				<Part id="hero">{(d) => <Hero d={d} price={price} />}</Part>
				<Part id="pain">{(d) => <Pain d={d} price={price} />}</Part>
				<Part id="solve">{(d) => <Solve d={d} />}</Part>
				<Part id="offline">{(d) => <Offline d={d} price={price} />}</Part>
				<Part id="app">{(d) => <About d={d} />}</Part>
				<Part id="demo">{(d) => <Demo d={d} />}</Part>
				<Part id="functions">{(d) => <Functions d={d} price={price} />}</Part>
				{price && (
					<>
						<Part id="price">{(d) => <Price d={d} price={price} />}</Part>
						<Part id="benefit">{(d) => <Benefit d={d} price={price} />}</Part>
						<Part id="sim">{(d) => <Simulation d={d} price={price} />}</Part>
					</>
				)}
				<Part id="flow">{(d) => <Flow d={d} price={price} />}</Part>
				<Part id="faq">{(d) => <Faq d={d} price={price} />}</Part>
				<Part id="contact">{(d) => <Contact d={d} price={price} />}</Part>
				<Join />
			</SiteFrame>
			<BottomBar />
		</>
	);
}
