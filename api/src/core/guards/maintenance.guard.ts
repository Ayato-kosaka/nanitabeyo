// api/src/core/guards/maintenance.guard.ts
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import { Request } from 'express';
import { RemoteConfigService } from '../remote-config/remote-config.service';
import { isVersionGreaterOrEqual } from '../utils/version.util';
import { ClsService } from 'nestjs-cls';
import { CLS_KEY_APP_VERSION } from '../cls/cls.constants';
import { AppLoggerService } from '../logger/logger.service';
import { ErrorCode } from '@shared/v1/res';

/**
 * #2194 店向けの鍵（is_business_maintenance）で止める口。
 *
 * 一般向けのアプリの中から開く `/v1/restaurants/:id/booking` は一般向けの鍵に従う。
 * `/v1/booking`（客が開く予約ページ）と webhook は、店の営業に関わるので店向けの側。
 * AI サービスとの接続（`/mcp`・`/oauth` と、その前に読む `/.well-known/oauth-*`）も店向けの側。
 */
const isBusinessPath = (path: string) =>
  /^\/(v1\/(business|partner|booking|webhooks)|internal\/(booking|payments|channels|voice)|mcp|oauth|\.well-known\/oauth-(protected-resource|authorization-server))(\/|$)/.test(
    path,
  );

/**
 * 🔒 メンテナンス・バージョン制御ガード
 *
 * GCS上の設定に基づき、全APIでメンテナンス・強制アップデートを制御
 * - is_maintenance === 'true' → HTTP 503 Service Unavailable (SERVICE_MAINTENANCE)
 * - X-App-Version < minimum_supported_version → HTTP 426 Upgrade Required
 * - X-App-Version 未送信時は検査スキップ（通す）
 * - 許可パスは /metrics 等の必要最小限のみ
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  /**
   * 許可するパス（メンテナンス・バージョンチェックを行わない）
   *
   * `/livez` は外形監視専用の liveness エンドポイント。ここから外すと 2 つ壊れる。
   *   1. 計画メンテのたびに 503 になり、本番障害としてページャが鳴る
   *   2. この guard が毎回読む RemoteConfig（GCS）に監視が依存してしまい、
   *      GCS の一時障害を「API 停止」と誤検知する
   * 「正常に配信できるか」を見たい用途は `/health`（= ガード対象）を使うこと。
   *
   * #2194 設定値の書き出しも許可する。ここで断ると、メンテナンス中の設定が公開の JSON に載らない。
   * 起動直後に DB を読めないインスタンスはその JSON で動くので、DB を止める作業の最中に
   * 「メンテナンスではない」と判断して受け付けを始めてしまう。呼べるのは OIDC で確かめた定期実行だけ。
   */
  private readonly allowedPaths = [
    '/metrics',
    '/livez',
    '/internal/static-master/publish-config',
  ];

  constructor(
    private readonly remoteConfigService: RemoteConfigService,
    private readonly cls: ClsService,
    private readonly logger: AppLoggerService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const path = request.url.split('?')[0]; // クエリパラメータを除外

    // 許可パスはチェックをスキップ
    if (this.allowedPaths.includes(path)) {
      return true;
    }

    try {
      // GCS設定から値を取得
      const isBusiness = isBusinessPath(path);
      const [isMaintenanceStr, minimumVersionStr] = await Promise.all([
        this.remoteConfigService.getRemoteConfigValue(
          isBusiness ? 'is_business_maintenance' : 'is_maintenance',
        ),
        this.remoteConfigService.getRemoteConfigValue(
          'minimum_supported_version',
        ),
      ]);

      const isMaintenance = isMaintenanceStr === 'true';

      // メンテナンス中の場合
      if (isMaintenance) {
        throw new HttpException(
          {
            data: null,
            success: false,
            errorCode: ErrorCode.SERVICE_MAINTENANCE,
            message: 'Service is currently under maintenance',
          },
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }

      // バージョンチェック（X-App-Version未送信時はスキップ）
      // #2194 店向けの画面には一般向けの «最低版» を当てない（版の数え方が別）
      const appVersion = request.headers['x-app-version'] as string;
      if (appVersion && !isBusiness) {
        this.cls.set(CLS_KEY_APP_VERSION, appVersion);
        if (!isVersionGreaterOrEqual(appVersion, minimumVersionStr)) {
          throw new HttpException(
            {
              data: null,
              success: false,
              errorCode: ErrorCode.UNSUPPORTED_VERSION,
              message: `App version ${appVersion} is no longer supported. Minimum required version: ${minimumVersionStr}`,
            },
            426, // HTTP 426 Upgrade Required
          );
        }
      }

      return true;
    } catch (error) {
      // HttpExceptionはそのまま再投
      if (error instanceof HttpException) {
        throw error;
      }

      // GCS設定取得エラー等の場合はフォールバック（通す）。
      //
      // #1599 【バグ】ここは `console.warn` で生テキストを吐いていた。api/src で
      // 構造化ログを経由しない catch はここだけである（他はすべて this.logger.*）。
      //
      // AppLoggerService は `log_type: 'backend_event_logs'` の JSON を stdout へ出し、
      // error-triage はまさにそのフィールドで BigQuery を絞り込む。生テキストは
      // その網に一切かからない。つまり **GCS / RemoteConfig が継続的に落ちていて、
      // メンテナンスモードと強制アップデートのゲートが両方 fail-open している間、
      // 自動検知には乗らず誰も気づけない**。fail-open という設計判断は妥当だが、
      // 「開いたことが見えない」のは別の問題である。
      this.logger.warn('MaintenanceConfigUnavailable', 'canActivate', {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  }
}
