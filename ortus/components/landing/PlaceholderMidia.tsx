export default function PlaceholderMidia({
  src,
  alt,
  className = '',
  rotulo = 'Imagem',
}: {
  src?: string;
  alt: string;
  className?: string;
  rotulo?: string;
}) {
  if (src) {
    return <img src={src} alt={alt} className={`h-full w-full object-cover ${className}`} />;
  }

  return (
    <div
      className={`flex h-full w-full items-center justify-center bg-neutral-200 text-xs font-medium text-neutral-500 ${className}`}
      aria-hidden={!alt}
    >
      {rotulo}
    </div>
  );
}
