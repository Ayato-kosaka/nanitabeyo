/** OAuth の仕様（RFC 6749 / 7591 / 8707）が決めているエラーの語。AI サービスはこの語で次の動作を選ぶ */
type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'invalid_scope'
  | 'invalid_target'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_client_metadata'
  | 'invalid_redirect_uri';

export class OAuthError extends Error {
  constructor(
    readonly code: OAuthErrorCode,
    /** 接続する側の開発者向けの説明。個人情報と受け取った値を入れない */
    message: string,
  ) {
    super(message);
    this.name = 'OAuthError';
  }

  /** RFC 6749 §5.2。相手の識別に失敗したときだけ 401 */
  get status(): number {
    return this.code === 'invalid_client' ? 401 : 400;
  }

  toJSON() {
    return { error: this.code, error_description: this.message };
  }
}
