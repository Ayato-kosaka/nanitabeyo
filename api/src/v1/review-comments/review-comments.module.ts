import { Module } from '@nestjs/common';
import { AuthModule } from '../../core/auth/auth.module';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { CloudTasksModule } from '../../core/cloud-tasks/cloud-tasks.module';
import { LedgerCoreModule } from '../../core/ledger';
import { LoggerModule } from '../../core/logger/logger.module';
import { RemoteConfigModule } from '../../core/remote-config/remote-config.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UserBlocksModule } from '../user-blocks/user-blocks.module';
import { UsersModule } from '../users/users.module';
import { ReviewCommentsController } from './review-comments.controller';
import { ReviewCommentsService } from './review-comments.service';
import { StoreCommentNoticesService } from './store-comment-notices.service';

/** #2377 レビューへのコメントと、店舗からの返信の通知。店舗の返信の登録は business/content/voices.service.ts */
@Module({
  imports: [
    AuthModule,
    BusinessCoreModule,
    CloudTasksModule,
    LedgerCoreModule,
    LoggerModule,
    NotificationsModule,
    PrismaModule,
    RemoteConfigModule,
    UserBlocksModule,
    UsersModule,
  ],
  controllers: [ReviewCommentsController],
  providers: [ReviewCommentsService, StoreCommentNoticesService],
  exports: [StoreCommentNoticesService],
})
export class ReviewCommentsModule {}
