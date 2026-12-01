import {
  Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { paginate } from '../../common/utils/pagination';
import { AiModule } from '../ai/ai.module';
import { CertificatesModule } from '../certificates/certificates.module';
import { CreditsModule } from '../credits/credits.module';
import { InterviewsModule } from '../interviews/interviews.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { ExpertInterviewsService } from './expert-interviews.service';

class StartExpertInterviewDto {
  @IsOptional() @IsIn(['en', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa']) language?: string;
}

class CouponDto {
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
}

class VerifyOrderDto {
  @IsString() @MaxLength(64) orderId!: string;
  @IsString() @MaxLength(64) paymentId!: string;
  @IsString() @MaxLength(256) signature!: string;
}

@ApiTags('expert-interviews')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('expert-interviews')
export class ExpertInterviewsController {
  constructor(private readonly svc: ExpertInterviewsService) {}

  @Post()
  @Roles('Freelancer')
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  start(@CurrentUser() user: User, @Body() dto: StartExpertInterviewDto) {
    return this.svc.start(user, dto.language);
  }

  @Get()
  @Roles('Freelancer')
  mine(@CurrentUser() user: User) {
    return this.svc.listMine(user.id);
  }

  /** deeptech "/expert-interviews/certificates": certificates the expert has unlocked. */
  @Get('certificates')
  @Roles('Freelancer')
  certificates(@CurrentUser() user: User) {
    return this.svc.myCertificates(user.id);
  }

  @Get(':id')
  detail(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.detail(user, id);
  }

  @Post(':id/session')
  @Roles('Freelancer')
  session(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.session(user, id);
  }

  // ── Certificate paywall ──

  @Get(':id/certificate/status')
  status(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.certificateStatus(user, id);
  }

  @Post(':id/certificate/preview')
  @Roles('Freelancer')
  @HttpCode(200)
  preview(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: CouponDto) {
    return this.svc.preview(user, id, dto.couponCode);
  }

  @Post(':id/certificate/razorpay/order')
  @Roles('Freelancer')
  @Throttle({ short: { ttl: 60_000, limit: 10 } })
  order(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: CouponDto) {
    return this.svc.createOrder(user, id, dto.couponCode);
  }

  @Post(':id/certificate/razorpay/verify')
  @Roles('Freelancer')
  @HttpCode(200)
  verify(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: VerifyOrderDto) {
    return this.svc.verifyOrder(user, id, dto.orderId, dto.paymentId, dto.signature);
  }

  @Post(':id/certificate/credits')
  @Roles('Freelancer')
  @HttpCode(200)
  credits(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.payWithCredits(user, id);
  }

  /** 402 until the certificate is paid for or waived. */
  @Get(':id/certificate')
  async pdf(@CurrentUser() user: User, @Param('id') id: string, @Res() res: Response) {
    const pdf = await this.svc.certificatePdf(user, id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="asteai-expert-certificate-${id}.pdf"`,
      'Content-Length': String(pdf.length),
    });
    res.send(pdf);
  }
}

@ApiTags('expert-interviews')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('Admin')
@Controller('admin/expert-interviews')
export class AdminExpertInterviewsController {
  constructor(private readonly svc: ExpertInterviewsService) {}

  @Get()
  list(@Query('status') status?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    const p = paginate(page, limit, 50, 100);
    const allowed = ['in_progress', 'completed', 'abandoned'];
    return this.svc.adminList({ status: allowed.includes(status ?? '') ? status : undefined, limit: p.pageSize, offset: p.offset });
  }

  /** Unlocks the certificate without payment. */
  @Post(':id/certificate/waive')
  @HttpCode(200)
  waive(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.waive(user, id);
  }

  @Post(':id/certificate/regenerate')
  @HttpCode(200)
  regenerate(@CurrentUser() user: User, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.svc.regenerate(user, id);
  }
}

/** Expert vetting interviews on deeptech_ai, and their paid certificates. */
@Module({
  imports: [AiModule, CertificatesModule, CreditsModule, InterviewsModule, PromotionsModule],
  controllers: [ExpertInterviewsController, AdminExpertInterviewsController],
  providers: [ExpertInterviewsService],
  exports: [ExpertInterviewsService],
})
export class ExpertInterviewsModule {}
