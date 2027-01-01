import { applyDecorators } from '@nestjs/common';
import { Permission, ReferenceType, SaleType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNumber, IsOptional,
  IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

export const CARD = 'Carte';
export const PAYMENT_METHODS = ['Espèces', 'Chèque', 'Virement', CARD];
export const SETTLEMENTS = ['Comptant', 'Versement', 'Crédit'];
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

// --- Modules métier ---------------------------------------------------------
const Text = (max: number, message?: string) => applyDecorators(Trim(), IsString(), MaxLength(max, message ? { message } : undefined));
const Required = (label: string, max = 200) =>
  applyDecorators(Trim(), IsString(), Length(1, max, { message: `${label} : champ obligatoire.` }));
const Money = (label: string) => applyDecorators(
  IsNumber({ maxDecimalPlaces: 2 }, { message: `${label} : montant invalide (2 décimales maximum).` }),
  Min(0, { message: `${label} : le montant ne peut pas être négatif.` }),
  Max(99_999_999_999, { message: `${label} : montant trop élevé.` }),
);
const PositiveMoney = (label: string) => applyDecorators(
  Money(label), Min(0.01, { message: `${label} : le montant doit être supérieur à 0.` }));
const Quantity = (min = 1) => applyDecorators(
  IsInt({ message: 'La quantité doit être un nombre entier.' }),
  Min(min, { message: `La quantité doit être au moins ${min}.` }), Max(1_000_000));
const Day = () => IsDateString({ strict: true }, { message: 'Date invalide.' });
const Items = (type: () => Function, message: string) => applyDecorators(
  IsArray(), ArrayMinSize(1, { message }), ArrayMaxSize(500), ValidateNested({ each: true }), Type(type));

export class ReferenceDto {
  @IsEnum(ReferenceType) type: ReferenceType;
  @Required('Référence', 80) value: string;
}
class ProductFields {
  @Required('Désignation') designation: string;
  @Text(1000) compatibleVehicles: string;
  @Text(100) brand: string;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ReferenceDto) references: ReferenceDto[];
  @Money('Prix de vente') salePrice: number;
  @Text(100) location: string;
}
export class CreateProductDto extends ProductFields {
  @Quantity(0) quantity: number;
  @IsOptional() @Money("Prix d'achat") purchasePrice?: number;
}
export class UpdateProductDto extends ProductFields {
  @IsOptional() @Money("Prix d'achat") purchasePrice?: number;
  /** Peut être négative : ventes enregistrées avant l'arrivage */
  @Quantity(-1_000_000) quantity: number;
  /** Quantité affichée à l'ouverture de la fiche */
  @Quantity(-1_000_000) expected: number;
  @Text(200) reason: string;
  /** Code PIN défini par le propriétaire */
  @IsString() @MaxLength(4) pin: string;
}
export class PurchaseLineDto extends ProductFields {
  /** Ligne déjà enregistrée, lors d'une modification */
  @IsOptional() @IsInt() id?: number;
  @IsOptional() @IsInt() productId?: number;
  @Quantity() quantity: number;
  @Money("Prix d'achat") unitPrice: number;
}
export class UpdatePurchaseDto {
  @Required('Fournisseur') supplier: string;
  @IsOptional() @Text(100) supplierInvoice?: string;
  @Money('Transport') transportTotal: number;
  @IsIn(SETTLEMENTS, { message: 'Choisissez le mode de règlement : Comptant, Versement ou Crédit.' }) settlement: string;
  /** Demandé seulement pour « Versement » */
  @IsOptional() @Money('Montant versé') paid?: number;
  @IsOptional() @Text(500) settlementNote?: string;
  @Items(() => PurchaseLineDto, 'Ajoutez au moins une pièce.') lines: PurchaseLineDto[];
}
export class CreatePurchaseDto extends UpdatePurchaseDto {
  @IsUUID() requestId: string;
}
export class SupplierPaymentDto {
  @IsUUID() requestId: string;
  @PositiveMoney('Règlement') amount: number;
  /** Facture concernée ; absente pour un règlement général */
  @IsOptional() @IsInt() purchaseId?: number;
  @Text(500) observation: string;
}
export class MatchDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(80, { each: true }) references: string[];
}

export class ClientDto {
  @Required('Nom du client') name: string;
  @Text(300) address: string;
  @Text(50) phone: string;
  @Text(1000) observation: string;
}
export class PaymentDto {
  @IsUUID() requestId: string;
  @PositiveMoney('Versement') amount: number;
  /** Facture concernée ; absente pour un versement général */
  @IsOptional() @IsInt() saleId?: number;
  @IsOptional() @IsIn(PAYMENT_METHODS, { message: 'Mode de paiement inconnu.' }) paymentMethod?: string;
  @Text(500) observation: string;
}

