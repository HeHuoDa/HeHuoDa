import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  Min,
} from "class-validator";
import {
  CredentialResponseDto,
  H5CredentialResponseDto,
} from "../auth/auth.dto.js";

// 匿名登录没有平台会话，客户端必须同时提交事务 ID 与持有凭证。
// 仅凭事务 ID 无法读取、刷新或提交，持有凭证只以 SHA-256 摘要落库。
export class SchoolLoginHolderQueryDto {
  @ApiProperty({
    maxLength: 512,
    description: "创建事务时下发的持有凭证；仅服务端保存其摘要",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  holderToken!: string;
}

export class SchoolLoginSubmitDto extends SchoolLoginHolderQueryDto {
  @ApiProperty({ maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/u)
  @MaxLength(128)
  account!: string;

  @ApiProperty({ maxLength: 512, writeOnly: true })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  password!: string;

  @ApiProperty({ maxLength: 32, writeOnly: true })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  captcha!: string;

  @ApiProperty({ maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  challengeVersion!: string;

  @ApiProperty({
    minimum: 1,
    description: "用户已确认的统一身份认证说明版本",
  })
  @IsInt()
  @Min(1)
  consentVersion!: number;
}

export class SchoolLoginSmsSendDto extends SchoolLoginHolderQueryDto {
  @ApiProperty({ maxLength: 20, description: "学校已绑定手机号" })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @Matches(/^1[3-9]\d{9}$/)
  @MaxLength(20)
  phone!: string;

  @ApiProperty({ maxLength: 32, writeOnly: true })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  captcha!: string;

  @ApiProperty({ maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  challengeVersion!: string;

  @ApiProperty({
    minimum: 1,
    description: "用户已确认的统一身份认证说明版本",
  })
  @IsInt()
  @Min(1)
  consentVersion!: number;
}

export class SchoolLoginSmsSubmitDto extends SchoolLoginHolderQueryDto {
  @ApiProperty({ maxLength: 20, description: "接收短信验证码的绑定手机号" })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @Matches(/^1[3-9]\d{9}$/)
  @MaxLength(20)
  phone!: string;

  @ApiProperty({ maxLength: 32, writeOnly: true })
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  smsCode!: string;

  @ApiProperty({
    minimum: 1,
    description: "用户已确认的统一身份认证说明版本",
  })
  @IsInt()
  @Min(1)
  consentVersion!: number;
}

export class SchoolLoginChallengeDto {
  @ApiProperty() version!: string;
  @ApiProperty() imageDataUrl!: string;
  @ApiProperty({ format: "date-time" }) expiresAt!: string;
}

export class SchoolLoginTransactionDto {
  @ApiProperty() id!: string;
  @ApiProperty({
    enum: [
      "waiting",
      "processing",
      "succeeded",
      "failed",
      "cancelled",
      "expired",
    ],
  })
  status!: string;
  @ApiProperty({ format: "date-time" }) expiresAt!: string;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiProperty({ type: SchoolLoginChallengeDto, required: false })
  challenge?: SchoolLoginChallengeDto;
}

export class SchoolLoginChallengeResponseDto extends SchoolLoginTransactionDto {
  @ApiProperty({
    description:
      "持有凭证，只在创建与刷新验证码时下发；后续请求必须回传，服务端只保存摘要",
  })
  holderToken!: string;
}

export class SchoolLoginSmsSendResponseDto extends SchoolLoginTransactionDto {
  @ApiProperty() challengeVersion!: string;
  @ApiProperty() cooldownSeconds!: number;
  @ApiProperty({ format: "date-time" }) resendAvailableAt!: string;
}

export class SchoolLoginCredentialDto {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ format: "date-time" }) expiresAt!: string;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiPropertyOptional({
    type: CredentialResponseDto,
    description:
      "仅成功的首次原生登录下发一次；H5 Cookie 通道请使用 /submit/h5",
  })
  credential?: CredentialResponseDto;
}

export class SchoolLoginH5CredentialDto {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ format: "date-time" }) expiresAt!: string;
  @ApiProperty({ type: String, nullable: true }) reason!: string | null;
  @ApiPropertyOptional({
    type: H5CredentialResponseDto,
    description:
      "仅成功的首次 H5 登录下发一次；刷新凭据通过 HttpOnly Cookie 下发，JSON 不包含 refreshToken",
  })
  credential?: H5CredentialResponseDto;
}
