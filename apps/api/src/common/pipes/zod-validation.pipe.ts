import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import type { ZodSchema } from 'zod';
import { ApiError } from '../errors';

/**
 * Validate at the edge, before anything touches the DB. A large share of this
 * system's input is text parsed out of WhatsApp messages — the messiest source
 * we have — so nothing gets past the boundary unparsed.
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodSchema) {}

  transform(value: unknown, _metadata: ArgumentMetadata) {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const first = result.error.issues[0];
      throw ApiError.validation(
        first?.message ?? 'Validation failed',
        first?.path.join('.'),
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}

export const zodPipe = (schema: ZodSchema) => new ZodValidationPipe(schema);
