import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from "class-validator";
import { USER_STATUS_VALUES } from "./auth.constants.js";
export { USER_STATUS_VALUES };

export class WechatLoginRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  @ApiProperty({
    description: "uni.login 取得的微信临时授权码",
    maxLength: 512,
  })
  code!: string;

  @IsInt()
  @Min(1)
  @ApiProperty({
    description: "用户已确认的平台协议版本；当前为 1",
    minimum: 1,
    example: 1,
  })
  consentVersion!: number;
}

export class RefreshRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  @ApiProperty({ description: "刷新凭据", maxLength: 512 })
  refreshToken!: string;
}

export class UserDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: "禾伙搭用户" }) nickname!: string;
  @ApiProperty({ enum: USER_STATUS_VALUES }) status!: string;
}

export class CredentialResponseDto {
  @ApiProperty({ enum: ["active"], description: "凭据生命周期类别" })
  kind!: "active";
  @ApiProperty({ type: UserDto }) user!: UserDto;
  @ApiProperty({ description: "访问凭据，15 分钟有效" }) accessToken!: string;
  @ApiProperty({ description: "刷新凭据，随会话绝对期限失效" })
  refreshToken!: string;
  @ApiProperty({ example: "2026-10-24T12:15:00.000Z" })
  accessExpiresAt!: string;
  @ApiProperty({
    example: "2026-11-23T12:00:00.000Z",
    description: "会话绝对期限，刷新不会延长",
  })
  sessionExpiresAt!: string;
}

export class H5CredentialResponseDto {
  @ApiProperty({ enum: ["active"], description: "凭据生命周期类别" })
  kind!: "active";
  @ApiProperty({ type: UserDto }) user!: UserDto;
  @ApiProperty({ description: "访问凭据，15 分钟有效；H5 仅内存持有" })
  accessToken!: string;
  @ApiProperty({ example: "2026-10-24T12:15:00.000Z" })
  accessExpiresAt!: string;
  @ApiProperty({
    example: "2026-11-23T12:00:00.000Z",
    description:
      "会话绝对期限，刷新不会延长；刷新凭据通过 HttpOnly Cookie 托管",
  })
  sessionExpiresAt!: string;
}

export class CampusStatusDto {
  @ApiProperty({
    enum: ["unverified", "valid", "expired", "revoked"],
    description: "校园账号核验状态；不证明学生、实名或在读",
  })
  status!: "unverified" | "valid" | "expired" | "revoked";
  // nullable 字段必须显式声明 type，否则 openapi-typescript 生成 Record<string, never>。
  @ApiPropertyOptional({ type: String, nullable: true }) termId: string | null =
    null;
  @ApiPropertyOptional({ type: String, nullable: true })
  verifiedAt: string | null = null;
  @ApiPropertyOptional({ type: String, nullable: true })
  validUntil: string | null = null;
  @ApiPropertyOptional({
    type: String,
    example: "••••56",
    description: "仅在本人校园核验有效且校园账号编号可脱敏时返回尾两位",
  })
  maskedAccountNumber?: string;
}

export class AvailabilityDto {
  @ApiProperty({
    example: false,
    description: "组队业务是否对该账号开放；false 表示尚未开放",
  })
  teaming!: boolean;
}

export class ProfileResponseDto {
  @ApiProperty({ type: UserDto }) user!: UserDto;
  @ApiProperty({ type: CampusStatusDto }) campus!: CampusStatusDto;
  @ApiProperty({ type: AvailabilityDto }) availability!: AvailabilityDto;
}

export class UpdateProfileRequestDto {
  @IsString()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @Length(1, 20)
  @ApiProperty({
    description: "新昵称，trim 后 1–20 字",
    minLength: 1,
    maxLength: 20,
  })
  nickname!: string;
}

export class CampusIdentityProfileDto {
  @ApiProperty({ description: "学校登记姓名，仅本人可见，不表示在读证明" })
  name!: string;
  @ApiProperty({
    description: "学校账号编号；可能为学号或工号，仅本人可见",
  })
  accountNumber!: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      "按学校编码表识别的入学年份；工号、异常年份或未验证格式为 null，不作在读证明",
  })
  enrollmentYear!: number | null;
  @ApiProperty() source!: string;
  @ApiProperty({ format: "date-time" }) updatedAt!: string;
}

export class EditableStudentProfileDto {
  @ApiProperty({ type: String, nullable: true }) collegeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) major!: string | null;
  @ApiProperty({ type: String, nullable: true }) className!: string | null;
  @ApiProperty({ type: String, nullable: true, format: "date-time" })
  updatedAt!: string | null;
}

export class StudentProfileResponseDto {
  @ApiProperty({ type: CampusIdentityProfileDto, nullable: true })
  campusProfile!: CampusIdentityProfileDto | null;
  @ApiProperty() campusProfileUnavailable!: boolean;
  @ApiProperty({ type: EditableStudentProfileDto })
  editableProfile!: EditableStudentProfileDto;
}

export class UpdateStudentProfileRequestDto {
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  collegeId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  major?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 60 })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  className?: string | null;
}
