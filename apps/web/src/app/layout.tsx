import type { Metadata } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({ variable: '--font-geist-sans', subsets: ['latin'] });
const geistMono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] });

export const metadata: Metadata = {
  title: {
    default: 'Espacios Con Piscina — Villas, fincas y eventos en República Dominicana',
    template: '%s | Espacios Con Piscina',
  },
  description:
    'Renta villas y fincas con piscina, organiza eventos todo incluido y cotiza buffets. Reserva por WhatsApp.',
  openGraph: {
    type: 'website',
    locale: 'es_DO',
    siteName: 'Espacios Con Piscina',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body className={`${geistSans.variable} ${geistMono.variable}`}>{children}</body>
    </html>
  );
}
