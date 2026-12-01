import { Body, Controller, Get, Module, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  ArrayNotEmpty, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import type { User } from '@asteai/types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { COUPON_PURPOSES, type CouponPurpose } from './pricing';
import { PromotionsService } from './promotions.service';

class ValidateCouponDto {
  @IsString() @MaxLength(40) code!: string;
  @IsIn(COUPON_PURPOSES) purpose!: CouponPurpose;
  /** The price the coupon would come off (paise). */
  @IsInt() @Min(0) @Max(100_000_000) amountMinor!: number;
}

class CreateCouponDto {
  @IsString() @MaxLength(40) code!: string;
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) percentOff?: number;
  @IsOptional() @IsInt() @Min(1) amountOffMinor?: number;
  @IsArray() @ArrayNotEmpty() @IsIn(COUPON_PURPOSES, { each: true }) appliesTo!: CouponPurpose[];
  @IsOptional() @IsBoolean() firstPurchaseOnly?: boolean;
  @IsOptional() @IsInt() @Min(1) maxRedemptions?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) perUserLimit?: number;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validUntil?: string;
}

class SetActiveDto {
  @IsBoolean() active!: boolean;
}

@ApiTags('promotions')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'))
@Controller()
export class PromotionsController {
  constructor(private readonly svc: PromotionsService) {}

  /** Checks a code and shows the discounted price; nothing is reserved. */
  @Post('coupons/validate')
  @Throttle({ short: { ttl: 60_000, limit: 20 } })
  validate(@CurrentUser() user: User, @Body() dto: ValidateCouponDto) {
    return this.svc.quoteCoupon(dto.code, dto.purpose, user.id, dto.amountMinor);
  }

  /** First-purchase, win-back and campaign offers on credit packs. */
  @Get('credits/offers')
  offers(@CurrentUser() user: User) {
    return this.svc.offersFor(user.id);
  }

  @Post('credits/offers/:id/claim')
  claim(@CurrentUser() user: User, @Param('id') id: string) {
    return this.svc.claimOffer(user.id, id);
  }
}

@ApiTags('promotions')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles('Admin')
@Controller('admin/coupons')
export class AdminCouponsController {
  constructor(private readonly svc: PromotionsService) {}

  @Get()
  list() {
    return this.svc.listCoupons();
  }

  @Post()
  create(@Body() dto: CreateCouponDto) {
    return this.svc.createCoupon(dto);
  }

  @Patch(':code')
  setActive(@Param('code') code: string, @Body() dto: SetActiveDto) {
    return this.svc.setCouponActive(code, dto.active);
  }
}

/** Coupons and credit-pack offers. */
@Module({
  controllers: [PromotionsController, AdminCouponsController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
