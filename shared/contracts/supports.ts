/**
 * #2280 店舗の応援（応援した人の側）に使う型。画面は、この型の応答だけに依存する。
 * 報酬（投稿した人の側）の型は `rewards.ts`。
 *
 * - 応援額の入力: `GET /v1/restaurants/:id/support`
 * - 支払いの開始: `POST /v1/restaurants/:id/supports`
 * - 自分の応援の一覧: `GET /v1/users/me/supports`
 * - 応援の結果: `GET /v1/users/me/supports/:supportId`
 *
 * 【設計】金額は通貨の最小単位、割合は 1 万分の 1 の整数、日付は YYYY-MM-DD。
 * 最低額・割合・期間は応答で受け取り、画面には書かない（変更のたびにアプリを配り直さない）。
 */

/** 応援額の内訳を計算するための決まり */
export type SupportTerms = {
	currency: string;
	/** 応援額の最低額 */
	minMinor: number;
	/** お支払いの合計は、この額より小さくする（決済で扱える桁数） */
	chargeLimitMinor: number;
	/** 応援額のうち、投稿した人への報酬にする割合。1 円未満は切り捨てる */
	creatorRateBp: number;
	/** 応援額に加える、決済と分配の費用の割合。1 円未満は切り上げる */
	feeRateBp: number;
};

export type SupportForm = SupportTerms & {
	restaurant: { id: string; name: string };
	/** 店舗の料理の投稿（`dish_media`）の写真。画面の幅いっぱいに表示するため、縮小前のもの。投稿の無い店舗は null */
	photoUrl: string | null;
	/** 入力の補助として並べる額。これ以外の額も自由に入力できる */
	suggestedMinor: number[];
	/** 集計の期間。支払った日から数える */
	startsOn: string;
	endsOn: string;
};

/** locale は、支払いのページから戻る画面の言語 */
export type StartSupport = { amountMinor: number; currency: string; locale: string };
/** 決済会社の支払いのページ。サーバーが、ログインしている利用者に結び付けて発行する */
export type StartedSupport = { paymentUrl: string };

/** running: 集計中、distributed: 投稿した人へ分配済み、refunded: 投稿が無いか、投稿からの成果が 0 件のため、全額を返金済み */
export type SupportStatus = "running" | "distributed" | "refunded";

export type Support = {
	id: string;
	status: SupportStatus;
	restaurant: { id: string; name: string };
	/** 店舗の料理の投稿のサムネイル。投稿の無い店舗は null */
	thumbnailUrl: string | null;
	currency: string;
	amountMinor: number;
	startsOn: string;
	endsOn: string;
	/** 集計が終わる時刻。残りの日数は画面で数える */
	endsMs: number;
	/** 応援の後に付いた投稿の件数 */
	newPostCount: number;
};

/** 支払いの済んだ応援だけを、新しい順に返す */
export type MySupports = {
	currency: string;
	/** 今月に支払った応援額の合計 */
	monthMinor: number;
	/** 応援 1 件を集計する日数。まだ応援の無い人への説明に表示する */
	periodDays: number;
	items: Support[];
};

/** 応援の期間の数と、応援の前の同じ日数の数 */
export type SupportCount = { now: number; before: number };

/**
 * 応援の結果。
 *
 * 支払いのページから戻った直後の要求では、サーバーが決済の結果を確認してから返す
 * （画面で「支払いの確認中」を待たせない）。
 */
export type SupportResult = Support & {
	/** 応援額に決済と分配の費用を加えた、お支払いの合計 */
	chargeMinor: number;
	posts: { dishMediaId: string; dishName: string; thumbnailUrl: string | null }[];
	counts: {
		mapOpen: SupportCount;
		/** 予約台帳を使っていない店舗は、数が分からないため null */
		reservation: SupportCount | null;
		visit: SupportCount | null;
	};
	/** 分配済みのときだけ */
	distribution: { people: number; totalMinor: number; on: string } | null;
	/** 全額を返金したときだけ。返金した額 */
	refund: { totalMinor: number; on: string } | null;
};
