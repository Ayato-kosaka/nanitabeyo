import { ApplyForm } from "../ApplyForm";
import { FORM } from "./copy";
import { linkTo, Pic, Rich } from "./ui";

/**
 * 申込みフォーム。各ボタンから、ご用件を選択した状態で移動する（public/lp.js）。
 * スマートフォンでは、移動するまで表示しない（site.css の .join、public/lp.js の is-open）
 */
export const Join = () => (
	<section id="join" className="join">
		<div className="join-head">
			<Pic name="apron" />
			<h2>
				<Rich text={FORM.title} />
			</h2>
			<p>{FORM.lead}</p>
			<p className="join-free">
				{FORM.free}
				<a className="inline-link" {...linkTo("signup", { place: "form" })}>
					無料で掲載する
				</a>
			</p>
		</div>
		<ApplyForm />
	</section>
);
