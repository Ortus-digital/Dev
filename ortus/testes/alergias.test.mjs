// O leitor de alergias (lib/alertasClinicos) contra milhares de frases montadas por molde, do jeito que se escreve num prontuário.
// Esconder uma alergia de verdade é o erro que não pode acontecer. Mostrar uma frase que só nega é incômodo: a pessoa lê e entende.
// Mudou uma regra do leitor? É aqui que se vê o que ela esconde.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textoDeAlergia } from '@/lib/alertasClinicos.ts';

const lida = (label, texto) => textoDeAlergia({}, [{ data: '2026-12-24', perguntas_snapshot: [{ id: 'q', label, tipo: 'texto' }], respostas: { q: texto } }]) !== null;
/** Cada frase que conta uma alergia aparece; das que só negam, passa no máximo a parte `folga`. */
function conferir(pergunta, contam, negam, folga) {
  assert.deepEqual([...contam].filter((f) => !lida(pergunta, f)), [], 'alergia escondida');
  const aToa = [...negam].filter((f) => lida(pergunta, f));
  assert.ok(aToa.length <= negam.size * folga, `${aToa.length} de ${negam.size} negações viraram alerta: ${aToa.slice(0, 8).join(' | ')}`);
}
const maiuscula = (t) => t[0].toUpperCase() + t.slice(1);

