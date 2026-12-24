import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ConfigPublisherService } from '../../core/static-master/config-publisher.service';
import { OIDCGuard } from '../oidc.guard';

/**
 * #2194 【設計】DB の config を公開の JSON へ書き出す。定期の呼び出し（10 分ごと）だけが来る。
 *
 * GitHub Actions にしない理由: 定期実行の間隔が守られない（30 分ごとの指定で、実際は数時間おきになる）うえ、
 * 本番 DB とバケットの鍵を CI に渡すことになる。API は両方の権限と、アプリと同じ版の検査を既に持っている。
 * 変更が無ければ何も書かないので、何度呼んでもよい。
 */
@Controller('internal/static-master')
@UseGuards(OIDCGuard)
export class InternalStaticMasterController {
  constructor(private readonly publisher: ConfigPublisherService) {}

  @Post('publish-config')
  @HttpCode(200)
  async publishConfig() {
    return { outcome: await this.publisher.publish() };
  }
}
