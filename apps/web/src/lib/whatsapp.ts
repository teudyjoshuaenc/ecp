/**
 * Every path on the public site ends in WhatsApp. Deep links carry a prefilled
 * message so the bot lands mid-flow instead of at the generic menu — and the
 * property ref code doubles as per-post attribution.
 */

const PHONE = process.env.NEXT_PUBLIC_WHATSAPP_PHONE ?? '18090000000';

export function whatsappLink(message: string): string {
  return `https://wa.me/${PHONE}?text=${encodeURIComponent(message)}`;
}

export function propertyInquiryLink(property: {
  name: string;
  refCode?: string | null;
}): string {
  const ref = property.refCode ? ` ${property.refCode}` : '';
  return whatsappLink(`Hola, me interesa ${property.name}${ref}. ¿Está disponible?`);
}

export function availabilityInquiryLink(params: {
  propertyName: string;
  refCode?: string | null;
  checkIn: string;
  checkOut: string;
  guests?: number;
}): string {
  const ref = params.refCode ? ` ${params.refCode}` : '';
  const guests = params.guests ? ` para ${params.guests} personas` : '';
  return whatsappLink(
    `Hola, quiero reservar ${params.propertyName}${ref} del ${params.checkIn} al ${params.checkOut}${guests}.`,
  );
}

export const eventInquiryLink = (packageName?: string) =>
  whatsappLink(
    packageName
      ? `Hola, quiero cotizar el paquete de evento "${packageName}".`
      : 'Hola, quiero cotizar un evento todo incluido.',
  );

export const buffetInquiryLink = (planName?: string) =>
  whatsappLink(
    planName ? `Hola, quiero cotizar el buffet "${planName}".` : 'Hola, quiero cotizar un buffet.',
  );

export const providerSignupLink = () =>
  whatsappLink('Hola, tengo una villa/finca y quiero promocionarme con ustedes.');
