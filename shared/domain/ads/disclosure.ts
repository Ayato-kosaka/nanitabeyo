/** #2280 投稿者が申告する、店舗から受けたものと依頼の有無。1 つでも該当する投稿は «PR» と表示する */
export const SPONSOR_KINDS = ["payment", "gift", "invitation", "instruction"] as const;
export type SponsorKind = (typeof SPONSOR_KINDS)[number];
