/**
 * O formato da anamnese (modelo, pergunta, resposta) e os modelos que vêm com o Ortus. Sem banco e sem
 * navegador: as telas usam por lib/anamnese.ts, e a API confere por aqui o que chega pelo link do paciente.
 */

export type TipoPergunta = "texto" | "sim_nao" | "sim_nao_texto" | "multipla";

export interface RespostaSimNaoTexto {
  sim_nao: string;
  texto: string;
}

export type RespostaAnamnese = string | RespostaSimNaoTexto;

export interface PerguntaAnamnese {
  id: string;
  label: string;
  tipo: TipoPergunta;
  opcoes?: string[];
}

export function respostaInicial(tipo: TipoPergunta): RespostaAnamnese {
  return tipo === "sim_nao_texto" ? { sim_nao: "", texto: "" } : "";
}

export function formatarRespostaAnamnese(resposta: RespostaAnamnese | undefined | null): string {
  if (!resposta) return "___________";
  if (typeof resposta === "object") {
    const base = resposta.sim_nao || "___";
    return resposta.texto ? `${base} — ${resposta.texto}` : base;
  }
  return resposta || "___________";
}

export interface ModeloAnamnese {
  id: string;
  nome: string;
  descricao?: string;
  perguntas: PerguntaAnamnese[];
  padrao?: boolean;
}

export const MODELOS_PADRAO: ModeloAnamnese[] = [
  {
    id: "geral",
    nome: "Anamnese Odontológica Geral",
    descricao: "Modelo padrão para primeira consulta.",
    padrao: true,
    perguntas: [
      { id: "q1", label: "Queixa principal", tipo: "texto" },
      { id: "q2", label: "Possui alguma doença sistêmica? (diabetes, hipertensão etc.)", tipo: "sim_nao_texto" },
      { id: "q3", label: "Faz uso contínuo de medicamentos? Quais?", tipo: "sim_nao_texto" },
      { id: "q4", label: "Possui alergia a algum medicamento?", tipo: "sim_nao_texto" },
      { id: "q5", label: "Está gestante?", tipo: "sim_nao" },
      { id: "q6", label: "Fuma?", tipo: "sim_nao" },
      { id: "q7", label: "Faz uso de bebida alcoólica?", tipo: "sim_nao" },
      { id: "q8", label: "Já teve alguma reação a anestésico?", tipo: "sim_nao" },
      { id: "q9", label: "Pressão arterial atual", tipo: "texto" },
      { id: "q10", label: "Histórico de tratamentos odontológicos anteriores", tipo: "texto" }
    ]
  },
  {
    id: "pediatrica",
    nome: "Anamnese Pediátrica",
    descricao: "Modelo para crianças até 12 anos.",
    padrao: true,
    perguntas: [
      { id: "q1", label: "Idade da primeira visita ao dentista", tipo: "texto" },
      { id: "q2", label: "Possui hábitos (chupar dedo, mamadeira, chupeta)?", tipo: "texto" },
      { id: "q3", label: "Qual a frequência de escovação diária?", tipo: "texto" },
      { id: "q4", label: "Faz uso de flúor?", tipo: "sim_nao" },
      { id: "q5", label: "Já teve cárie?", tipo: "sim_nao" },
      { id: "q6", label: "Possui alguma alergia?", tipo: "texto" },
      { id: "q7", label: "Acompanhamento médico atual", tipo: "texto" },
      { id: "q8", label: "Comportamento da criança", tipo: "multipla", opcoes: ["Tranquilo", "Ansioso", "Agitado", "Cooperativo"] }
    ]
  },
  {
    id: "ortodontica",
    nome: "Anamnese Ortodôntica",
    descricao: "Avaliação para tratamento ortodôntico.",
    padrao: true,
    perguntas: [
      { id: "q1", label: "Já fez tratamento ortodôntico antes?", tipo: "sim_nao" },
      { id: "q2", label: "Tem dificuldade para mastigar?", tipo: "sim_nao" },
      { id: "q3", label: "Sente dor na ATM?", tipo: "sim_nao" },
      { id: "q4", label: "Tem hábito de ranger os dentes (bruxismo)?", tipo: "sim_nao" },
      { id: "q5", label: "Respira pela boca?", tipo: "sim_nao" },
      { id: "q6", label: "Possui histórico familiar de problemas ortodônticos?", tipo: "texto" },
      { id: "q7", label: "Objetivo principal do tratamento", tipo: "texto" }
    ]
  }
];
