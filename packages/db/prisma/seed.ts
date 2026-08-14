import {
  BookingStatus,
  BookingType,
  LeadSource,
  LeadTopic,
  OwnerType,
  PrismaClient,
  PropertyStatus,
  PropertyType,
  ProviderStatus,
  UserRole,
  VendorRole,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

/** Dates are calendar days pinned to UTC midnight, same as the API does. */
function day(offsetDays: number): Date {
  const d = new Date();
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  utc.setUTCDate(utc.getUTCDate() + offsetDays);
  return utc;
}

async function main() {
  console.log('Seeding…');

  const passwordHash = await bcrypt.hash('changeme123', 10);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@espaciosconpiscina.com' },
    update: {},
    create: {
      email: 'admin@espaciosconpiscina.com',
      name: 'Administrador',
      role: UserRole.SUPER_ADMIN,
      passwordHash,
    },
  });

  await prisma.user.upsert({
    where: { email: 'staff@espaciosconpiscina.com' },
    update: {},
    create: {
      email: 'staff@espaciosconpiscina.com',
      name: 'Asesor de Ventas',
      role: UserRole.STAFF,
      passwordHash,
    },
  });

  const provider = await prisma.provider.upsert({
    where: { whatsappPhone: '18095550101' },
    update: {},
    create: {
      name: 'Villas del Este',
      contactName: 'Ramón Pérez',
      whatsappPhone: '18095550101',
      email: 'ramon@villasdeleste.do',
      status: ProviderStatus.APPROVED,
      commissionPct: '15.00',
      approvedAt: new Date(),
    },
  });

  const properties = [
    {
      slug: 'villa-paraiso',
      name: 'Villa Paraíso',
      type: PropertyType.VILLA,
      description:
        'Villa de 4 habitaciones con piscina privada, jacuzzi y vista al mar. Ideal para grupos familiares.',
      address: 'Carretera Boca Chica km 12',
      city: 'Boca Chica',
      capacity: 16,
      bedrooms: 4,
      bathrooms: 3,
      amenities: ['Piscina privada', 'Jacuzzi', 'WiFi', 'Aire acondicionado', 'BBQ', 'Parqueo'],
      basePrice: '18500.00',
      dayPassPrice: '9500.00',
      cleaningFee: '2500.00',
      refCode: 'REF-VP1',
      ownerType: OwnerType.IN_HOUSE,
    },
    {
      slug: 'finca-la-ceiba',
      name: 'Finca La Ceiba',
      type: PropertyType.FINCA,
      description:
        'Finca de 3 hectáreas con piscina grande, gazebo para eventos y área de juegos. Capacidad para eventos de hasta 120 personas.',
      address: 'Km 8 Autopista Duarte',
      city: 'Santiago',
      capacity: 120,
      bedrooms: 6,
      bathrooms: 5,
      amenities: ['Piscina olímpica', 'Gazebo', 'Cocina industrial', 'Planta eléctrica', 'Seguridad 24h'],
      basePrice: '35000.00',
      dayPassPrice: '22000.00',
      refCode: 'REF-FLC',
      ownerType: OwnerType.IN_HOUSE,
    },
    {
      slug: 'casa-marina',
      name: 'Casa Marina',
      type: PropertyType.CASA,
      description: 'Casa moderna a 5 minutos de la playa, con piscina y terraza techada.',
      address: 'Calle Duarte 45',
      city: 'Juan Dolio',
      capacity: 10,
      bedrooms: 3,
      bathrooms: 2,
      amenities: ['Piscina', 'WiFi', 'Aire acondicionado', 'Terraza'],
      basePrice: '12000.00',
      dayPassPrice: '6500.00',
      refCode: 'REF-CM2',
      ownerType: OwnerType.PROVIDER,
      providerId: provider.id,
    },
  ];

  const created = [];
  for (const p of properties) {
    const property = await prisma.property.upsert({
      where: { slug: p.slug },
      update: {},
      create: { ...p, status: PropertyStatus.ACTIVE },
    });
    created.push(property);

    await prisma.propertyPhoto.createMany({
      data: [0, 1, 2].map((i) => ({
        propertyId: property.id,
        storageKey: `seed/${property.slug}-${i}.jpg`,
        url: `https://picsum.photos/seed/${property.slug}-${i}/1200/800`,
        alt: `${property.name} — foto ${i + 1}`,
        position: i,
      })),
      skipDuplicates: true,
    });
  }

  // A blocked week on the first property, so availability search has something
  // real to exclude.
  for (let i = 5; i < 9; i++) {
    await prisma.calendarDay.upsert({
      where: { propertyId_date: { propertyId: created[0].id, date: day(i) } },
      update: {},
      create: {
        propertyId: created[0].id,
        date: day(i),
        status: 'BLOCKED',
        note: 'Mantenimiento de piscina',
      },
    });
  }

  await prisma.eventPackage.upsert({
    where: { slug: 'todo-incluido-clasico' },
    update: {},
    create: {
      slug: 'todo-incluido-clasico',
      name: 'Todo Incluido Clásico',
      description: 'Local, decoración básica, DJ, buffet y personal de servicio.',
      minGuests: 30,
      maxGuests: 150,
      includes: ['Local por 8 horas', 'Decoración temática', 'DJ', 'Buffet', 'Meseros'],
      tiers: {
        create: [
          { name: 'Hasta 50 invitados', upToGuests: 50, price: '85000.00' },
          { name: 'Hasta 100 invitados', upToGuests: 100, price: '145000.00' },
          { name: 'Hasta 150 invitados', upToGuests: 150, price: '210000.00' },
        ],
      },
    },
  });

  await prisma.buffetPlan.upsert({
    where: { slug: 'buffet-criollo' },
    update: {},
    create: {
      slug: 'buffet-criollo',
      name: 'Buffet Criollo',
      description: 'Menú dominicano completo con acompañantes y postre.',
      menuItems: ['Pollo guisado', 'Cerdo asado', 'Moro de guandules', 'Ensalada verde', 'Postre'],
      pricePerPerson: '850.00',
      minGuests: 20,
    },
  });

  await prisma.buffetPlan.upsert({
    where: { slug: 'buffet-premium' },
    update: {},
    create: {
      slug: 'buffet-premium',
      name: 'Buffet Premium',
      description: 'Carnes premium, mariscos y estación de postres.',
      menuItems: ['Res al vino', 'Camarones al ajillo', 'Risotto', 'Estación de postres'],
      pricePerPerson: '1650.00',
      minGuests: 30,
    },
  });

  await prisma.eventVendor.createMany({
    data: [
      { name: 'DJ Kelvin', role: VendorRole.DJ, phone: '18095551201' },
      { name: 'Decoraciones Bella', role: VendorRole.DECORACION, phone: '18095551202' },
      { name: 'Foto Estudio RD', role: VendorRole.FOTOGRAFIA, phone: '18095551203' },
      { name: 'Alquileres del Caribe', role: VendorRole.RENTAL, phone: '18095551204' },
    ],
    skipDuplicates: true,
  });

  await prisma.chef.createMany({
    data: [
      { name: 'Chef Marisol', specialty: 'Cocina criolla', phone: '18095551301' },
      { name: 'Chef Andrés', specialty: 'Mariscos y parrilla', phone: '18095551302' },
    ],
    skipDuplicates: true,
  });

  // One confirmed booking, so the weekly ops grid is not empty on first run.
  const booking = await prisma.booking.upsert({
    where: { code: 'ECP-SEED01' },
    update: {},
    create: {
      code: 'ECP-SEED01',
      propertyId: created[1].id,
      guestName: 'María Rodríguez',
      guestPhone: '18095559999',
      guestCount: 45,
      type: BookingType.OVERNIGHT,
      status: BookingStatus.CONFIRMED,
      source: LeadSource.WHATSAPP,
      checkIn: day(3),
      checkOut: day(5),
      totalAmount: '70000.00',
      depositAmount: '35000.00',
      depositPaidAt: new Date(),
      ownerUserId: admin.id,
    },
  });

  await prisma.lead.create({
    data: {
      source: LeadSource.WHATSAPP,
      topic: LeadTopic.VILLA_RENTAL,
      contactName: 'José Martínez',
      contactPhone: '18095558888',
      message: 'Interesado en Villa Paraíso para el fin de semana',
      context: { guests: 12, checkIn: '2026-09-04', checkOut: '2026-09-06' },
      propertyId: created[0].id,
    },
  });

  console.log(`Seeded ${created.length} properties, 1 provider, booking ${booking.code}`);
  console.log('Login: admin@espaciosconpiscina.com / changeme123');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
