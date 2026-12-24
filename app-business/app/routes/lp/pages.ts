/** 事前に HTML にする道。react-router.config.ts と scripts/（配信の再現・検査）が読む */
export const PRERENDER_PATHS = [
	"/",
	"/features",
	"/demo",
	"/pricing",
	"/flow",
	"/terms",
	"/privacy",
	"/login",
	"/404",
] as const;
