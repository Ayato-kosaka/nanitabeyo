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
  type CategorySuggestion,
  copyItemsInput,
  createItemsInput,
  createSectionInput,
  type DeletedItem,
  type DishCategoryChoice,
  dishCategoryInput,
  type ItemsResult,
  layoutInput,
  type MenuCatalog,
  stockInput,
  suggestCategoriesInput,
  updateItemsInput,
  updateSectionInput,
} from '@shared/contracts/menus';
import {
  menuPhotoQuery,
  menuVideoInput,
  type MenuVideoUpload,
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
import { DishCategoryChoicesService } from './dish-category-choices.service';
import { MenuItemsService } from './menu-items.service';
import { MenuMediaService } from './menu-media.service';
import { MenuSectionsService } from './menu-sections.service';

/** #2246 メニュー（店舗が登録する料理と、その見出し） */
@Controller('v1/business/stores/:storeId')
export class MenusController {
  constructor(
    private readonly items: MenuItemsService,
    private readonly sections: MenuSectionsService,
    private readonly media: MenuMediaService,
    private readonly categories: DishCategoryChoicesService,
  ) {}

  @Get('menu-items')
  @RequireBusinessPermission('menu:sold_out')
  list(@CurrentStore() store: StoreContext): Promise<MenuCatalog> {
    return this.items.list(store);
  }

  @Post('menu-items')
  @RequireBusinessPermission('menu:write')
  createItems(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createItemsInput) { items }: z.output<typeof createItemsInput>,
  ): Promise<ItemsResult> {
    return this.items.create(store, actor, items);
  }

  /** 1 件の変更と、選択した料理の一括の変更（公開・掲載期間・価格・売り切れ・見出し・削除と復元） */
  @Patch('menu-items')
  @RequireBusinessPermission('menu:write')
  updateItems(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(updateItemsInput) { items }: z.output<typeof updateItemsInput>,
  ): Promise<ItemsResult> {
    return this.items.update(store, actor, items);
  }

  @Get('menu-items/deleted')
  @RequireBusinessPermission('menu:write')
  deletedItems(@CurrentStore() store: StoreContext): Promise<DeletedItem[]> {
    return this.items.deletedItems(store);
  }

  @Post('menu-items/copy')
  @RequireBusinessPermission('menu:write')
  copyItems(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(copyItemsInput) { items }: z.output<typeof copyItemsInput>,
  ): Promise<ItemsResult> {
    return this.items.copy(store, actor, items);
  }

  @Post('menu-items/stock')
  @HttpCode(200)
  @RequireBusinessPermission('menu:sold_out')
  setStock(
    @CurrentStore() store: StoreContext,
    @ZodBody(stockInput) { itemIds, state, slot }: z.output<typeof stockInput>,
  ): Promise<ItemsResult> {
    return this.items.setStock(store, itemIds, state, slot ?? null);
  }

  /** 見出しの順番と、料理の見出し・順番 */
  @Put('menu-items/layout')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  layout(
    @CurrentStore() store: StoreContext,
    @ZodBody(layoutInput) input: z.output<typeof layoutInput>,
  ): Promise<void> {
    return this.items.layout(store, input);
  }

  @Post('menu-sections')
  @RequireBusinessPermission('menu:write')
  createSection(
    @CurrentStore() store: StoreContext,
    @ZodBody(createSectionInput) input: z.output<typeof createSectionInput>,
  ): Promise<MenuSection> {
    return this.sections.create(store, input);
  }

  @Patch('menu-sections/:sectionId')
  @RequireBusinessPermission('menu:write')
  updateSection(
    @CurrentStore() store: StoreContext,
    @IdParam('sectionId') sectionId: string,
    @ZodBody(updateSectionInput) input: z.output<typeof updateSectionInput>,
  ): Promise<MenuSection> {
    return this.sections.update(store, sectionId, input);
  }

  /** 見出しだけを削除する。料理は見出しなしになる */
  @Delete('menu-sections/:sectionId')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  removeSection(
    @CurrentStore() store: StoreContext,
    @IdParam('sectionId') sectionId: string,
  ): Promise<void> {
    return this.sections.remove(store, sectionId);
  }

  /** 料理の写真を縦長に切り抜いて保存する。料理の登録で `media` に渡す */
  @Post('media/menu-photos')
  @RequireBusinessPermission('menu:write')
  uploadPhoto(
    @CurrentStore() store: StoreContext,
    @ZodQuery(menuPhotoQuery) focal: z.output<typeof menuPhotoQuery>,
    @Req() request: Request,
  ): Promise<UploadedMenuPhoto> {
    return this.media.upload(store, focal, request);
  }

  /** 料理の動画の送信先を発行する。送信した後、料理の登録で `media` に渡す */
  @Post('media/menu-videos')
  @RequireBusinessPermission('menu:write')
  prepareVideo(
    @CurrentStore() store: StoreContext,
    @ZodBody(menuVideoInput) input: z.output<typeof menuVideoInput>,
  ): Promise<MenuVideoUpload> {
    return this.media.prepareVideo(store, input);
  }

  @Get('dish-categories')
  @RequireBusinessPermission('menu:write')
  searchCategories(
    @CurrentStore() _store: StoreContext,
    @ZodQuery(dishCategoryInput) { q }: { q: string },
  ): Promise<DishCategoryChoice[]> {
    return this.categories.search(q);
  }

  /** 料理名から候補を返す。確定は店舗が行う */
  @Post('dish-categories/suggestions')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  suggestCategories(
    @CurrentStore() _store: StoreContext,
    @ZodBody(suggestCategoriesInput)
    { names }: z.output<typeof suggestCategoriesInput>,
  ): Promise<CategorySuggestion[]> {
    return this.categories.suggest(names);
  }
}
