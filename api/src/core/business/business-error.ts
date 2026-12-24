import { HttpException } from '@nestjs/common';
import { API_ERROR_STATUS, type ApiErrorCode } from '@shared/contracts/errors';

/**
 * #2194 店向け・予約の口が返すエラー。
 *
 * 【設計】画面は `code` で文を選ぶ。`message` は開発者向けで、画面には出さない。
 * どちらにも客の氏名・連絡先・メモを入れない（ログに残る）。
 * code を足すときは shared/contracts/errors.ts に 1 行足す。
 */
export class BusinessException extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string = code,
    readonly details?: Record<string, unknown>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, status);
  }
}

type Details = Record<string, unknown>;

/** 一覧（shared/contracts/errors.ts）にある code だけを、そこに書かれた番号で返す */
export const apiError = (
  code: ApiErrorCode,
  message?: string,
  details?: Details,
) => new BusinessException(API_ERROR_STATUS[code], code, message, details);

type CodeOf<S extends number> = {
  [K in ApiErrorCode]: (typeof API_ERROR_STATUS)[K] extends S ? K : never;
}[ApiErrorCode];
/** 番号と code の組み合わせが一覧と違えば、型検査で落ちる */
const at =
  <S extends number>(_status: S) =>
  (code: CodeOf<S>, message?: string, details?: Details) =>
    apiError(code, message, details);

/** 400 入力の形の誤り */
export const badRequest = at(400);
/** 401 鍵が無い・切れた・止められた */
export const unauthenticated = at(401);
/** 403 誰かは分かったが、してはいけない */
export const forbidden = at(403);
/** 404 無い。**属していない店・他店の予約もこれで返す**（あることを教えない） */
export const notFound = at(404);
/** 409 今の状態では受けられない（満席・ほかの人が先に変えた など） */
export const conflict = at(409);
/** 422 形は正しいが、規則に合わない */
export const unprocessable = at(422);
/** 429 回数の上限 */
export const tooManyRequests = at(429);
/** 503 設定が無い・相手が落ちている */
export const unavailable = at(503);
