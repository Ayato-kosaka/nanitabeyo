import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import {
  type DraftTranslation,
  draftTranslationInput,
  type MenuReading,
  readMenuQuery,
  translateMenuInput,
  type TranslateMenuResult,
} from '@shared/contracts/menuReading';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../../core/business';
import { MenuReadingsService } from './menu-readings.service';
import { MenuTranslationsService } from './menu-translations.service';

@Controller('v1/business/stores/:storeId')
export class MenuAssistantController {
  constructor(
    private readonly readings: MenuReadingsService,
    private readonly translations: MenuTranslationsService,
  ) {}

  @Post('menu-readings')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  read(
    @CurrentStore() store: StoreContext,
    @ZodQuery(readMenuQuery) { page }: z.output<typeof readMenuQuery>,
    @Req() request: Request,
  ): Promise<MenuReading> {
    return this.readings.read(store, page, request);
  }

  @Post('menus/:menuId/translations')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  translateMenu(
    @CurrentStore() store: StoreContext,
    @IdParam('menuId') menuId: string,
    @ZodBody(translateMenuInput)
    { languages }: z.output<typeof translateMenuInput>,
  ): Promise<TranslateMenuResult> {
    return this.translations.translateMenu(store, menuId, languages);
  }

  @Post('translations')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  draft(
    @CurrentStore() store: StoreContext,
    @ZodBody(draftTranslationInput)
    input: z.output<typeof draftTranslationInput>,
  ): Promise<DraftTranslation> {
    return this.translations.draft(store, input);
  }
}
