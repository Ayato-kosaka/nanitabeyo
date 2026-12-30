import { Injectable } from '@nestjs/common';
import {
  MAX_READINGS_PER_DAY,
  type MenuReading,
} from '@shared/contracts/menuReading';
import type { Request } from 'express';
import type { StoreContext } from '../../../../core/business';
import { ImageIntake } from '../../media/image-intake';
import { linkedRestaurant } from '../../media/photos.service';
import { MenuReader } from '../menu-reader';
import { AssistantQuota } from './assistant-quota';
import { MenuAssistant } from './menu-assistant';

/** #2197 メニュー表の写真の読み取り。写真も結果も保存しない */
@Injectable()
export class MenuReadingsService {
  constructor(
    private readonly intake: ImageIntake,
    private readonly assistant: MenuAssistant,
    private readonly quota: AssistantQuota,
    private readonly reader: MenuReader,
  ) {}

  async read(
    store: StoreContext,
    page: number,
    request: Request,
  ): Promise<MenuReading> {
    linkedRestaurant(store);
    // 開けない写真で、1 日の回数を減らさない
    const { jpeg, warnings } = await this.intake.prepareForReading(request);
    await this.quota.take(store, 'menu_item.photo_read', MAX_READINGS_PER_DAY);
    const serviceDate = await this.reader.serviceDate(store);
    const [reading, tax] = await Promise.all([
      this.assistant.readMenu(jpeg, page),
      this.reader.tax(serviceDate),
    ]);
    return {
      reading,
      tax,
      warnings,
      isSample: this.assistant.isSample,
    };
  }
}
