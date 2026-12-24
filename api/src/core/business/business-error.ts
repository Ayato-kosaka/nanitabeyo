import { HttpException } from '@nestjs/common';

/**
 * #2194 店向け・予約の口が返すエラー。
 *
 * 【設計】画面は `code` で文を選ぶ。`message` は開発者向けで、画面には出さない。
 * どちらにも客の氏名・連絡先・メモを入れない（ログに残る）。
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
const at =
  (status: number) => (code: string, message?: string, details?: Details) =>
    new BusinessException(status, code, message ?? code, details);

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
