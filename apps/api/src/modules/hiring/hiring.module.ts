import {
  Body, Controller, Delete, Get, Header, HttpCode, Logger, Module, Param, ParseEnumPipe, Patch, Post, Put, Query, Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import Anthropic from '@anthropic-ai/sdk';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import type { Response } from 'express';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CreditsModule } from '../credits/credits.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ResumesModule } from '../resumes/resumes.module';
import { HiringService } from './hiring.service';
import { KNOCKOUT_OPERATORS, type KnockoutOperator } from './knockout';
import { ClaudeScreeningModel, SCREENING_MODEL } from './screening-model';
import { SOCIAL_PLATFORMS, type SocialPlatform } from './social-providers';

class AddReviewerDto { @IsUUID('loose') userId!: string }

class ReviewDto {
  @IsInt() @Min(1) @Max(5) rating!: number;
  @IsIn(['strong_yes', 'yes', 'maybe', 'no']) recommendation!: string;
  @IsOptional() @IsString() @MaxLength(4000) comment?: string;
}

class AnswerDto {
  @IsInt() @Min(0) @Max(50) question!: number;
  @IsString() @MaxLength(2000) answer!: string;
}
class ScreeningAnswersDto {
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => AnswerDto) answers!: AnswerDto[];
}

class OfferResponseDto {
  @IsIn(['accept', 'decline']) response!: 'accept' | 'decline';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class KnockoutRuleDto {
  @IsInt() @Min(0) @Max(50) question!: number;
  @IsIn(KNOCKOUT_OPERATORS) operator!: KnockoutOperator;
  @IsString() @MaxLength(200) value!: string;
}
class KnockoutRulesDto {
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => KnockoutRuleDto) rules!: KnockoutRuleDto[];
}

class BatchScreenDto {
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(32, { each: true }) applicationIds?: string[];
}

class DecisionDto {
  @IsIn(['advance', 'hold', 'reject']) decision!: 'advance' | 'hold' | 'reject';
  @IsOptional() @IsString() @MaxLength(2000) reasoning?: string;
}

class ShareJobDto {
  @IsArray() @ArrayMaxSize(10) @IsUUID('loose', { each: true }) accountIds!: string[];
  @IsOptional() @IsString() @MaxLength(1200) message?: string;
}

const platformPipe = new ParseEnumPipe(Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, p])));

@ApiTags('hiring')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller()
export class HiringController {
  constructor(private readonly svc: HiringService) {}

  // ── Reviewers and reviews ──

  @Get('requisitions/:reqId/reviewers')
  @Roles('Employer', 'Admin')
  reviewers(@CurrentUser() user: User, @Param('reqId') reqId: string) {
    return this.svc.reviewers(user, reqId);
  }

  @Post('requisitions/:reqId/reviewers')
  @Roles('Employer', 'Admin')
  addReviewer(@CurrentUser() user: User, @Param('reqId') reqId: string, @Body() dto: AddReviewerDto) {
    return this.svc.addReviewer(user, reqId, dto.userId);
  }

  @Delete('requisitions/:reqId/reviewers/:userId')
  @Roles('Employer', 'Admin')
  removeReviewer(@CurrentUser() user: User, @Param('reqId') reqId: string, @Param('userId') userId: string) {
    return this.svc.removeReviewer(user, reqId, userId);
  }

  @Get('applications/:appId/reviews')
  @Roles('Employer', 'Admin')
  reviews(@CurrentUser() user: User, @Param('appId') appId: string) {
    return this.svc.reviews(user, appId);
  }

  @Post('applications/:appId/reviews')
  @Roles('Employer', 'Admin')
  review(@CurrentUser() user: User, @Param('appId') appId: string, @Body() dto: ReviewDto) {
    return this.svc.review(user, appId, dto);
  }

  // ── Candidate ──

  @Get('applications/:appId/screening-questions')
  screeningQuestions(@CurrentUser() user: User, @Param('appId') appId: string) {
    return this.svc.screeningQuestions(user, appId);
  }

  @Post('applications/:appId/screening-answers')
  answerScreening(@CurrentUser() user: User, @Param('appId') appId: string, @Body() dto: ScreeningAnswersDto) {
    return this.svc.answerScreening(user, appId, dto.answers);
  }

  @Patch('applications/:appId/offer-response')
  respondToOffer(@CurrentUser() user: User, @Param('appId') appId: string, @Body() dto: OfferResponseDto) {
    return this.svc.respondToOffer(user, appId, dto.response, dto.note);
  }

  // ── Export ──

