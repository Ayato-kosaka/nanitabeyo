import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  type ConnectPosInput,
  connectPosInput,
  type IssuedPosKey,
  type IssuePosKeyInput,
  issuePosKeyInput,
  type MapPosTableInput,
  mapPosTableInput,
  type PosConnectionOverview,
  type PosWebhookSecret,
  type UpdatePosInput,
  updatePosInput,
} from '@shared/contracts/posConnection';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { PosConnectionService } from './pos-connection.service';

@Controller('v1/business/stores/:storeId/pos-connection')
export class PosConnectionController {
  constructor(private readonly pos: PosConnectionService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  overview(
    @CurrentStore() store: StoreContext,
  ): Promise<PosConnectionOverview> {
    return this.pos.overview(store);
  }

  @Post()
  @HttpCode(200)
  @RequireBusinessPermission('integration:write', { verifiedStoreOnly: true })
  async connect(
    @CurrentStore() store: StoreContext,
    @ZodBody(connectPosInput) input: ConnectPosInput,
  ): Promise<PosConnectionOverview> {
    await this.pos.connect(store, input);
    return this.pos.overview(store);
  }

  @Patch()
  @RequireBusinessPermission('integration:write')
  async update(
    @CurrentStore() store: StoreContext,
    @ZodBody(updatePosInput) input: UpdatePosInput,
  ): Promise<PosConnectionOverview> {
    await this.pos.update(store, input);
    return this.pos.overview(store);
  }

  @Delete()
  @RequireBusinessPermission('integration:write')
  async disconnect(
    @CurrentStore() store: StoreContext,
  ): Promise<PosConnectionOverview> {
    await this.pos.disconnect(store);
    return this.pos.overview(store);
  }

  /** 接続キーの値が返るのは、この 1 回だけ */
  @Post('keys')
  @RequireBusinessPermission('integration:write')
  issueKey(
    @CurrentStore() store: StoreContext,
    @ZodBody(issuePosKeyInput) input: IssuePosKeyInput,
  ): Promise<IssuedPosKey> {
    return this.pos.issueKey(store, input);
  }

  @Delete('keys/:id')
  @RequireBusinessPermission('integration:write')
  async revokeKey(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<PosConnectionOverview> {
    await this.pos.revokeKey(store, id);
    return this.pos.overview(store);
  }

  /** 値を見る操作なので GET にしない（履歴や中継に残さない） */
  @Post('webhook-secret')
  @HttpCode(200)
  @RequireBusinessPermission('integration:write')
  async webhookSecret(
    @CurrentStore() store: StoreContext,
  ): Promise<PosWebhookSecret> {
    return { secret: await this.pos.webhookSecret(store) };
  }

  @Post('webhook-secret/rotate')
  @HttpCode(200)
  @RequireBusinessPermission('integration:write')
  async rotate(@CurrentStore() store: StoreContext): Promise<PosWebhookSecret> {
    return { secret: await this.pos.rotateWebhookSecret(store) };
  }

  @Post('ping')
  @HttpCode(204)
  @RequireBusinessPermission('integration:write')
  ping(@CurrentStore() store: StoreContext): Promise<void> {
    return this.pos.ping(store);
  }

  @Put('mappings/:id')
  @RequireBusinessPermission('integration:write')
  async map(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(mapPosTableInput) { tableId }: MapPosTableInput,
  ): Promise<PosConnectionOverview> {
    await this.pos.map(store, id, tableId);
    return this.pos.overview(store);
  }
}
