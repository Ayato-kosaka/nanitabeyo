import { LpFrame } from "../../routes/lp/frame";
import { PageHead, textLinkClass } from "./parts";
import { lpMeta } from "./seo";

/**
 * #2238 トップページにまとめたページの、以前の URL。該当する節へ移動する。
 *
 * 【設計】配信の設定で転送すると、# 以降の行き先を指定できず、本番と開発環境の設定も分かれる。ページは残し、public/lp.js が
 * 広告の計測の値（utm_*）を付けたまま移動する。JavaScript が動かない場合は、meta の指定で移動する。
 */
export const movedMeta = (path: string, title: string, to: string) => [
	...lpMeta({ path, title, description: `「${title}」は、トップページに移動しました。`, isPublic: false }),
	{ httpEquiv: "refresh", content: `0; url=${to}` },
];

export const Moved = ({ title, to }: { title: string; to: string }) => (
	<LpFrame>
		<PageHead title={title} lead="このページの内容は、トップページに移動しました。">
			<p className="mt-4 pb-section">
				<a href={to} id="moved" className={textLinkClass}>
					{title}を確認する
				</a>
			</p>
		</PageHead>
		<script src="/lp.js" type="module" />
	</LpFrame>
);