export class UpdatePaymentDto {
  @PositiveMoney('Versement') amount: number;
  @IsOptional() @IsIn(PAYMENT_METHODS, { message: 'Mode de paiement inconnu.' }) paymentMethod?: string;
  @Day() date: string;
  @Text(500) observation: string;
}
export class ClientCreditDto {
  @IsUUID() requestId: string;
  @PositiveMoney('Montant du crédit') amount: number;
  @Required('Motif') reason: string;
  @Text(1000) observation: string;
}

export class SaleLineDto {
  /** Ligne déjà enregistrée, lors d'une modification */
  @IsOptional() @IsInt() id?: number;
  @IsInt() productId: number;
  @Quantity() quantity: number;
  @Money('Prix unitaire') unitPrice: number;
}
class SaleFields {
  @IsEnum(SaleType) type: SaleType;
  @IsOptional() @IsInt() clientId?: number;
  @IsOptional() @ValidateNested() @Type(() => ClientDto) client?: ClientDto;
  @IsOptional() @Text(30) vin?: string;
  @Text(1000) observation: string;
  @Money('Remise') discount: number;
  @IsOptional() @Money("Main-d'œuvre") labor?: number;
  @Money('Montant payé') paid: number;
  @IsOptional() @IsIn(PAYMENT_METHODS, { message: 'Mode de paiement inconnu.' }) paymentMethod?: string;
  @IsOptional() @Day() dueDate?: string;
  @Items(() => SaleLineDto, 'Ajoutez au moins une pièce.') lines: SaleLineDto[];
}
export class CreateSaleDto extends SaleFields {
  @IsUUID() requestId: string;
}
export class UpdateSaleDto extends SaleFields {
  @Day() date: string;
}
export class ReturnLineDto {
  @IsInt() saleLineId: number;
  @Quantity() quantity: number;
}
export class CreateReturnDto {
  @Items(() => ReturnLineDto, 'Choisissez au moins une pièce.') lines: ReturnLineDto[];
  @Money('Remboursement') refunded: number;
  @Required('Motif') reason: string;
}

export class OpenDayDto {
  @Day() date: string;
  @Money('Fond de caisse') openingFund: number;
}
export class CloseDayDto {
  @Money('Caisse réelle') countedCash: number;
}
export class CashOutDto {
  @PositiveMoney('Montant') amount: number;
  @Required('Motif') reason: string;
  @Text(500) observation: string;
}
export class SetPinDto {
  @Matches(/^\d{4}$/, { message: 'Le code PIN doit contenir 4 chiffres.' }) pin: string;
  @IsString() @MaxLength(128) password: string;
}
export class PinDto {
  @IsString() @MaxLength(4) pin: string;
}
export class ShopDto {
  @Required('Nom du magasin') name: string;
  @Text(300) address: string;
  @Text(100) phone: string;
  @Text(300) legal: string;
  @Text(300) footer: string;
  @Text(1000) formula: string;
  @Matches(/^(data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+)?$/, { message: 'Logo : image PNG ou JPEG uniquement.' })
  @MaxLength(700_000, { message: 'Logo trop volumineux (500 Ko maximum).' })
  logo: string;
}
export class BackupDirDto {
  @Text(300) dir: string;
}
export class RestoreDto {
  @IsString() @MaxLength(100) file: string;
  @IsString() @MaxLength(128) password: string;
}

// --- Brouillons de commandes : sans lien avec le stock -----------------------
const References = () => applyDecorators(
  IsArray(), ArrayMaxSize(50), IsString({ each: true }), MaxLength(80, { each: true }),
  Transform(({ value }) => (Array.isArray(value)
    ? [...new Set(value.map((v) => (typeof v === 'string' ? v.trim() : v)))].filter((v) => v !== '') : value)));
class OrderFields {
  /** Seulement à la création : évite un doublon si la demande est renvoyée */
  @IsOptional() @IsUUID() requestId?: string;
  @Required('Désignation') designation: string;
  @Text(100) brand: string;
  @References() oem: string[];
  @References() manufacturer: string[];
  @Text(1000) vehicle: string;
  @Quantity() quantity: number;
  @Text(1000) observation: string;
}
export class OrderDraftDto extends OrderFields {
  @IsBoolean() inStock: boolean;
}
export class SpecialOrderDto extends OrderFields {
  @Required('Nom du client') client: string;
}
