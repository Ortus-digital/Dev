import type { Metadata, Viewport } from 'next';
import { Inter, Poppins } from 'next/font/google';
import './globals.css';
import AuthGuard from '@/components/AuthGuard';
import { ClinicaProvider } from '@/app/context/ClinicaContext';
import CookieBanner from '@/components/CookieBanner';
import SeloDoAmbiente from '@/components/SeloDoAmbiente';
import { CustomAlertProvider } from '@/components/ui/CustomAlert';
import BentoHoverTooltip from '@/components/bento/BentoHoverTooltip';

const inter = Inter({ subsets: ['latin'] });

// Geométrica arredondada da identidade, usada na landing page.
const poppins = Poppins({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  variable: '--font-poppins',
});

export const metadata: Metadata = {
  title: 'ORTUS — Sistema de Gestão Odontológica',
  description:
    'Agenda, prontuário, orçamentos, financeiro e WhatsApp para clínicas odontológicas. A clínica inteira num só lugar.',
  applicationName: 'Ortus',
  openGraph: {
    title: 'ORTUS — A clínica inteira num só lugar',
    description: 'Agenda, prontuário, orçamentos, financeiro e WhatsApp para clínicas odontológicas.',
    locale: 'pt_BR',
    type: 'website',
    siteName: 'Ortus',
  },
  twitter: {
    card: 'summary',
    title: 'ORTUS — A clínica inteira num só lugar',
    description: 'Agenda, prontuário, orçamentos, financeiro e WhatsApp para clínicas odontológicas.',
  },
  icons: {
    icon: [
      { url: '/favicon-16.png', type: 'image/png', sizes: '16x16' },
      { url: '/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { url: '/favicon.png', type: 'image/png', sizes: '512x512' },
    ],
    apple: '/apple-icon.png',
    shortcut: '/favicon-32.png',
  },
};

export const viewport: Viewport = {
  colorScheme: 'only light',
  themeColor: '#efe6d6',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className="h-full">
      <body className={`${inter.className} ${poppins.variable} h-full min-h-0`}>
        <CustomAlertProvider>
          <ClinicaProvider>
            <AuthGuard>{children}</AuthGuard>
          </ClinicaProvider>
          <CookieBanner />
          <BentoHoverTooltip />
          <SeloDoAmbiente />
        </CustomAlertProvider>
      </body>
    </html>
  );
}