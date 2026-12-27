import { Permission } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsEnum, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
const Username = () => Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value));
const PASSWORD = { message: 'Le mot de passe doit contenir entre 8 et 128 caractères.' };
const NAME = { message: 'Le nom est obligatoire (100 caractères maximum).' };

export class LoginDto {
  @Username() @IsString() @MaxLength(30) username: string;
  @IsString() @MaxLength(128) password: string;
}

export class SetupDto {
  @Username()
  @Matches(/^[a-z0-9._-]{3,30}$/, {
    message: "L'identifiant doit contenir 3 à 30 caractères : lettres sans accent, chiffres, point ou tiret.",
  })
  username: string;
  @Trim() @IsString() @Length(1, 100, NAME) fullName: string;
  @IsString() @Length(8, 128, PASSWORD) password: string;
}

export class CreateUserDto extends SetupDto {
  @IsArray() @ArrayUnique() @IsEnum(Permission, { each: true }) permissions: Permission[];
}

export class UpdateUserDto {
  @IsOptional() @Trim() @IsString() @Length(1, 100, NAME) fullName?: string;
  @IsOptional() @IsArray() @ArrayUnique() @IsEnum(Permission, { each: true }) permissions?: Permission[];
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @Length(8, 128, PASSWORD) password?: string;
}

export class ChangePasswordDto {
  @IsString() @MaxLength(128) currentPassword: string;
  @IsString() @Length(8, 128, PASSWORD) newPassword: string;
}
