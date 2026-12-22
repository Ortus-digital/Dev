export default function TituloSecao({
  titulo,
  forte,
  texto,
}: {
  titulo: string;
  forte: string;
  texto: string;
}) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <h2 className="font-poppins text-[1.75rem] font-medium leading-tight tracking-tight text-neutral-900 md:text-5xl">
        {titulo} <span className="font-semibold">{forte}</span>
      </h2>
      <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-neutral-500 md:mt-4 md:text-base">{texto}</p>
    </div>
  );
}