  @Get('requisitions/:reqId/candidates/export')
  @Roles('Employer', 'Admin')
  async export(@CurrentUser() user: User, @Param('reqId') reqId: string, @Res() res: Response) {
    const csv = await this.svc.exportCandidates(user, reqId);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="candidates-${reqId}.csv"`,
    });
    res.send('﻿' + csv);
  }

  // ── Knockout rules and AI screening ──

  @Get('requisitions/:reqId/knockout-rules')
  @Roles('Employer', 'Admin')
  knockoutRules(@CurrentUser() user: User, @Param('reqId') reqId: string) {
    return this.svc.knockoutRules(user, reqId);
  }

  @Put('requisitions/:reqId/knockout-rules')
  @Roles('Employer', 'Admin')
  setKnockoutRules(@CurrentUser() user: User, @Param('reqId') reqId: string, @Body() dto: KnockoutRulesDto) {
    return this.svc.setKnockoutRules(user, reqId, dto.rules);
  }

  @Post('applications/:appId/screen')
  @Roles('Employer', 'Admin')
  @Throttle({ short: { ttl: 60_000, limit: 20 } })
  screen(@CurrentUser() user: User, @Param('appId') appId: string) {
    return this.svc.screen(user, appId);
  }

  @Post('requisitions/:reqId/screen')
  @Roles('Employer', 'Admin')
  @Throttle({ short: { ttl: 60_000, limit: 3 } })
  screenBatch(@CurrentUser() user: User, @Param('reqId') reqId: string, @Body() dto: BatchScreenDto) {
    return this.svc.screenBatch(user, reqId, dto.applicationIds);
  }

  @Get('applications/:appId/screenings')
  @Roles('Employer', 'Admin')
  appScreenings(@CurrentUser() user: User, @Param('appId') appId: string) {
    return this.svc.screenings(user, { appId });
  }

  @Get('requisitions/:reqId/screenings')
  @Roles('Employer', 'Admin')
  reqScreenings(@CurrentUser() user: User, @Param('reqId') reqId: string) {
    return this.svc.screenings(user, { reqId });
  }

  @Post('screenings/:id/decision')
  @Roles('Employer', 'Admin')
  @HttpCode(200)
  decide(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: DecisionDto) {
    return this.svc.decide(user, id, dto.decision, dto.reasoning);
  }

  // ── Social ──

  @Get('hire/social/platforms')
  @Roles('Employer', 'Admin')
  platforms() {
    return this.svc.availablePlatforms();
  }

  @Get('hire/social/accounts')
  @Roles('Employer', 'Admin')
  accounts(@CurrentUser() user: User) {
    return this.svc.accounts(user);
  }

  @Get('hire/social/connect/:platform')
  @Roles('Employer', 'Admin')
  connect(@CurrentUser() user: User, @Param('platform', platformPipe) platform: SocialPlatform) {
    return this.svc.connectUrl(user, platform);
  }

  @Delete('hire/social/accounts/:id')
  @Roles('Employer', 'Admin')
  disconnect(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.disconnect(user, id);
  }

  @Get('hire/social/stats')
  @Roles('Employer', 'Admin')
  stats(@CurrentUser() user: User) {
    return this.svc.socialStats(user);
  }

  @Post('requisitions/:reqId/share')
  @Roles('Employer', 'Admin')
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  share(@CurrentUser() user: User, @Param('reqId') reqId: string, @Body() dto: ShareJobDto) {
    return this.svc.shareJob(user, reqId, dto.accountIds, dto.message);
  }

  @Get('requisitions/:reqId/shares')
  @Roles('Employer', 'Admin')
  shares(@CurrentUser() user: User, @Param('reqId') reqId: string) {
    return this.svc.shares(user, reqId);
  }
}

/** The OAuth provider redirects the browser here (no session header on that request). */
@ApiTags('hiring')
@SkipThrottle()
@Controller('hire/social/callback')
export class SocialCallbackController {
  constructor(private readonly svc: HiringService) {}

  @Get(':platform')
  @Header('Cache-Control', 'no-store')
  async callback(
    @Param('platform', platformPipe) platform: SocialPlatform,
    @Query('code') code: string | undefined, @Query('state') state: string | undefined, @Res() res: Response,
  ) {
    res.redirect(302, await this.svc.connectCallback(platform, code, state));
  }
}

/** Hiring extras: reviewers, reviews, offers, export, AI screening, social job posts. */
@Module({
  imports: [JwtModule.register({}), CreditsModule, NotificationsModule, ResumesModule],
  controllers: [HiringController, SocialCallbackController],
  providers: [
    HiringService,
    {
      provide: SCREENING_MODEL,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const apiKey = config.get<string>('ANTHROPIC_API_KEY');
        if (!apiKey) {
          new Logger('HiringModule').warn('ANTHROPIC_API_KEY not set: AI screening is disabled');
          return null;
        }
        return new ClaudeScreeningModel(
          new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1 }),
          config.get<string>('SCREENING_MODEL') ?? 'claude-opus-5-5',
        );
      },
    },
  ],
})
export class HiringModule {}
