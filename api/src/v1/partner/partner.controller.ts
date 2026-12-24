import {
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseFilters,
} from '@nestjs/common';
import {
  type PartnerConnection,
  type PartnerEventList,
  partnerEventsQuery,
  type PartnerEventsQuery,
  type PartnerLaunch,
  type PartnerLaunchInput,
  partnerLaunchInput,
  type PartnerPosTables,
  type PartnerPosTablesInput,
  partnerPosTablesInput,
  type PartnerReservation,
  type PartnerReservationList,
  partnerReservationsQuery,
  type PartnerReservationsQuery,
  type PartnerTableList,
  type PartnerTicketInput,
  partnerTicketInput,
  type PartnerTicketResult,
  posIdSchema,
} from '@shared/contracts/partner';
import {
  IdParam,
  ZodBody,
  ZodQuery,
  ZodValidationPipe,
} from '../../core/business';
import { SkipResponseWrap } from '../../core/interceptors/response-wrap.interceptor';
import { EmbedService } from './embed.service';
import { type PartnerCaller, PartnerConnections } from './partner-connections';
import { PartnerEvents } from './partner-events.service';
import { CurrentPartner, PartnerRoute } from './partner-key.guard';
import { PartnerReader } from './partner-reader.service';
import { PartnerProblemFilter } from './partner.problem';
import { TicketsService } from './tickets.service';

/** #2194 POS のサーバーが呼ぶ API。公開する文書は docs/api/partner-pos.openapi.json */
@Controller('v1/partner')
@UseFilters(PartnerProblemFilter)
@SkipResponseWrap()
export class PartnerController {
  constructor(
    private readonly connections: PartnerConnections,
    private readonly reader: PartnerReader,
    private readonly tickets: TicketsService,
    private readonly partnerEvents: PartnerEvents,
    private readonly embed: EmbedService,
  ) {}

  @Get('connection')
  @PartnerRoute(null)
  connection(
    @CurrentPartner() caller: PartnerCaller,
  ): Promise<PartnerConnection> {
    return this.reader.connection(caller);
  }

  @Get('tables')
  @PartnerRoute('reservations:read')
  tables(@CurrentPartner() caller: PartnerCaller): Promise<PartnerTableList> {
    return this.reader.tables(caller);
  }

  @Put('pos-tables')
  @PartnerRoute('tables:write')
  async posTables(
    @CurrentPartner() { link }: PartnerCaller,
    @ZodBody(partnerPosTablesInput) { tables }: PartnerPosTablesInput,
  ): Promise<PartnerPosTables> {
    return this.connections.saveTables(link, tables);
  }

  @Get('reservations')
  @PartnerRoute('reservations:read')
  reservations(
    @CurrentPartner() caller: PartnerCaller,
    @ZodQuery(partnerReservationsQuery) query: PartnerReservationsQuery,
  ): Promise<PartnerReservationList> {
    return this.reader.reservations(caller, query);
  }

  @Get('reservations/:id')
  @PartnerRoute('reservations:read')
  reservation(
    @CurrentPartner() caller: PartnerCaller,
    @IdParam('id') id: string,
  ): Promise<PartnerReservation> {
    return this.reader.reservation(caller, id);
  }

  @Put('tickets/:ticketId')
  @PartnerRoute('tickets:write')
  ticket(
    @CurrentPartner() caller: PartnerCaller,
    @Param('ticketId', new ZodValidationPipe(posIdSchema)) ticketId: string,
    @ZodBody(partnerTicketInput) input: PartnerTicketInput,
  ): Promise<PartnerTicketResult> {
    return this.tickets.put(caller, ticketId, input);
  }

  @Post('embed/launches')
  @HttpCode(201)
  @PartnerRoute('embed:launch')
  launch(
    @CurrentPartner() caller: PartnerCaller,
    @ZodBody(partnerLaunchInput) input: PartnerLaunchInput,
  ): Promise<PartnerLaunch> {
    return this.embed.launch(caller, input);
  }

  @Get('events')
  @PartnerRoute('reservations:read')
  events(
    @CurrentPartner() caller: PartnerCaller,
    @ZodQuery(partnerEventsQuery) query: PartnerEventsQuery,
  ): Promise<PartnerEventList> {
    return this.partnerEvents.list(caller, query);
  }
}
