/**
 * Rotinas agendadas e de quanto em quanto tempo cada uma tem que dar sinal de
 * vida. A folga é o maior intervalo entre duas passadas (deploy/publicar.sh, os
 * timers da VM) mais a espera do agendador.
 */
export const ROTINAS = {
  lembretes: { rotulo: 'Lembretes de consulta', toleranciaHoras: 20 },
  assinaturas: { rotulo: 'Assinaturas e cobranças', toleranciaHoras: 20 },
  backup: { rotulo: 'Cópia de segurança', toleranciaHoras: 26 },
  vigia: { rotulo: 'Vigia da operação', toleranciaHoras: 1 },
  rapida: { rotulo: 'Rotina rápida (Google Agenda e aviso do suporte)', toleranciaHoras: 1 },
} as const;

export type NomeRotina = keyof typeof ROTINAS;
