import { z } from 'zod';

/**
 * Turns a create schema into a safe PATCH schema.
 *
 * `.partial()` on its own is not enough: Zod keeps `.default()` inside the
 * optional wrapper, so `schema.parse({})` still yields every default. Used as a
 * PATCH body that means a field the caller never mentioned gets rewritten to
 * its create-time default — a one-line update unpublishes a property, empties
 * its amenities, or re-activates a retired package.
 *
 * Defaults describe what a *new* record starts as. An update must leave absent
 * fields absent.
 */
export function patchSchema<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [key, stripDefault(field)]),
  );

  return z.object(shape).partial();
}

function stripDefault(field: unknown): z.ZodTypeAny {
  const candidate = field as z.ZodTypeAny & {
    removeDefault?: () => z.ZodTypeAny;
    def?: { innerType?: z.ZodTypeAny };
  };

  if (typeof candidate.removeDefault === 'function') return candidate.removeDefault();
  if (field instanceof z.ZodDefault && candidate.def?.innerType) return candidate.def.innerType;

  return candidate;
}
