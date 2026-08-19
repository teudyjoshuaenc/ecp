import { z } from 'zod';
import { patchSchema } from './patch-schema';

const create = z.object({
  name: z.string(),
  status: z.enum(['DRAFT', 'ACTIVE']).default('DRAFT'),
  amenities: z.array(z.string()).default([]),
  currency: z.string().length(3).default('DOP'),
  note: z.string().optional(),
});

describe('patchSchema', () => {
  it('leaves omitted fields out instead of filling in create defaults', () => {
    // The bug this exists to prevent: `create.partial().parse({})` returns
    // every default, so a PATCH silently rewrites fields nobody sent.
    expect(create.partial().parse({})).toEqual({ status: 'DRAFT', amenities: [], currency: 'DOP' });
    expect(patchSchema(create).parse({})).toEqual({});
  });

  it('passes through the fields that were actually sent', () => {
    expect(patchSchema(create).parse({ name: 'Villa', status: 'ACTIVE' })).toEqual({
      name: 'Villa',
      status: 'ACTIVE',
    });
  });

  it('still validates the values it does receive', () => {
    expect(() => patchSchema(create).parse({ currency: 'DOMINICAN' })).toThrow();
    expect(() => patchSchema(create).parse({ status: 'SOLD' })).toThrow();
  });

  it('keeps already-optional fields optional', () => {
    expect(patchSchema(create).parse({ note: 'hola' })).toEqual({ note: 'hola' });
  });
});
