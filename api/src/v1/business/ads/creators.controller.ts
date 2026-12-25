import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  type MyRewards,
  type OpenCampaignList,
  type RestaurantCampaign,
  rewardAccountInput,
} from '@shared/contracts/ads';
import type { z } from 'zod';
import { AuthUserGuard } from '../../../core/auth/auth.guard';
import type { RequestUser } from '../../../core/auth/auth.types';
import { CurrentUser } from '../../../core/auth/current-user.decorator';
import { IdParam, ThrottleGuest, ZodBody } from '../../../core/business';
import { CreatorsService } from './creators.service';

/** #2197 投稿者が見る «投稿の募集» と、自分の報酬。募集の内容はログインなしで見られる */
@Controller('v1')
export class CreatorsController {
  constructor(private readonly creators: CreatorsService) {}

  @Get('post-campaigns')
  @ThrottleGuest()
  list(): Promise<OpenCampaignList> {
    return this.creators.open();
  }

  @Get('restaurants/:restaurantId/post-campaign')
  @UseGuards(AuthUserGuard)
  ofRestaurant(
    @IdParam('restaurantId') restaurantId: string,
    @CurrentUser() user: RequestUser,
  ): Promise<RestaurantCampaign> {
    return this.creators.ofRestaurant(restaurantId, user.id);
  }

  @Get('users/me/rewards')
  @UseGuards(AuthUserGuard)
  rewards(@CurrentUser() user: RequestUser): Promise<MyRewards> {
    return this.creators.rewards(user.id);
  }

  /** 何回送っても登録は 1 件。アプリの通信の部品が PUT に対応していないため POST にする */
  @Post('users/me/reward-account')
  @HttpCode(200)
  @UseGuards(AuthUserGuard)
  register(
    @CurrentUser() user: RequestUser,
    @ZodBody(rewardAccountInput) input: z.output<typeof rewardAccountInput>,
  ): Promise<MyRewards> {
    return this.creators.register(user.id, input);
  }
}
