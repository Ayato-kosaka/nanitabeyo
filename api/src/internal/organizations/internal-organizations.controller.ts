import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ClosingService } from '../../v1/business/company/closing.service';
import { OwnerTransfersService } from '../../v1/business/identity/owner-transfers.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 会社の手続きの定期処理。何度呼んでも、同じ移譲・同じ削除は 1 回だけ */
@Controller('internal/organizations')
@UseGuards(OIDCGuard)
export class InternalOrganizationsController {
  constructor(
    private readonly transfers: OwnerTransfersService,
    private readonly closing: ClosingService,
  ) {}

  /** 10 分ごと。待つ時間が過ぎたオーナーの移譲を成立させる */
  @Post('owner-transfers')
  @HttpCode(200)
  settleOwnerTransfers() {
    return this.transfers.settleDue();
  }

  /** 1 日 1 回。解約から CLOSING_GRACE_DAYS が過ぎた会社の、お客様の情報を削除する */
  @Post('purge')
  @HttpCode(200)
  purge() {
    return this.closing.purgeDue();
  }
}
