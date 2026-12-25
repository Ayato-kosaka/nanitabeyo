import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  type CampaignDetail,
  type CampaignList,
  campaignStepInput,
  campaignSubmitInput,
  createCampaignInput,
  updateCampaignInput,
} from '@shared/contracts/ads';
import { ADS_FEATURE } from '@shared/domain/ads/feature';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  RequireFeature,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { CampaignsService } from './campaigns.service';

type Step = z.output<typeof campaignStepInput>;

/** #2197 店舗の «投稿の募集»。始めた店舗にだけ開く。金額を扱うので、共用端末からは操作できない */
@Controller('v1/business/stores/:storeId/ads')
@RequireFeature(ADS_FEATURE)
export class CampaignsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Get()
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  list(@CurrentStore() store: StoreContext): Promise<CampaignList> {
    return this.campaigns.list(store);
  }

  @Post()
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  create(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createCampaignInput) input: z.output<typeof createCampaignInput>,
  ): Promise<CampaignDetail> {
    return this.campaigns.create(store, input, actor);
  }

  @Get(':id')
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  read(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<CampaignDetail> {
    return this.campaigns.read(store, id);
  }

  @Put(':id')
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(updateCampaignInput) input: z.output<typeof updateCampaignInput>,
  ): Promise<CampaignDetail> {
    return this.campaigns.update(store, id, input);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequireBusinessPermission('ads:write', {
    allow: ['member'],
    verifiedStoreOnly: true,
  })
  submit(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('id') id: string,
    @ZodBody(campaignSubmitInput) input: z.output<typeof campaignSubmitInput>,
  ): Promise<CampaignDetail> {
    return this.campaigns.submit(store, id, input, actor);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  withdraw(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.withdraw(store, id, lockNo);
  }

  @Post(':id/discard')
  @HttpCode(200)
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  discard(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.discard(store, id, lockNo);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  pause(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.pause(store, id, lockNo);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequireBusinessPermission('ads:write', { allow: ['member'] })
  resume(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.resume(store, id, lockNo);
  }

  @Post(':id/pay')
  @HttpCode(200)
  @RequireBusinessPermission('ads:pay', {
    allow: ['member'],
    verifiedStoreOnly: true,
  })
  pay(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.pay(store, id, lockNo);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireBusinessPermission('ads:pay', { allow: ['member'] })
  cancel(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('id') id: string,
    @ZodBody(campaignStepInput) { lockNo }: Step,
  ): Promise<CampaignDetail> {
    return this.campaigns.cancel(store, id, lockNo, actor);
  }
}
