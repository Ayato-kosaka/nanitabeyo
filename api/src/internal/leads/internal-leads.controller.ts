import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { LeadsService } from '../../v1/business/leads/leads.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 申込みに関する定期処理。定期の呼び出しだけが来る */
@Controller('internal/leads')
@UseGuards(OIDCGuard)
export class InternalLeadsController {
  constructor(private readonly leads: LeadsService) {}

  /** 1 日 1 回。保存期間を過ぎた申込みの個人情報を削除する。何度呼んでもよい */
  @Post('purge')
  @HttpCode(200)
  async purge(): Promise<{ purged: number }> {
    return { purged: await this.leads.purge() };
  }
}
