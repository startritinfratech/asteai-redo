import {
  Body, Controller, Get, HttpCode, Module, Param, Patch, Post, Res, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Response } from 'express';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { ApplicationsModule } from '../applications/applications.module';
import { InterviewsModule } from '../interviews/interviews.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ResumesModule } from '../resumes/resumes.module';
import { ApplicationInterviewsService, type UploadedDocument } from './application-interviews.service';

class ScheduleInterviewDto {
  @IsOptional() @IsIn(['en', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa']) language?: string;
  /** Ask for an identity document check before the interview. */
  @IsOptional() @IsBoolean() requireDocument?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(30) expiresInDays?: number;
}

class CancelInterviewDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class VerifyDocumentDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dob?: string;
}

@ApiTags('application-interviews')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller()
export class ApplicationInterviewsController {
  constructor(private readonly svc: ApplicationInterviewsService) {}

  // ── Employer ──

  @Post('applications/:appId/interview')
  @Roles('Employer', 'Admin')
  schedule(@CurrentUser() user: User, @Param('appId') appId: string, @Body() dto: ScheduleInterviewDto) {
    return this.svc.schedule(user, appId, dto);
  }

  /** Interviews of one application (the candidate sees only status, the company everything). */
  @Get('applications/:appId/interviews')
  forApplication(@CurrentUser() user: User, @Param('appId') appId: string) {
    return this.svc.forApplication(user, appId);
  }

  /** Every interview for a job, best technical score first (deeptech "scorers"). */
  @Get('requisitions/:reqId/interviews')
  @Roles('Employer', 'Admin')
  forRequisition(@CurrentUser() user: User, @Param('reqId') reqId: string) {
    return this.svc.forRequisition(user, reqId);
  }

  @Patch('application-interviews/:id/cancel')
  @Roles('Employer', 'Admin')
  cancel(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: CancelInterviewDto) {
    return this.svc.cancel(user, id, dto.reason);
  }

  @Get('application-interviews/:id/report')
  @Roles('Employer', 'Admin')
  report(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.report(user, id);
  }

  @Get('application-interviews/:id/report/pdf')
  @Roles('Employer', 'Admin')
  async reportPdf(@CurrentUser() user: User, @Param('id') id: string, @Res() res: Response) {
    const pdf = await this.svc.reportPdf(user, id);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="interview-report-${id}.pdf"`,
      'Content-Length': String(pdf.length),
    });
    res.send(pdf);
  }

  // ── Candidate ──

  @Get('application-interviews/mine')
  mine(@CurrentUser() user: User) {
    return this.svc.mine(user);
  }

  @Get('application-interviews/:id')
  detail(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.candidateDetail(user, id);
  }

  @Post('application-interviews/:id/start')
  @HttpCode(200)
  start(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.start(user, id);
  }

  /** multipart/form-data: `document` (JPEG, PNG or PDF, ≤ 8 MB) and optional `dob`. */
  @Post('application-interviews/:id/verify-document')
  @HttpCode(200)
  @Throttle({ short: { ttl: 60_000, limit: 5 } })
  @UseInterceptors(FileInterceptor('document', { limits: { fileSize: 8 * 1024 * 1024, files: 1 } }))
  verifyDocument(
    @CurrentUser() user: User, @Param('id') id: string,
    @UploadedFile() file: UploadedDocument | undefined, @Body() dto: VerifyDocumentDto,
  ) {
    return this.svc.verifyDocument(user, id, file, dto.dob);
  }
}

/** Company AI interviews of job applicants (deeptech_ai enterprise interview). */
@Module({
  imports: [ApplicationsModule, InterviewsModule, NotificationsModule, ResumesModule],
  controllers: [ApplicationInterviewsController],
  providers: [ApplicationInterviewsService],
  exports: [ApplicationInterviewsService],
})
export class ApplicationInterviewsModule {}