test('em outra pergunta: a alergia contada aparece, e a negada junto com outras coisas não', () => {
  const contam = new Set();
  const NOMES = ['dipirona', 'penicilina', 'AAS', 'látex', 'iodo', 'amoxicilina e sulfa', 'anti-inflamatório', 'anestésico local', 'camarão', 'níquel', 'bissulfito'];
  const COMECO = ['Nega diabetes', 'Nega HAS e DM', 'Sem comorbidades', 'Não tem doenças', 'Nega uso de medicamentos', 'Nenhuma doença', 'Não tenho nada', 'Nega doenças sistêmicas', 'Não possui comorbidades', 'Sem queixas',
    'Dor no 16', 'Asma', 'n tem pressão alta', 'Nega alergia alimentar', 'Não tenho alergia alimentar', 'Sem alergia a alimentos'];
  const CONTA = ['alergia X', 'alergia a X', 'alergia: X', 'alergias: X', 'alergia - X', 'alergia (X)', 'alergia à X', 'alergia ao X', 'alergia de X', 'alergia por X', 'alergia com X', 'alérgica a X', 'alérgico X', 'reação alérgica a X',
    'alergia medicamentosa (X)', 'alergia medicamentosa: X', 'alergia medicamentosa a X', 'tem alergia a X', 'refere alergia X', 'relata alergia a X', 'teve reação alérgica com X', 'mas alergia a X', 'só alergia a X', 'apenas alergia X',
    'X dá alergia', 'com alergia a X', 'X causa alergia', 'por alergia a X'];
  for (const c of COMECO) for (const [i, conta] of CONTA.entries()) for (const liga of [', ', ' e ']) contam.add(c + liga + conta.replace('X', NOMES[(i + c.length) % NOMES.length]));
  const RESSALVA = ['Não posso tomar X, dá alergia', 'Não tomo X por alergia', 'Não uso X, tenho alergia', 'Usar luva sem X por alergia', 'Nega alergias, exceto X', 'Nega alergias exceto X', 'Sem alergias, só X', 'Sem alergias, mas passou mal com X',
    'Nega alergia, passou mal com X', 'Nega alergia, não pode tomar X', 'Não tenho alergia, só a X', 'Não tenho alergia a comida, tenho a X', 'Não tem alergia alimentar, tem a X', 'Nega alergias (exceto X)', 'Nega alergias, choque anafilático com X',
    'Nega alergia, edema de glote com X', 'Nega doenças, X dá reação alérgica', 'Nega alergias, intolerância a X', 'Nega alergias: X', 'Nega alergia porém reagiu a X', 'Nega outras alergias, X', 'Nega outras alergias além de X'];
  for (const r of RESSALVA) for (const nome of NOMES.slice(0, 6)) contam.add(r.replace('X', nome));
  for (const f of ['Nega diabetes, já teve reação alérgica', 'Nega doenças, refere alergia', 'Nega doenças, relata alergia medicamentosa', 'Não tem doença, é alérgica', 'Nenhuma doença, só alergia', 'Sem doenças, rinite alérgica', 'Sem doenças, com alergia',
    'Não tenho pressão alta mas tenho alergia', 'Não tenho diabetes tenho alergia', 'Nega doenças, teve alergia na infância', 'Não fuma, alergia', 'Não come camarão por alergia', 'Nega diabetes, alergia sim', 'Não tem como tomar dipirona, alergia',
    'Luva sem látex (alergia)', 'Não tenho alergia a comida, só remédio', 'Não tenho alergia alimentar, remédio tenho', 'Nega alergias, dipirona dá coceira', 'Paciente nega, mãe relata alergia', 'Nega febre, dor e alergia forte a penicilina',
    'Não lembro qual remédio deu alergia', 'Não toma AAS, alergia']) contam.add(f);
  // Uma ressalva ou outro verbo no meio da lista: o que vem depois a pessoa tem.
  for (const c of ['Nega comorbidades', 'Não tenho nada', 'Não tenho diabetes', 'Sem comorbidades']) for (const r of ['exceto', 'além de', 'apenas', 'somente', 'fora', 'porém', 'embora tenha', 'sofro de', 'trata', 'faz tratamento de', 'portador de', 'já teve']) {
    for (const dela of ['alergia', 'alergias', 'alergia medicamentosa']) contam.add(`${c}, ${r} asma e ${dela}`);
  }
  // O remédio contado depois do "não", com o verbo que for.
  for (const n of ['Nega alergias', 'Nega alergia alimentar', 'Não tenho alergia', 'Sem alergias']) for (const r of ['refere a X', 'medicamentosa: X', 'inchou o rosto com X', 'desmaiou com X', 'hipersensibilidade a X', 'X me dá falta de ar', 'X deixa vermelha',
    'não usar X', 'não toma X', 'tomou X e inchou', 'quando toma X incha a boca', 'toma losartana e inchou com X', 'X']) for (const nome of NOMES) contam.add(`${n}, ${r.replace('X', nome)}`);
  for (const f of ['Nega alergia alimentar, refere a corante', 'Nega alergias, inchou o rosto com própolis', 'Nega alergias, hipersensibilidade a corante', 'Nega alergias, contraindicado Buscopan', 'Nega alergias, a não ser corante', 'Nega outras doenças, asma e alergia', 'Não tem nada, rinite e alergia']) contam.add(f);

  const negam = new Set();
  const ANTES = ['Dor no 16', 'Dor ao mastigar', 'Quer clareamento', 'Hipertensão controlada', 'Tem asma', 'Tenho pressão alta', 'Diabético tipo 2', 'Usa losartana', 'Fez canal em 2020',
    'Sensibilidade ao mastigar', 'Rosto inchado com dor', 'Não toma remédio', 'Usa losartana e AAS', 'Toma losartana, AAS e metformina', 'Dor que não passa com dipirona', 'Cefaleia frequente'];
  const NEGA = ['sem alergias', 'nega alergias', 'nega alergia', 'não tem alergia', 'não tenho alergia', 'não possui alergias', 'nenhuma alergia', 'nunca teve alergia', 'n tem alergia', 'sem alergias conhecidas', 'nega alergia medicamentosa', 'sem alergia a remédio'];
  for (const a of ANTES) for (const n of NEGA) for (const f of [`${a}, ${n}`, `${a} e ${n}`, `${maiuscula(n)}, ${a.toLowerCase()}`]) negam.add(f);
  const COISAS = ['diabetes', 'hipertensão', 'HAS', 'comorbidades', 'doenças sistêmicas', 'cirurgias prévias', 'uso de medicamentos', 'pressão alta'];
  for (const quem of ['Nega', 'Paciente nega', 'Não tem', 'Não possui', 'Não tenho', 'Mãe nega', 'n tem']) for (const c of COISAS) for (const dela of ['alergias', 'alergia']) {
    for (const liga of [' e ', ', ', ' nem ', ' ou ']) { negam.add(`${quem} ${c}${liga}${dela}`); negam.add(`${quem} ${dela}${liga}${c}`); }
    negam.add(`${quem} ${c}, ${dela} e cirurgias`); negam.add(`${quem} febre, ${c}, ${dela} e tabagismo`);
  }
  for (const nome of ['Queixa principal', 'Possui alguma doença sistêmica?']) conferir(nome, contam, negam, 0.02);
});

