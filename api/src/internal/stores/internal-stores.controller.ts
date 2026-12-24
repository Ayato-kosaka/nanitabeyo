import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { PracticeService } from '../../v1/business/stores/practice.service';
import { VerificationService } from '../../v1/business/stores/verification.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 店舗の登録に関する定期処理。定期の呼び出しだけが来る */
@Controller('internal/stores')
@UseGuards(OIDCGuard)
export class InternalStoresController {
  constructor(
    private readonly verification: VerificationService,
    private readonly practice: PracticeService,
  ) {}

  /** 1 日 1 回。保存期限（30 日）を過ぎた本人確認の書類を削除する。何度呼んでもよい */
  @Post('documents/purge')
  @HttpCode(200)
  async purgeDocuments(): Promise<{ purged: number }> {
    return { purged: await this.verification.purgeDocuments() };
  }

  /** 1 日 1 回、営業日が替わったあと。練習用の店舗の予約を、その日の前後に入れ直す */
  @Post('practice/refresh')
  @HttpCode(200)
  async refreshPractice(): Promise<{ refreshed: number }> {
    return { refreshed: await this.practice.refreshAll() };
  }
}
