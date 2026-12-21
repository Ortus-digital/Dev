import './landing.css';
import LandingPagina from '@/components/landing/LandingPagina';

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Ortus',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web, Windows',
  inLanguage: 'pt-BR',
  description:
    'Sistema de gestão para clínicas odontológicas: agenda, prontuário, orçamentos, financeiro e WhatsApp.',
  publisher: { '@type': 'Organization', name: 'Recode Systems Ltda.' },
};

export default function PaginaInicial() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <LandingPagina />
    </>
  );
}