test('na pergunta de alergia: quem nega um assunto e afirma o outro tem alergia', () => {
  const contam = new Set();
  const negam = new Set();
  for (const [a, b] of [['medicamento', 'alimento'], ['medicamentos', 'alimentos'], ['remédio', 'alimento'], ['alimento', 'remédio'], ['alimentos', 'medicamentos']]) {
    for (const nao of ['Não', 'n', 'Nao']) for (const tem of ['tenho', 'tem', 'possui']) {
      const n = nao.toLowerCase();
      for (const liga of [' nem a ', ' e nem a ', ' ou ', ' e ', ' nem ', ', ']) negam.add(`${nao} ${tem} alergia a ${a}${liga}${b}`);
      for (const f of [`${nao} ${tem} alergia a ${a}, ${n} ${tem} alergia a ${b}`, `${nao} ${tem} alergia nem a ${a} nem a ${b}`, `Alergia a ${a} ${n} ${tem}, a ${b} ${n} ${tem}`, `Alergia a ${a} ou ${b}, ${n} ${tem}`]) negam.add(f);
      for (const f of [`${nao} ${tem} alergia a ${a}, ${tem} a ${b}`, `${tem} alergia a ${a}, ${n} a ${b}`, `${tem} alergia a ${a} e ${n} a ${b}`, `A ${a} ${tem}, a ${b} ${n}`, `A ${a} ${n} ${tem}, a ${b} ${tem}`, `${tem} alergia a ${a}. A ${b} ${n} ${tem}`]) contam.add(f);
    }
    for (const nega of ['Nega', 'Sem', 'Nenhuma']) for (const liga of [' ou ', ' e ', ', ']) negam.add(`${nega} alergia a ${a}${liga}${b}`);
    for (const sep of [':', ' -', ',', '']) for (const f of [`Alergia a ${a}${sep} não. Alergia a ${b}${sep} não`, `${maiuscula(a)}${sep} não, ${b}${sep} não`, `Alergia a ${a} e ${b}${sep} não`, `Alergias. ${maiuscula(a)}${sep} não. ${maiuscula(b)}${sep} não`]) negam.add(f);
    for (const quem of ['Alergia', 'Tenho alergia', 'Alérgico', 'Relatou alergia', 'Teve reação']) for (const mas of [' e não a ', ' não a ', ', não a ', '. Não a ', ' e nada de ', ', nada de ', ' e nenhuma a ']) contam.add(`${quem} a ${a}${mas}${b}`);
    for (const f of [`Não a ${a}, alergia a ${b}`, `${maiuscula(a)} não, alergia a ${b}`, `${maiuscula(a)} não, ${b} tenho`, `${maiuscula(a)}, ${b} não`, `A ${a}. A ${b} não`, `Alergia a ${a}. ${maiuscula(b)} não`]) contam.add(f);
  }
  // Sem repetir a palavra que a pergunta já traz.
  for (const f of ['Já teve, hoje não', 'Já tive a remédio, agora não', 'Não tenho, já tive', 'Já tive. Hoje não']) contam.add(f);
  for (const [a, b] of [['medicamentosa', 'alimentar'], ['alimentar', 'medicamentosa']]) {
    for (const nega of ['Nega alergia', 'Sem alergia', 'Não tem alergia', 'Nenhuma alergia', 'n tem alergia', 'Paciente não tem alergia', 'Não apresenta alergia']) for (const liga of [' e ', ' ou ', ' nem ', ', ']) negam.add(`${nega} ${a}${liga}${b}`);
    for (const quem of ['Alergia', 'Tem alergia', 'Refere alergia', 'Paciente com alergia', 'Reação']) for (const mas of [' e não ', ', não ', '. Não ', ' e nega ', ', nega ', ' e nega alergia ', ', sem alergia ', '. Sem alergia ']) contam.add(`${quem} ${a}${mas}${b}`);
  }
  conferir('Possui alguma alergia?', contam, negam, 0.02);
});
