import type { PrismaClient } from '../../../../shared/prisma/client';
import type { TableRow } from '../../../../shared/utils/devDB.types';
import { convertPrismaToSupabase_Config } from '../../../../shared/converters/convert_config';
import { convertPrismaToSupabase_Permissions } from '../../../../shared/converters/convert_permissions';
import { convertPrismaToSupabase_PromptFamilies } from '../../../../shared/converters/convert_prompt_families';
import { convertPrismaToSupabase_PromptVariants } from '../../../../shared/converters/convert_prompt_variants';
import { convertPrismaToSupabase_RolePermissions } from '../../../../shared/converters/convert_role_permissions';
import { convertPrismaToSupabase_UserRoles } from '../../../../shared/converters/convert_user_roles';

/** API が読む読み取り専用マスタ。`roles` は人が見るための名前だけなので、API は読まない */
export type StaticMasterTable =
  | 'config'
  | 'permissions'
  | 'role_permissions'
  | 'user_roles'
  | 'prompt_families'
  | 'prompt_variants';

/**
 * #2194 【設計】DB の行を、これまでの JSON と同じ形（日付は文字列）で返す。
 * 呼び出し側は、値がどこから来たかを知らなくてよい。
 */
export const STATIC_MASTER_READERS: {
  [T in StaticMasterTable]: (db: PrismaClient) => Promise<TableRow<T>[]>;
} = {
  config: async (db) =>
    (await db.config.findMany({ orderBy: { key: 'asc' } })).map(
      convertPrismaToSupabase_Config,
    ),
  permissions: async (db) =>
    (await db.permissions.findMany()).map(convertPrismaToSupabase_Permissions),
  role_permissions: async (db) =>
    (await db.role_permissions.findMany()).map(
      convertPrismaToSupabase_RolePermissions,
    ),
  user_roles: async (db) =>
    (await db.user_roles.findMany()).map(convertPrismaToSupabase_UserRoles),
  prompt_families: async (db) =>
    (await db.prompt_families.findMany()).map(
      convertPrismaToSupabase_PromptFamilies,
    ),
  prompt_variants: async (db) =>
    (await db.prompt_variants.findMany()).map(
      convertPrismaToSupabase_PromptVariants,
    ),
};
