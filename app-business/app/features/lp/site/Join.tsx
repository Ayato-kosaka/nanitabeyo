import { ApplyForm } from "../ApplyForm";
import { FORM } from "./copy";
import { Pic, Rich } from "./ui";

/** 申込みフォーム。各ボタンから、ご用件を選択した状態で移動する（public/lp.js） */
export const Join = () => (
	<section id="join" className="join">
		<div className="join-head">
			<Pic name="apron" />
			<h2>
				<Rich text={FORM.title} />
			</h2>
			<p>{FORM.lead}</p>
		</div>
		<ApplyForm />
	</section>
);
