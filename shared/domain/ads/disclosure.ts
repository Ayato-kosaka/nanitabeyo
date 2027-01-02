/** #2280 投稿者が申告する、店舗から受けたものと依頼の有無。1 つでも該当する投稿は «PR» と表示する */
export const SPONSOR_KINDS = ["payment", "gift", "invitation", "instruction"] as const;
export type SponsorKind = (typeof SPONSOR_KINDS)[number];
/**
 * «PR» と表示する理由。募集への投稿・投稿者が申告した区分・運営の判断。
 * 説明の文は理由ごとに分ける。1 つにまとめると、依頼だけを受けた投稿に «無償の提供を受けた» と表示してしまう。
 */
export type PrReason = "campaign" | "operator" | SponsorKind;
