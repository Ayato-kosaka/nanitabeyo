import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { UserBlocks } from './user-blocks.service';

/** #2402 利用者のブロック */
@Module({
  imports: [PrismaModule],
  providers: [UserBlocks],
  exports: [UserBlocks],
})
export class UserBlocksModule {}
