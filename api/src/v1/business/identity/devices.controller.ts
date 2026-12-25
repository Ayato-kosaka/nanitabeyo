import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  claimDeviceInput,
  createDeviceCodeInput,
  createStaffInput,
  type DeviceCode,
  type DeviceCredential,
  deviceHeartbeatInput,
  type DeviceHeartbeatResult,
  type DeviceSummary,
  openStaffSessionInput,
  revokeDeviceInput,
  setPinInput,
  type StaffMember,
  staffOrderInput,
  type StaffSessionResult,
  type StaffSummary,
  stepUpInput,
  type StepUpResult,
  updateDeviceInput,
  updateStaffInput,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  type ActorContext,
  BusinessContextService,
  CurrentActor,
  CurrentStore,
  IdParam,
  PublicBusinessRoute,
  RequireBusinessPermission,
  RequireDevice,
  type StoreContext,
  ThrottleAuth,
  ThrottlePublicAuth,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { DevicesService } from './devices.service';
import { StaffService } from './staff.service';

const deviceActorOf = (actor: ActorContext) => {
  if (actor.kind === 'device' || actor.kind === 'staff') return actor;
  throw new Error('DEVICE_ACTOR_EXPECTED');
};
const deviceIdOf = (actor: ActorContext) => deviceActorOf(actor).deviceId;

@Controller('v1/business')
export class DevicesController {
  constructor(
    private readonly devices: DevicesService,
    private readonly staff: StaffService,
    private readonly context: BusinessContextService,
  ) {}

  @Post('devices/claim')
  @ThrottlePublicAuth()
  @PublicBusinessRoute('まだ鍵を持たない端末が、登録コードだけで通る')
  claim(
    @ZodBody(claimDeviceInput) input: z.output<typeof claimDeviceInput>,
  ): Promise<DeviceCredential> {
    return this.devices.claim(input);
  }

  @Post('stores/:storeId/device-codes')
  @RequireBusinessPermission('device:write', { allow: ['member'] })
  createCode(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createDeviceCodeInput)
    input: z.output<typeof createDeviceCodeInput>,
  ): Promise<DeviceCode> {
    return this.devices.createCode(store, actor, input);
  }

  @Get('stores/:storeId/devices')
  @RequireBusinessPermission('device:write')
  list(@CurrentStore() store: StoreContext): Promise<DeviceSummary[]> {
    return this.devices.list(store.storeId);
  }

  @Patch('stores/:storeId/devices/:deviceId')
  @HttpCode(204)
  @RequireBusinessPermission('device:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('deviceId') deviceId: string,
    @ZodBody(updateDeviceInput) input: z.output<typeof updateDeviceInput>,
  ): Promise<void> {
    return this.devices.update(store, deviceId, input);
  }

  @Delete('stores/:storeId/devices/:deviceId')
  @HttpCode(204)
  @RequireBusinessPermission('device:write')
  revoke(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('deviceId') deviceId: string,
    @ZodQuery(revokeDeviceInput)
    { reason }: z.output<typeof revokeDeviceInput>,
  ): Promise<void> {
    return this.devices.revoke(store, actor, deviceId, reason);
  }

  @Post('stores/:storeId/device-heartbeat')
  @HttpCode(200)
  @RequireDevice()
  heartbeat(
    @CurrentActor() actor: ActorContext,
    @ZodBody(deviceHeartbeatInput) input: z.output<typeof deviceHeartbeatInput>,
  ): Promise<DeviceHeartbeatResult> {
    return this.devices.heartbeat(deviceIdOf(actor), input);
  }

  // ---- 人と PIN ----

  @Get('stores/:storeId/staff-roster')
  @RequireBusinessPermission('reservation:read')
  roster(@CurrentStore() store: StoreContext): Promise<StaffMember[]> {
    return this.devices.roster(store.storeId);
  }

  @Post('stores/:storeId/staff-session')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireDevice()
  openSession(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(openStaffSessionInput)
    input: z.output<typeof openStaffSessionInput>,
  ): Promise<StaffSessionResult> {
    return this.devices.openSession(store, deviceIdOf(actor), input);
  }

  @Delete('stores/:storeId/staff-session')
  @HttpCode(204)
  @RequireDevice()
  closeSession(@CurrentActor() actor: ActorContext): Promise<void> {
    return this.devices.closeSession(deviceIdOf(actor));
  }

  /** 店長の「この 1 回だけ」。返った鍵を `x-step-up` に付けて、同じ要求を送り直す */
  @Post('stores/:storeId/step-up')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireDevice()
  approveOnce(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(stepUpInput) input: z.output<typeof stepUpInput>,
  ): Promise<StepUpResult> {
    return this.devices.approveOnce(
      store,
      deviceActorOf(actor),
      this.context.deviceAccess(input.permission),
      input,
    );
  }

  @Get('stores/:storeId/staff')
  @RequireBusinessPermission('staff:write')
  listStaff(@CurrentStore() store: StoreContext): Promise<StaffSummary[]> {
    return this.staff.list(store.storeId);
  }

  @Post('stores/:storeId/staff')
  @RequireBusinessPermission('staff:write')
  createStaff(
    @CurrentStore() store: StoreContext,
    @ZodBody(createStaffInput) input: z.output<typeof createStaffInput>,
  ): Promise<{ id: string }> {
    return this.staff.create(store, input);
  }

  @Put('stores/:storeId/staff/:staffId/pin')
  @HttpCode(204)
  @RequireBusinessPermission('staff:write')
  setPin(
    @CurrentStore() store: StoreContext,
    @IdParam('staffId') staffId: string,
    @ZodBody(setPinInput) { pin }: z.output<typeof setPinInput>,
  ): Promise<void> {
    return this.staff.setPin(store, staffId, pin);
  }

  @Patch('stores/:storeId/staff/:staffId')
  @HttpCode(204)
  @RequireBusinessPermission('staff:write')
  updateStaff(
    @CurrentStore() store: StoreContext,
    @IdParam('staffId') staffId: string,
    @ZodBody(updateStaffInput) input: z.output<typeof updateStaffInput>,
  ): Promise<void> {
    return this.staff.update(store, staffId, input);
  }

  @Post('stores/:storeId/staff/:staffId/leave')
  @HttpCode(204)
  @RequireBusinessPermission('staff:write')
  leaveStaff(
    @CurrentStore() store: StoreContext,
    @IdParam('staffId') staffId: string,
  ): Promise<void> {
    return this.staff.leave(store, staffId);
  }

  @Post('stores/:storeId/staff/:staffId/return')
  @HttpCode(204)
  @RequireBusinessPermission('staff:write')
  returnStaff(
    @CurrentStore() store: StoreContext,
    @IdParam('staffId') staffId: string,
  ): Promise<void> {
    return this.staff.return(store, staffId);
  }

  @Put('stores/:storeId/staff-order')
  @HttpCode(204)
  @RequireBusinessPermission('staff:write')
  reorderStaff(
    @CurrentStore() store: StoreContext,
    @ZodBody(staffOrderInput) { staffIds }: z.output<typeof staffOrderInput>,
  ): Promise<void> {
    return this.staff.reorder(store, staffIds);
  }
}
