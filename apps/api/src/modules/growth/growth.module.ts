import { Body, Controller, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
  ValidateNested,
} from 'class-validator';
import type { Request } from 'express';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { AiResultsKeyGuard } from '../../common/guards/ai-results-key.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { BotCheckService } from '../../common/security/bot-check.service';
import { paginate } from '../../common/utils/pagination';
import { BotCheckDto } from '../marketing/dto/marketing.dto';
import { CreditsModule } from '../credits/credits.module';
import { ExpertInterviewsModule } from '../expert-interviews/expert-interviews.module';
import { CurrencyService, ExternalMatchesService, type IncomingMatch } from './currency-matches.service';
import { PaypalService } from './paypal.service';
import { RewardsService } from './rewards.service';

class ClaimReferralDto { @IsString() @MaxLength(20) code!: string }

class PaypalOrderDto {
  @IsIn(['credit_topup', 'certificate']) purpose!: 'credit_topup' | 'certificate';
  @IsOptional() @IsString() @MaxLength(40) packId?: string;
  @IsOptional() @IsUUID('loose') interviewId?: string;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
}

class OptOutDto { @IsBoolean() optOut!: boolean }

class PublicOptOutDto extends BotCheckDto {
  /** The email address or profile URL that was suggested. */
  @IsString() @MaxLength(500) value!: string;
}

class IncomingMatchDto implements IncomingMatch {
  @IsUUID('loose') userId!: string;
  @IsIn(['job', 'profile']) kind!: 'job' | 'profile';
  @IsString() @MaxLength(40) source!: string;
  @IsString() @MaxLength(2000) sourceUrl!: string;
  @IsString() @MaxLength(300) title!: string;
  @IsOptional() @IsString() @MaxLength(200) organisation?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(2000) summary?: string;
  @IsNumber() @Min(0) @Max(1) score!: number;
  @IsOptional() @IsEmail() contactEmail?: string;
}
class IngestMatchesDto {
  @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => IncomingMatchDto) matches!: IncomingMatchDto[];
}

@ApiTags('growth')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller()
export class GrowthController {
  constructor(
    private readonly rewards: RewardsService,
    private readonly paypal: PaypalService,
    private readonly currency: CurrencyService,
    private readonly matches: ExternalMatchesService,
  ) {}

  // ── Referrals and check-in ──

  @Get('referrals/me')
  referrals(@CurrentUser() user: User) {
    return this.rewards.mine(user.id);
  }

  @Post('referrals/claim')
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  claim(@CurrentUser() user: User, @Body() dto: ClaimReferralDto) {
    return this.rewards.claim(user.id, dto.code);
  }

  @Get('checkin/status')
  checkinStatus(@CurrentUser() user: User) {
    return this.rewards.checkinStatus(user.id);
  }

  @Post('checkin')
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  checkin(@CurrentUser() user: User) {
    return this.rewards.checkin(user.id);
  }

  // ── PayPal ──

  @Post('paypal/orders')
  @Throttle({ short: { ttl: 60_000, limit: 10 } })
  paypalOrder(@CurrentUser() user: User, @Body() dto: PaypalOrderDto) {
    return this.paypal.createOrder(user, dto);
  }

  @Post('paypal/orders/:id/capture')
  @HttpCode(200)
  paypalCapture(@CurrentUser() user: User, @Param('id') id: string) {
    return this.paypal.capture(user, id);
  }

  // ── Currency ──

  @Get('currency/preferred')
  preferred(@CurrentUser() user: User) {
    return this.currency.preferred(user.id);
  }

  @Post('admin/currency/refresh')
  @Roles('Admin')
  @HttpCode(200)
  refreshRates() {
    return this.currency.refresh();
  }

  // ── External matches ──

  @Get('matches/external')
  listMatches(
    @CurrentUser() user: User, @Query('status') status?: string, @Query('minScore') minScore?: string,
    @Query('page') page?: string, @Query('limit') limit?: string,
  ) {
    const p = paginate(page, limit, 20, 100);
    const min = minScore === undefined ? undefined : Math.min(1, Math.max(0, Number(minScore) || 0));
    return this.matches.list(user.id, { status, minScore: min, limit: p.pageSize, offset: p.offset });
  }

  @Post('matches/external/:id/seen')
  @HttpCode(200)
  seen(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.matches.setStatus(user.id, id, 'seen');
  }

  @Post('matches/external/:id/dismiss')
  @HttpCode(200)
  dismiss(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.matches.setStatus(user.id, id, 'dismissed');
  }

  @Post('matches/external-optout')
  @HttpCode(200)
  optOut(@CurrentUser() user: User, @Body() dto: OptOutDto) {
    return this.matches.setOptOut(user.id, dto.optOut);
  }
}

@ApiTags('growth')
@Controller()
export class PublicGrowthController {
  constructor(
    private readonly currency: CurrencyService,
    private readonly matches: ExternalMatchesService,
    private readonly paypal: PaypalService,
    private readonly bots: BotCheckService,
  ) {}

  @Get('currency/rates')
  @Header('Cache-Control', 'public, max-age=600, s-maxage=600')
  rates() {
    return this.currency.rates();
  }

  /** What the browser needs to load PayPal's JS SDK (the client id is public). */
  @Get('paypal/config')
  paypalConfig() {
    return this.paypal.clientConfig;
  }

  @Post('public/external-optout')
  @HttpCode(200)
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  async publicOptOut(@Body() dto: PublicOptOutDto, @Req() req: Request) {
    if ((await this.bots.check({ ...dto, email: dto.value.includes('@') ? dto.value : undefined }, req.ip ?? null)) === 'drop') {
      return { optedOut: true };
    }
    return this.matches.publicOptOut(dto.value);
  }
}

/** deeptech_ai sourcing posts matches here with the results key. */
@ApiTags('internal')
@SkipThrottle()
@UseGuards(AiResultsKeyGuard)
@Controller('internal')
export class InternalMatchesController {
  constructor(private readonly matches: ExternalMatchesService) {}

  @Post('external-matches')
  @HttpCode(200)
  ingest(@Body() dto: IngestMatchesDto) {
    return this.matches.ingest(dto.matches);
  }
}

/** Referrals, daily check-in, PayPal, currency rates and external matches. */
@Module({
  imports: [CreditsModule, ExpertInterviewsModule],
  controllers: [GrowthController, PublicGrowthController, InternalMatchesController],
  providers: [RewardsService, PaypalService, CurrencyService, ExternalMatchesService],
  exports: [CurrencyService],
})
export class GrowthModule {}
