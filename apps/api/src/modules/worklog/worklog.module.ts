import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable,
  Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Pool } from 'pg';
import type { User } from '@asteai/types';
import { IsCalendarDate } from '../../common/validators/is-calendar-date';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { DB_POOL } from '../../database/database.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotificationsService } from '../notifications/notifications.service';

class TimeEntryDto {
  @IsCalendarDate() workDate!: string;
  @IsInt() @Min(1) @Max(1440) minutes!: number;
  @IsString() @MinLength(3) @MaxLength(2000) description!: string;
}

class ReviewDto { @IsOptional() @IsString() @MaxLength(1000) note?: string }

class WorkLogDto {
  @IsString() @MinLength(3) @MaxLength(200) title!: string;
  @IsOptional() @IsString() @MaxLength(4000) summary?: string;
  @IsOptional() @IsCalendarDate() sprintStart?: string;
  @IsOptional() @IsCalendarDate() sprintEnd?: string;
}

class FinishSprintDto { @IsOptional() @IsString() @MaxLength(4000) summary?: string }

type Actor = Pick<User, 'id' | 'role'>;

/**
 * Time tracking on hourly / daily / sprint contracts (deeptech /time-entries and
 * /work-logs): the expert logs time and sprint work, submits entries, the buyer approves
 * or rejects them. Money still moves through the contract's escrow milestones.
 */
@Injectable()
export class WorklogService {
  constructor(@Inject(DB_POOL) private readonly db: Pool, private readonly notifications: NotificationsService) {}

  private async contract(user: Actor, id: string) {
    const { rows } = await this.db.query(
      `SELECT id, buyer_id, expert_id, engagement_model, status, title FROM contracts WHERE id = $1`, [id],
    );
    const c = rows[0];
    if (!c) throw new NotFoundException('Contract not found');
    if (user.role !== 'Admin' && user.id !== c.buyer_id && user.id !== c.expert_id) throw new ForbiddenException();
    return c;
  }

  private async asExpert(user: Actor, contractId: string) {
    const c = await this.contract(user, contractId);
    if (c.expert_id !== user.id) throw new ForbiddenException('Only the contract’s expert logs time');
    if (c.status !== 'active') throw new ConflictException('Time can only be logged on an active contract');
    if (c.engagement_model === 'fixed') throw new BadRequestException('Fixed-price contracts are paid by milestone, not time');
    return c;
  }

  // ── Time entries ──

