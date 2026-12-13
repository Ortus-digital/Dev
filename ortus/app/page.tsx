// A página inicial é o espelho da Carnilove, isolado num iframe para o CSS
// e o JS deles não vazarem para o restante do Ortus.
export default function PaginaInicial() {
  return (
    <iframe
      title="Carnilove"
      src="/carnilove/index.html"
      className="fixed inset-0 h-dvh w-full border-0 bg-[#efe6d6]"
    />
  );
}
