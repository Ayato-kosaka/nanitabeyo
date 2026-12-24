import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { StaticMasterService } from '../static-master/static-master.service';
import { PermissionGuard } from './auth.guard';

const MASTERS: Record<string, object[]> = {
  permissions: [
    { id: 'p-view', name: 'tools.view' },
    { id: 'p-edit', name: 'tools.edit' },
  ],
  role_permissions: [
    { role_id: 'viewer', permission_id: 'p-view' },
    { role_id: 'admin', permission_id: 'p-view' },
    { role_id: 'admin', permission_id: 'p-edit' },
  ],
  user_roles: [
    { user_id: 'alice', role_id: 'admin' },
    { user_id: 'bob', role_id: 'viewer' },
  ],
};

const ask = (userId: string, masters: Record<string, object[] | Error>) => {
  const guard = new PermissionGuard(
    {
      getAllAndOverride: () => ['tools.view', 'tools.edit'],
    } as unknown as Reflector,
    {
      getStaticMaster: (table: string) =>
        masters[table] instanceof Error
          ? Promise.reject(masters[table])
          : Promise.resolve(masters[table]),
    } as unknown as StaticMasterService,
  );
  return guard.canActivate({
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ user: { id: userId } }) }),
  } as unknown as ExecutionContext);
};

describe('PermissionGuard', () => {
  it('求める権限を全部持つ人だけを通す', async () => {
    await expect(ask('alice', MASTERS)).resolves.toBe(true);
    await expect(ask('bob', MASTERS)).rejects.toThrow('Missing permission');
    await expect(ask('carol', MASTERS)).rejects.toThrow('Missing permission');
  });

  it.each(['permissions', 'role_permissions', 'user_roles'])(
    '%s が空でも、読めなくても、通さない',
    async (table) => {
      await expect(ask('alice', { ...MASTERS, [table]: [] })).rejects.toThrow(
        'Missing permission',
      );
      await expect(
        ask('alice', { ...MASTERS, [table]: new Error('down') }),
      ).rejects.toThrow('down');
    },
  );
});
