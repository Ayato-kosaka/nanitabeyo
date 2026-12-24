import { Module } from '@nestjs/common';
import { LpEventsController } from './lp-events.controller';

/** #2194 紹介サイトの計測 */
@Module({ controllers: [LpEventsController] })
export class LpEventsModule {}
