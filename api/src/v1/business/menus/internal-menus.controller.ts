import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { OIDCGuard } from '../../../internal/oidc.guard';
import { MenuPublisher } from './menu-publisher';

/** #2197 メニューの裏方の処理。定期の呼び出しだけが来る */
@Controller('internal/menus')
@UseGuards(OIDCGuard)
export class InternalMenusController {
  constructor(private readonly publisher: MenuPublisher) {}

  /** 公開の予約の時刻が来たものを公開する。何度呼んでもよい */
  @Post('publish-due')
  @HttpCode(200)
  async publishDue(): Promise<{ published: number }> {
    return { published: await this.publisher.publishDue() };
  }
}