  async logTime(user: Actor, contractId: string, dto: TimeEntryDto) {
    await this.asExpert(user, contractId);
    // "Today" is the expert's own date, which can be up to 14 hours ahead of UTC.
    if (Date.parse(dto.workDate) > Date.now() + 14 * 3_600_000) throw new BadRequestException('Time cannot be logged for a future date');
    const { rows } = await this.db.query(
      `INSERT INTO time_entries (contract_id, expert_id, work_date, minutes, description) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [contractId, user.id, dto.workDate, dto.minutes, dto.description],
    );
    return rows[0];
  }

  async entries(user: Actor, contractId: string) {
    await this.contract(user, contractId);
    const { rows } = await this.db.query(
      `SELECT * FROM time_entries WHERE contract_id = $1 ORDER BY work_date DESC, created_at DESC LIMIT 500`, [contractId],
    );
    return rows;
  }

  async summary(user: Actor, contractId: string) {
    await this.contract(user, contractId);
    const { rows } = await this.db.query(
      `SELECT status, COUNT(*)::int AS entries, COALESCE(SUM(minutes), 0)::int AS minutes
         FROM time_entries WHERE contract_id = $1 GROUP BY status`,
      [contractId],
    );
    const by = Object.fromEntries(rows.map((r) => [r.status, { entries: r.entries, hours: Math.round((r.minutes / 60) * 100) / 100 }]));
    return { contractId, byStatus: by };
  }

  private async entry(user: Actor, id: string) {
    const { rows } = await this.db.query(`SELECT * FROM time_entries WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Time entry not found');
    const c = await this.contract(user, rows[0].contract_id);
    return { entry: rows[0], contract: c };
  }

  async submit(user: Actor, id: string) {
    const { entry, contract } = await this.entry(user, id);
    if (entry.expert_id !== user.id) throw new ForbiddenException();
    if (!['draft', 'rejected'].includes(entry.status)) throw new ConflictException('Only draft or rejected entries can be submitted');
    const { rows } = await this.db.query(
      `UPDATE time_entries SET status = 'submitted', submitted_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *`, [id],
    );
    await this.notifications.send(contract.buyer_id, `New time submitted on ${contract.title ?? contract.id}`, `/platform/contracts/${contract.id}`);
    return rows[0];
  }

  async review(user: Actor, id: string, decision: 'approved' | 'rejected', note?: string) {
    const { entry, contract } = await this.entry(user, id);
    if (contract.buyer_id !== user.id && user.role !== 'Admin') throw new ForbiddenException('Only the buyer reviews time');
    if (entry.status !== 'submitted') throw new ConflictException('Only submitted entries can be reviewed');
    if (decision === 'rejected' && !note?.trim()) throw new BadRequestException('Say why the entry is rejected');
    const { rows } = await this.db.query(
      `UPDATE time_entries SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [id, decision, note?.trim() || null, user.id],
    );
    await this.notifications.send(entry.expert_id, `Your time entry was ${decision}`, `/platform/contracts/${contract.id}`);
    return rows[0];
  }

  // ── Work logs (sprints) ──

  async createLog(user: Actor, contractId: string, dto: WorkLogDto) {
    await this.asExpert(user, contractId);
    if (dto.sprintStart && dto.sprintEnd && dto.sprintEnd < dto.sprintStart) {
      throw new BadRequestException('The sprint cannot end before it starts');
    }
    const { rows } = await this.db.query(
      `INSERT INTO work_logs (contract_id, expert_id, title, summary, sprint_start, sprint_end) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [contractId, user.id, dto.title, dto.summary ?? '', dto.sprintStart ?? null, dto.sprintEnd ?? null],
    );
    return rows[0];
  }

  async logs(user: Actor, contractId: string) {
    await this.contract(user, contractId);
    const { rows } = await this.db.query(`SELECT * FROM work_logs WHERE contract_id = $1 ORDER BY created_at DESC`, [contractId]);
    return rows;
  }

  async myLogs(user: Actor) {
    const { rows } = await this.db.query(
      `SELECT w.*, c.title AS contract_title FROM work_logs w JOIN contracts c ON c.id = w.contract_id
        WHERE w.expert_id = $1 ORDER BY w.created_at DESC LIMIT 200`,
      [user.id],
    );
    return rows;
  }

  async finishSprint(user: Actor, id: string, summary?: string) {
    const { rows } = await this.db.query(`SELECT * FROM work_logs WHERE id = $1`, [id]);
    const log = rows[0];
    if (!log || log.expert_id !== user.id) throw new NotFoundException('Work log not found');
    if (log.status === 'finished') throw new ConflictException('This sprint is already finished');
    const { rows: done } = await this.db.query(
      `UPDATE work_logs SET status = 'finished', finished_at = NOW(), summary = COALESCE($2, summary), updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [id, summary ?? null],
    );
    const c = await this.contract(user, log.contract_id);
    await this.notifications.send(c.buyer_id, `Sprint "${log.title}" was marked finished`, `/platform/contracts/${c.id}`);
    return done[0];
  }
}

@ApiTags('worklog')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller()
export class WorklogController {
  constructor(private readonly svc: WorklogService) {}

  @Post('contracts/:contractId/time-entries')
  logTime(@CurrentUser() user: User, @Param('contractId') contractId: string, @Body() dto: TimeEntryDto) {
    return this.svc.logTime(user, contractId, dto);
  }

  @Get('contracts/:contractId/time-entries')
  entries(@CurrentUser() user: User, @Param('contractId') contractId: string) {
    return this.svc.entries(user, contractId);
  }

  @Get('contracts/:contractId/time-entries/summary')
  summary(@CurrentUser() user: User, @Param('contractId') contractId: string) {
    return this.svc.summary(user, contractId);
  }

  @Post('time-entries/:id/submit')
  @HttpCode(200)
  submit(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.submit(user, id);
  }

  @Post('time-entries/:id/approve')
  @HttpCode(200)
  approve(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReviewDto) {
    return this.svc.review(user, id, 'approved', dto.note);
  }

  @Post('time-entries/:id/reject')
  @HttpCode(200)
  reject(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReviewDto) {
    return this.svc.review(user, id, 'rejected', dto.note);
  }

  @Post('contracts/:contractId/work-logs')
  createLog(@CurrentUser() user: User, @Param('contractId') contractId: string, @Body() dto: WorkLogDto) {
    return this.svc.createLog(user, contractId, dto);
  }

  @Get('contracts/:contractId/work-logs')
  logs(@CurrentUser() user: User, @Param('contractId') contractId: string) {
    return this.svc.logs(user, contractId);
  }

  @Get('work-logs/mine')
  myLogs(@CurrentUser() user: User) {
    return this.svc.myLogs(user);
  }

  @Patch('work-logs/:id/finish-sprint')
  finish(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: FinishSprintDto) {
    return this.svc.finishSprint(user, id, dto.summary);
  }
}

@Module({
  imports: [NotificationsModule],
  controllers: [WorklogController],
  providers: [WorklogService],
})
export class WorklogModule {}
