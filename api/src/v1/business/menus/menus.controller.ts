import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  copyMenuInput,
  createItemsInput,
  createMenuInput,
  createSectionInput,
  type DeletedItem,
  deletedInput,
  type DishCategoryChoice,
  dishCategoryInput,
  dishCategorySuggestionInput,
  type ItemsResult,
  layoutInput,
  type MenuDetail,
  type MenuList,
  type MenuSummary,
  orderInput,
  publishMenuInput,
  type PublishMenuResult,
  stockInput,
  updateItemsInput,
  updateMenuInput,
  updateSectionInput,
} from '@shared/contracts/menus';
import {
  menuPhotoQuery,
  type UploadedMenuPhoto,
} from '@shared/contracts/storeMedia';
import type { MenuSection } from '@shared/domain/menu';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { MenuItemsService } from './menu-items.service';
import { MenuPhotosService } from './menu-photos.service';
import { MenusService } from './menus.service';

@Controller('v1/business/stores/:storeId')
export class MenusController {
  constructor(
    private readonly menus: MenusService,
    private readonly items: MenuItemsService,
    private readonly photos: MenuPhotosService,
  ) {}

  @Get('menus')
  @RequireBusinessPermission('menu:sold_out')
  list(@CurrentStore() store: StoreContext): Promise<MenuList> {
    return this.menus.list(store);
  }

  @Post('menus')
  @RequireBusinessPermission('menu:write')
  create(
    @CurrentStore() store: StoreContext,
    @ZodBody(createMenuInput) input: z.output<typeof createMenuInput>,
  ): Promise<MenuSummary> {
    return this.menus.create(store, input);
  }

  @Put('menus/order')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  reorder(
    @CurrentStore() store: StoreContext,
    @ZodBody(orderInput) { ids }: z.output<typeof orderInput>,
  ): Promise<void> {
    return this.menus.reorder(store, ids);
  }

  @Get('menus/:menuId')
  @RequireBusinessPermission('menu:sold_out')
  detail(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
  ): Promise<MenuDetail> {
    return this.menus.detail(store, menuId);
  }

  @Patch('menus/:menuId')
  @RequireBusinessPermission('menu:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(updateMenuInput) input: z.output<typeof updateMenuInput>,
  ): Promise<MenuSummary> {
    return this.menus.update(store, menuId, input);
  }

  @Put('menus/:menuId/deleted')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  setDeleted(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(deletedInput) { isDeleted }: z.output<typeof deletedInput>,
  ): Promise<void> {
    return this.menus.setDeleted(store, menuId, isDeleted);
  }

  @Post('menus/:menuId/copy')
  @RequireBusinessPermission('menu:write')
  copy(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(copyMenuInput) input: z.output<typeof copyMenuInput>,
  ): Promise<MenuSummary> {
    return this.menus.copy(store, menuId, input);
  }

  @Post('menus/:menuId/publish')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write', { verifiedStoreOnly: true })
  publish(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(publishMenuInput)
    { publishAtMs }: z.output<typeof publishMenuInput>,
  ): Promise<PublishMenuResult> {
    return this.menus.publish(store, menuId, publishAtMs ?? null);
  }

  @Post('menus/:menuId/unpublish')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  unpublish(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
  ): Promise<MenuSummary> {
    return this.menus.unpublish(store, menuId);
  }

  @Put('menus/:menuId/layout')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  layout(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(layoutInput) input: z.output<typeof layoutInput>,
  ): Promise<void> {
    return this.menus.layout(store, menuId, input);
  }

  @Post('menus/:menuId/sections')
  @RequireBusinessPermission('menu:write')
  createSection(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(createSectionInput) input: z.output<typeof createSectionInput>,
  ): Promise<MenuSection> {
    return this.menus.createSection(store, menuId, input);
  }

  @Patch('menus/:menuId/sections/:sectionId')
  @RequireBusinessPermission('menu:write')
  updateSection(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @IdParam('sectionId') sectionId: string,
    @ZodBody(updateSectionInput) input: z.output<typeof updateSectionInput>,
  ): Promise<MenuSection> {
    return this.menus.updateSection(store, menuId, sectionId, input);
  }

  @Delete('menus/:menuId/sections/:sectionId')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  removeSection(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @IdParam('sectionId') sectionId: string,
  ): Promise<void> {
    return this.menus.removeSection(store, menuId, sectionId);
  }

  /** 料理の写真を縦長に切り抜いて置く。品目の保存で `photos` に渡す */
  @Post('media/menu-photos')
  @RequireBusinessPermission('menu:write')
  uploadPhoto(
    @CurrentStore() store: StoreContext,
    @ZodQuery(menuPhotoQuery) focal: z.output<typeof menuPhotoQuery>,
    @Req() request: Request,
  ): Promise<UploadedMenuPhoto> {
    return this.photos.upload(store, focal, request);
  }

  @Post('menus/:menuId/items')
  @RequireBusinessPermission('menu:write')
  createItems(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(createItemsInput) { items }: z.output<typeof createItemsInput>,
  ): Promise<ItemsResult> {
    return this.items.create(store, actor, menuId, items);
  }

  @Get('menus/:menuId/deleted-items')
  @RequireBusinessPermission('menu:write')
  deletedItems(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
  ): Promise<DeletedItem[]> {
    return this.menus.deletedItems(store, menuId);
  }

  @Patch('menu-items')
  @RequireBusinessPermission('menu:write')
  updateItems(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(updateItemsInput) { items }: z.output<typeof updateItemsInput>,
  ): Promise<ItemsResult> {
    return this.items.update(store, actor, items);
  }

  @Post('menu-items/stock')
  @HttpCode(200)
  @RequireBusinessPermission('menu:sold_out')
  setStock(
    @CurrentStore() store: StoreContext,
    @ZodBody(stockInput) { itemIds, state }: z.output<typeof stockInput>,
  ): Promise<ItemsResult> {
    return this.items.setStock(store, itemIds, state);
  }

  @Get('dish-categories')
  @RequireBusinessPermission('menu:write')
  searchCategories(
    @CurrentStore() _store: StoreContext,
    @ZodQuery(dishCategoryInput) { q }: { q: string },
  ): Promise<DishCategoryChoice[]> {
    return this.items.searchCategories(q);
  }

  @Get('dish-categories/suggestion')
  @RequireBusinessPermission('menu:write')
  suggestCategory(
    @CurrentStore() _store: StoreContext,
    @ZodQuery(dishCategorySuggestionInput) { name }: { name: string },
  ): Promise<DishCategoryChoice[]> {
    return this.items.suggestCategory(name);
  }
}
