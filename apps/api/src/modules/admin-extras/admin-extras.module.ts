import {
  Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { timingSafeEqual } from 'crypto';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { paginate } from '../../common/utils/pagination';
import { CurrencyService } from '../growth/currency-matches.service';
import { GrowthModule } from '../growth/growth.module';
import { AdminExtrasService } from './admin-extras.service';

class BanDto { @IsString() @MinLength(3) @MaxLength(500) reason!: string }

class EducationDto {
  @IsString() @MinLength(2) @MaxLength(200) institution!: string;
  @IsString() @MinLength(2) @MaxLength(120) degree!: string;
  @IsOptional() @IsString() @MaxLength(120) fieldOfStudy?: string;
  @IsOptional() @IsInt() @Min(1950) @Max(2100) startYear?: number;
  @IsOptional() @IsInt() @Min(1950) @Max(2100) endYear?: number;
  @IsOptional() @IsString() @MaxLength(60) certificateUploadId?: string;
}

class EducationUploadDto {
  @IsIn(['application/pdf', 'image/jpeg', 'image/png']) contentType!: string;
  @IsInt() @Min(1) @Max(5 * 1024 * 1024) sizeBytes!: number;
}

class EducationReviewDto { @IsOptional() @IsString() @MaxLength(1000) note?: string }

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('Admin')
@Controller('admin')
export class AdminExtrasController {
  constructor(private readonly svc: AdminExtrasService) {}

  @Get('users')
  users(
    @Query('q') search?: string, @Query('role') role?: string, @Query('status') status?: string,
    @Query('page') page?: string, @Query('limit') limit?: string,
  ) {
    const p = paginate(page, limit, 50, 200);
    const roles = ['Employer', 'Candidate', 'Freelancer', 'Buyer', 'Admin'];
    return this.svc.users({ search, role: roles.includes(role ?? '') ? role : undefined, status, limit: p.pageSize, offset: p.offset });
  }

  @Get('users/:id')
  user(@Param('id') id: string) {
    return this.svc.user(id);
  }

  @Post('users/:id/ban')
  @HttpCode(200)
  ban(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: BanDto) {
    return this.svc.ban(actor, id, dto.reason);
  }

  @Post('users/:id/unban')
  @HttpCode(200)
  unban(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.unban(actor, id);
  }

  @Post('users/:id/verify-email')
  @HttpCode(200)
  verifyEmail(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.verifyEmail(actor, id);
  }

  @Post('experts/:id/recalc-score')
  @HttpCode(200)
  recalc(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.recalcExpert(actor, id);
  }

  @Get('leaderboards')
  leaderboards() {
    return this.svc.leaderboards();
  }

  @Get('image-generation/experts')
  posterExperts() {
    return this.svc.posterExperts();
  }

  @Get('llm-usage')
  llmUsage(
    @Query('feature') feature?: string, @Query('model') model?: string, @Query('days') days?: string,
    @Query('page') page?: string, @Query('limit') limit?: string,
  ) {
    const p = paginate(page, limit, 50, 200);
    const d = Math.min(365, Math.max(1, Math.floor(Number(days)) || 30));
    return this.svc.llmUsage({ feature: feature?.slice(0, 40), model: model?.slice(0, 80), days: d, limit: p.pageSize, offset: p.offset });
  }

  @Get('enterprise/companies')
  companies() {
    return this.svc.enterpriseCompanies();
  }

  @Get('enterprise/companies/:id')
  company(@Param('id') id: string) {
    return this.svc.enterpriseCompany(id);
  }

  @Get('education')
  educationQueue(@Query('status') status?: string) {
    return this.svc.educationQueue(['pending', 'verified', 'rejected'].includes(status ?? '') ? status! : 'pending');
  }

  @Get('education/:id/certificate')
  educationCertificate(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.educationCertificateUrl(id);
  }

  @Post('education/:id/verify')
  @HttpCode(200)
  verifyEducation(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: EducationReviewDto) {
    return this.svc.reviewEducation(actor, id, 'verified', dto.note);
  }

  @Post('education/:id/reject')
  @HttpCode(200)
  rejectEducation(@CurrentUser() actor: User, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: EducationReviewDto) {
    return this.svc.reviewEducation(actor, id, 'rejected', dto.note);
  }
}

@ApiTags('education')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller('education')
export class EducationController {
  constructor(private readonly svc: AdminExtrasService) {}

  @Get()
  mine(@CurrentUser() user: User) {
    return this.svc.myEducation(user.id);
  }

  @Post('upload-url')
  @Throttle({ short: { ttl: 60_000, limit: 10 } })
  uploadUrl(@CurrentUser() user: User, @Body() dto: EducationUploadDto) {
    return this.svc.educationUploadUrl(user.id, dto);
  }

  @Post()
  add(@CurrentUser() user: User, @Body() dto: EducationDto) {
    return this.svc.addEducation(user.id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.removeEducation(user.id, id);
  }
}

/**
 * deeptech GET /cron/run: an external scheduler calls this with `x-cron-secret: CRON_SECRET`
 * (closed when unset). The API also runs its own in-process sweeps; this is for hosts that
 * prefer an outside trigger.
 */
@ApiTags('cron')
@SkipThrottle()
@Controller('cron')
export class CronController {
  constructor(
    private readonly svc: AdminExtrasService,
    private readonly currency: CurrencyService,
    private readonly config: ConfigService,
  ) {}

  @Post('run')
  @HttpCode(200)
  async run(@Headers('x-cron-secret') secret: string | undefined) {
    const expected = this.config.get<string>('CRON_SECRET') ?? '';
    const a = Buffer.from(secret ?? '');
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException();
    return { ...(await this.svc.runMaintenance()), currencyRatesUpdated: (await this.currency.refresh()).updated };
  }
}

@Module({
  imports: [GrowthModule],
  controllers: [AdminExtrasController, EducationController, CronController],
  providers: [AdminExtrasService],
})
export class AdminExtrasModule {}
