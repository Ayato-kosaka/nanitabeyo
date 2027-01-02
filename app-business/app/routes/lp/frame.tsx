import type { ReactNode } from "react";
import { PRICING } from "../../features/lp/pricing";
import { SiteFrame } from "../../features/lp/site/Frame";
import { env } from "../../lib/env";

export const Measure = () => (
	<script type="module" src="/lp-measure.js" data-site="business" data-endpoint={`${env.apiBaseUrl}/v1/lp/events`} />
);

/** トップページのほか（見本の台帳・規約など）の枠 */
export const LpFrame = ({ children }: { children: ReactNode }) => (
	<>
		<SiteFrame home="/" hasPrice={PRICING !== null}>
			{children}
		</SiteFrame>
		<Measure />
	</>
);
