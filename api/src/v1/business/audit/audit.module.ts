import { Module } from '@nestjs/common';
import { AuditLogController } from './audit-log.controller';
import { AuditLogService } from './audit-log.service';

/** #2194 操作の履歴を見る・書き出す */
@Module({ controllers: [AuditLogController], providers: [AuditLogService] })
export class AuditModule {}
