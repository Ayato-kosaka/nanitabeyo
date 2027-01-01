import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import {
  type DishCardMedia,
  dishCardMediaInput,
  type RestaurantDishes,
  restaurantDishesInput,
} from '@shared/contracts/dishes';
import type { z } from 'zod';
import { AuthAnonGuard } from '../../../core/auth/auth.guard';
import type { RequestUser } from '../../../core/auth/auth.types';
import { CurrentUser } from '../../../core/auth/current-user.decorator';
import { ZodQuery } from '../../../core/business';
import { StoreDishesService } from './store-dishes.service';
import { languageOf } from './store-pages.controller';

/** #2246 店舗詳細の «この店の料理» */
@Controller('v1/restaurants/:id/dishes')
@UseGuards(AuthAnonGuard)
export class StoreDishesController {
  constructor(private readonly dishes: StoreDishesService) {}

  @Get()
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @ZodQuery(restaurantDishesInput)
    query: z.output<typeof restaurantDishesInput>,
    @CurrentUser() user: RequestUser,
  ): Promise<RestaurantDishes> {
    return this.dishes.list(id, toQuery(query, user.id));
  }

  @Get(':cardId/media')
  media(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('cardId') cardId: string,
    @ZodQuery(dishCardMediaInput) query: z.output<typeof dishCardMediaInput>,
    @CurrentUser() user: RequestUser,
  ): Promise<DishCardMedia> {
    return this.dishes.media(id, cardId, {
      ...toQuery(query, user.id),
      cursor: query.cursor,
      limit: query.limit,
    });
  }
}

const toQuery = (
  query: z.output<typeof restaurantDishesInput>,
  viewerId: string,
) => ({
  viewerId,
  language: languageOf(query),
  selectedCategoryId: query.dishCategoryId ?? null,
});
