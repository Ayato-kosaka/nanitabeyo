import { ApplyForm } from "../ApplyForm";
import { FORM } from "./copy";

/** 申込みフォーム。各ボタンから、ご用件を選択した状態で移動する（public/lp.js） */
export const Join = () => (
	<section id="join" className="join">
		<h2>{FORM.title}</h2>
		<p>{FORM.lead}</p>
		<ApplyForm />
	</section>
);
