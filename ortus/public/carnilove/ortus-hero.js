(function () {
  const peca = (tipo, slot) => {
    if (tipo === "pinca") {
      return `<div class="instrumento pinca ${slot}"><span class="ponta"></span><span class="ponta-b"></span><span class="cabo"></span><span class="cabo-b"></span></div>`;
    }
    if (tipo === "espelho") {
      return `<div class="instrumento espelho ${slot}"><span class="cabeca"></span><span class="cabo"></span></div>`;
    }
    return `<div class="instrumento ${tipo} ${slot}"><span class="ponta"></span><span class="cabo"></span></div>`;
  };

  const lado = (classe) => `
    <div class="ortus-lado ${classe}">
      ${peca("explorador", "i1")}
      ${peca("espelho", "i2")}
      ${peca("sonda", "i3")}
      ${peca("cureta", "i4")}
      ${peca("pinca", "i5")}
    </div>`;

  const fichas = (classe, top) => `
    <div class="bando ${classe}" style="top:${top}">
      <span class="ficha"></span><span class="ficha"></span><span class="ficha"></span><span class="ficha"></span>
    </div>`;

  function montar() {
    const frente = document.querySelector(".foreground-inner");
    const meio = document.querySelector(".midground-inner");
    if (!frente || !meio || frente.querySelector(".ortus-moldura")) return;

    const moldura = document.createElement("div");
    moldura.className = "ortus-moldura";
    moldura.setAttribute("aria-hidden", "true");
    moldura.innerHTML = lado("ortus-esq") + lado("ortus-dir");
    frente.appendChild(moldura);

    const voo = document.createElement("div");
    voo.className = "ortus-voo";
    voo.setAttribute("aria-hidden", "true");
    voo.innerHTML = fichas("", "12%") + fichas("bando-b", "22%") + fichas("bando-c", "17%");
    meio.insertBefore(voo, meio.querySelector("img"));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", montar);
  else montar();
})();
