import { OwnerType, PropertyStatus, PropertyType } from '@prisma/client';
import { z } from 'zod';
import { paginationSchema } from '../../common/dto/pagination';

const money = z
  .union([z.number(), z.string()])
  .transform((v) => String(v))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), 'Expected a positive amount with up to 2 decimals');

export const propertyFiltersSchema = paginationSchema.extend({
  type: z.nativeEnum(PropertyType).optional(),
  status: z.nativeEnum(PropertyStatus).optional(),
  minCapacity: z.coerce.number().int().min(1).optional(),
  city: z.string().min(1).optional(),
  providerId: z.string().uuid().optional(),
});

export const createPropertySchema = z.object({
  slug: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, numbers and hyphens'),
  name: z.string().min(3).max(160),
  type: z.nativeEnum(PropertyType),
  status: z.nativeEnum(PropertyStatus).default(PropertyStatus.DRAFT),
  ownerType: z.nativeEnum(OwnerType).default(OwnerType.IN_HOUSE),
  description: z.string().max(5000).optional(),
  address: z.string().max(300).optional(),
  city: z.string().max(120).optional(),
  capacity: z.number().int().min(1).max(1000),
  bedrooms: z.number().int().min(0).max(100).optional(),
  bathrooms: z.number().int().min(0).max(100).optional(),
  amenities: z.array(z.string().min(1)).default([]),
  basePrice: money,
  dayPassPrice: money.optional(),
  cleaningFee: money.optional(),
  currency: z.string().length(3).default('DOP'),
  providerId: z.string().uuid().optional(),
  refCode: z
    .string()
    .regex(/^[A-Z0-9-]{3,12}$/, 'Ref code must be 3-12 uppercase letters, digits or hyphens')
    .optional(),
  icalImportUrl: z.string().url().optional(),
});

export const updatePropertySchema = createPropertySchema.partial();

export type PropertyFiltersDto = z.infer<typeof propertyFiltersSchema>;
export type CreatePropertyDto = z.infer<typeof createPropertySchema>;
export type UpdatePropertyDto = z.infer<typeof updatePropertySchema>;
