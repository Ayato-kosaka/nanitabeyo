/**
 * #2194 予約の API は、記録に中身を残さない。
 *
 * 【設計】`useAPICall` は送った中身と返ってきた中身を丸ごと行動ログへ書く。予約ではそこに
 * 客の氏名・電話・アレルギーが、URL に «その予約を変えられる鍵» が入る。呼ぶ側に «隠して» と
 * 毎回言わせると必ず忘れるので、口の名前で決める。
 */
const PRIVATE = /(^|\/)booking([/?]|$)/;
export const isPrivateEndpoint = (endpoint: string): boolean => PRIVATE.test(endpoint);

/** 予約（nbm_）・キャンセル待ち（nbw_）・支払い（nbp_）の鍵 */
export const maskEndpoint = (endpoint: string): string => endpoint.replace(/\bnb[a-z]_[\w-]+/g, ":secret");

export const forLog = (endpoint: string, payload: unknown): unknown =>
	isPrivateEndpoint(endpoint) ? "[private]" : payload;
