// Especialidades, procedimentos e o que se escreve no prontuário sobre cada um.

/** nome, especialidade, valor, custo, minutos, código TUSS, aceita faces. */
export const PROCEDIMENTOS = [
  ['Avaliação', 'Clínica geral', 0, 10, 30, '81000030', false],
  ['Consulta de urgência', 'Clínica geral', 180, 20, 30, '81000049', false],
  ['Retorno', 'Clínica geral', 0, 5, 30, '81000057', false],
  ['Limpeza', 'Prevenção', 180, 25, 40, '84000090', false],
  ['Aplicação de flúor', 'Prevenção', 90, 12, 30, '84000074', false],
  ['Raspagem supragengival', 'Periodontia', 220, 30, 50, '85300047', false],
  ['Raspagem subgengival por quadrante', 'Periodontia', 320, 40, 60, '85300039', false],
  ['Gengivoplastia', 'Periodontia', 780, 120, 60, '82000921', false],
  ['Restauração em resina', 'Dentística', 260, 45, 50, '85100196', true],
  ['Restauração em resina 2 faces', 'Dentística', 340, 60, 60, '85100200', true],
  ['Faceta em resina', 'Dentística', 650, 110, 90, '85100218', true],
  ['Clareamento', 'Dentística', 900, 160, 60, '85100064', false],
  ['Lente de contato dental', 'Prótese', 1800, 620, 90, '85400211', false],
  ['Tratamento de canal', 'Endodontia', 1200, 180, 90, '85200166', false],
  ['Canal molar', 'Endodontia', 1650, 240, 90, '85200158', false],
  ['Retratamento de canal', 'Endodontia', 1900, 260, 90, '85200115', false],
  ['Extração simples', 'Cirurgia', 280, 50, 40, '82000875', false],
  ['Extração de siso', 'Cirurgia', 850, 140, 60, '82001286', false],
  ['Frenectomia', 'Cirurgia', 520, 80, 40, '82000883', false],
  ['Implante unitário', 'Implantodontia', 2900, 980, 90, '82001308', false],
  ['Enxerto ósseo', 'Implantodontia', 1700, 540, 90, '82000360', false],
  ['Protocolo sobre implantes', 'Implantodontia', 16500, 6200, 120, '85500062', false],
  ['Coroa de porcelana', 'Prótese', 1750, 560, 60, '85400084', false],
  ['Coroa sobre implante', 'Prótese', 2100, 690, 60, '85400092', false],
  ['Prótese parcial removível', 'Prótese', 1900, 640, 60, '85400386', false],
  ['Prótese total', 'Prótese', 2400, 760, 60, '85400459', false],
  ['Placa de bruxismo', 'Prótese', 780, 210, 40, '85400360', false],
  ['Instalação de aparelho metálico', 'Ortodontia', 950, 280, 90, '86000098', false],
  ['Instalação de aparelho estético', 'Ortodontia', 1650, 520, 90, '86000101', false],
  ['Manutenção de aparelho', 'Ortodontia', 160, 18, 30, '86000357', false],
  ['Alinhadores invisíveis', 'Ortodontia', 8900, 4100, 60, '86000365', false],
  ['Contenção ortodôntica', 'Ortodontia', 420, 95, 40, '86000543', false],
  ['Selante', 'Odontopediatria', 120, 15, 30, '84000201', true],
  ['Restauração em dente de leite', 'Odontopediatria', 210, 35, 40, '83000135', true],
  ['Pulpotomia', 'Odontopediatria', 380, 60, 50, '83000089', false],
  ['Toxina botulínica', 'Harmonização orofacial', 1200, 420, 50, null, false],
  ['Preenchimento labial', 'Harmonização orofacial', 1400, 560, 60, null, false],
  ['Preenchimento facial', 'Harmonização orofacial', 1500, 610, 60, null, false],
  ['Bioestimulador de colágeno', 'Harmonização orofacial', 2200, 980, 60, null, false],
  ['Fios de PDO', 'Harmonização orofacial', 1900, 720, 60, null, false],
  ['Radiografia periapical', 'Radiologia', 45, 8, 15, '81000421', false],
  ['Documentação ortodôntica', 'Radiologia', 320, 140, 30, '81000308', false],
].map(([nome, especialidade, valor, custo, minutos, tuss, faces]) => ({ nome, especialidade, valor, custo, minutos, tuss, faces }));

export const ESPECIALIDADES = [...new Set(PROCEDIMENTOS.map((p) => p.especialidade))];
export const procedimento = (nome) => { const p = PROCEDIMENTOS.find((x) => x.nome === nome); if (!p) throw new Error(`sem procedimento ${nome}`); return p; };

/** nome, tipo, fração do preço particular. */
export const PLANOS = [['Convênio Sorrir', 'convenio', 0.55], ['Dental Uno', 'convenio', 0.6], ['Bem Dente Saúde', 'convenio', 0.5], ['Odonto Empresa Mais', 'convenio', 0.65]];

/** Quantas sessões e com que intervalo (dias). Sem linha aqui é uma sessão só. */
export const SESSOES = {
  'Tratamento de canal': [2, 10], 'Canal molar': [3, 9], 'Retratamento de canal': [3, 10], 'Coroa de porcelana': [3, 12], 'Coroa sobre implante': [3, 14], 'Prótese parcial removível': [3, 12],
  'Prótese total': [4, 10], 'Lente de contato dental': [2, 14], 'Protocolo sobre implantes': [4, 20], 'Implante unitário': [2, 15], Clareamento: [3, 7], 'Alinhadores invisíveis': [6, 35], 'Placa de bruxismo': [2, 10],
};

/** O que o dentista escreve. {d} é o dente; {n} de {t}, a sessão. */
export const EVOLUCAO = {
  Avaliação: ['Paciente comparece para primeira avaliação. Exame clínico e fotográfico realizados. Explicado o plano de tratamento e entregue o orçamento.', 'Avaliação inicial. Refere sensibilidade ao frio. Solicitada radiografia panorâmica. Orientada a higiene.', 'Avaliação de rotina. Sem dor. Observado acúmulo de placa na região posterior. Proposto plano de tratamento.'],
  'Consulta de urgência': ['Atendimento de urgência por dor espontânea no {d}. Abertura, curativo de demora e ajuste oclusal. Prescrito analgésico. Retorno para continuar.', 'Paciente com fratura no {d}. Regularizada a borda e feita restauração provisória. Sem dor ao sair.'],
  Retorno: ['Retorno de controle. Cicatrização dentro do esperado, sem queixas.', 'Reavaliação. Paciente satisfeito com o resultado. Mantidas as orientações.'],
  Limpeza: ['Profilaxia com jato de bicarbonato e pasta. Raspagem de cálculo na região dos incisivos inferiores. Orientado uso de fio dental.', 'Limpeza e polimento coronário. Aplicado flúor tópico. Retorno em 6 meses.'],
  'Aplicação de flúor': ['Aplicação tópica de flúor neutro por 4 minutos. Orientado não comer nem beber por 30 minutos.'],
  'Raspagem supragengival': ['Raspagem supragengival das duas arcadas com ultrassom. Sangramento leve à sondagem. Prescrito bochecho por 7 dias.'],
  'Raspagem subgengival por quadrante': ['Raspagem e alisamento radicular sob anestesia, um quadrante. Bolsas de 5 mm na região do {d}. Agendado o próximo quadrante.'],
  Gengivoplastia: ['Gengivoplastia na região anterior superior sob anestesia infiltrativa. Hemostasia obtida. Orientações por escrito.'],
  'Restauração em resina': ['Remoção de tecido cariado no {d} sob anestesia e isolamento relativo. Restauração em resina composta A2. Ajuste oclusal e polimento.', 'Restauração em resina no {d}. Sem intercorrências. Orientado sobre sensibilidade nas primeiras 48 horas.'],
  'Restauração em resina 2 faces': ['Restauração de duas faces no {d} em resina composta, com matriz e cunha. Ponto de contato conferido com fio dental.'],
  'Faceta em resina': ['Faceta direta em resina no {d}, cor A1. Acabamento e polimento. Paciente aprovou a forma no espelho.'],
  Clareamento: ['Sessão {n} de {t} de clareamento em consultório com peróxido de hidrogênio a 35%. Sensibilidade leve relatada.', 'Clareamento, sessão {n} de {t}. Cor inicial A3; registro fotográfico feito.'],
  'Lente de contato dental': ['Sessão {n} de {t}: {etapa} das lentes. Paciente aprovou cor e forma.'],
  'Tratamento de canal': ['Sessão {n} de {t} no {d}. {etapa}. Paciente sem dor.'],
  'Canal molar': ['Endodontia do {d}, sessão {n} de {t}. {etapa}. Curativo com hidróxido de cálcio.'],
  'Retratamento de canal': ['Retratamento do {d}, sessão {n} de {t}. {etapa}.'],
  'Extração simples': ['Exodontia do {d} sob anestesia local. Sutura com fio de seda 4-0. Orientações pós-operatórias por escrito. Retorno em 7 dias.'],
  'Extração de siso': ['Exodontia do {d} semi-incluso. Osteotomia e odontossecção. Sutura. Prescritos anti-inflamatório e analgésico. Atestado de 2 dias.'],
  Frenectomia: ['Frenectomia labial sob anestesia infiltrativa. Sem sangramento ao final. Retorno em 7 dias.'],
  'Implante unitário': ['Sessão {n} de {t}: {etapa} na região do {d}. Sem intercorrências.'],
  'Enxerto ósseo': ['Enxerto com biomaterial e membrana na região do {d}. Sutura sem tensão. Retorno em 10 dias.'],
  'Protocolo sobre implantes': ['Protocolo, sessão {n} de {t}: {etapa}. Conferidos oclusão e suporte labial.'],
  'Coroa de porcelana': ['Coroa do {d}, sessão {n} de {t}: {etapa}.'],
  'Coroa sobre implante': ['Coroa sobre implante no {d}, sessão {n} de {t}: {etapa}. Torque conferido.'],
  'Prótese parcial removível': ['PPR, sessão {n} de {t}: {etapa}.'],
  'Prótese total': ['Prótese total, sessão {n} de {t}: {etapa}.'],
  'Placa de bruxismo': ['Placa de bruxismo, sessão {n} de {t}: {etapa}. Orientado o uso noturno.'],
  'Instalação de aparelho metálico': ['Colagem dos braquetes nas duas arcadas. Fio 0.12 NiTi. Entregues o kit de higiene e as orientações.'],
  'Instalação de aparelho estético': ['Colagem de braquetes estéticos na arcada superior e metálicos na inferior. Fio 0.12 NiTi.'],
  'Manutenção de aparelho': ['Manutenção mensal. Troca de ligaduras e do fio. Higiene regular.', 'Manutenção ortodôntica. Fio 0.16 superior e inferior. Reforçada a escovação ao redor dos braquetes.', 'Manutenção. Recolado o braquete do {d}. Iniciado o uso de elástico intermaxilar.'],
  'Alinhadores invisíveis': ['Entrega dos alinhadores, etapa {n} de {t}. Adaptação boa. Orientado uso por 22 horas ao dia.'],
  'Contenção ortodôntica': ['Instalada a contenção fixa inferior e entregue a móvel superior. Orientado o uso.'],
  Selante: ['Aplicação de selante no {d}. Criança colaborativa.'],
  'Restauração em dente de leite': ['Restauração no {d} com ionômero de vidro. Técnica falar-mostrar-fazer. Criança tranquila.'],
  Pulpotomia: ['Pulpotomia no {d} sob anestesia. Restauração provisória. Mãe orientada sobre sinais de dor.'],
  'Toxina botulínica': ['Aplicação de toxina botulínica conforme o mapa. Sem intercorrências. Orientado não deitar por 4 horas. Reavaliação em 15 dias.'],
  'Preenchimento labial': ['Preenchimento labial com ácido hialurônico, 1 mL, por microcânula. Simetria conferida. Gelo por 10 minutos.'],
  'Preenchimento facial': ['Preenchimento malar e de sulco nasogeniano com ácido hialurônico. Paciente satisfeita.'],
  'Bioestimulador de colágeno': ['Bioestimulador em leque, terço médio e inferior. Massagem local. Orientada a regra 5-5-5.'],
  'Fios de PDO': ['Fios de PDO no terço inferior, dois por lado. Edema leve, esperado.'],
  'Radiografia periapical': ['Radiografia periapical do {d}. Imagem anexada aos documentos.'],
  'Documentação ortodôntica': ['Documentação ortodôntica solicitada: panorâmica, telerradiografia, fotos e modelos.'],
};
export const ETAPAS = {
  'Tratamento de canal': ['Abertura e odontometria', 'Obturação dos condutos'], 'Canal molar': ['Abertura e localização dos canais', 'Instrumentação', 'Obturação dos condutos'], 'Retratamento de canal': ['Remoção do material antigo', 'Instrumentação', 'Obturação'],
  'Coroa de porcelana': ['preparo e provisório', 'moldagem e prova', 'cimentação'], 'Coroa sobre implante': ['moldagem de transferência', 'prova da peça', 'instalação'], 'Lente de contato dental': ['preparo e moldagem', 'cimentação'],
  'Prótese parcial removível': ['moldagem', 'prova dos dentes', 'instalação e ajuste'], 'Prótese total': ['moldagem', 'registro em cera', 'prova dos dentes', 'instalação'], 'Protocolo sobre implantes': ['moldagem', 'prova da barra', 'prova dos dentes', 'instalação'],
  'Implante unitário': ['instalação do implante', 'reabertura e cicatrizador'], 'Placa de bruxismo': ['moldagem', 'entrega e ajuste'],
};

/** Quem vira pedido no laboratório: categoria, tipo e custo. */
export const PROTESES = {
  'Coroa de porcelana': ['Fixa', 'Coroa sobre dente'], 'Coroa sobre implante': ['Fixa', 'Coroa sobre implante'], 'Protocolo sobre implantes': ['Fixa', 'Protocolo'], 'Prótese parcial removível': ['Removível', 'PPR (Com grampo)'], 'Prótese total': ['Removível', 'PT'], 'Lente de contato dental': ['Fixa', 'Fixa adesiva'],
};
export const PROVAS = { 'PPR (Com grampo)': ['Prova do Grampo', 'Prova do Dente'], PT: ['Prova dos Dentes', 'Prova da Barra/Estrutura'], Protocolo: ['Prova dos Dentes', 'Prova da Barra/Estrutura'] };

/** Pontos dos protocolos de harmonização, como a tela marca (app/pacientes/[id]/page.tsx). */
export const HOF = {
  'Toxina botulínica': { unidade: 'U', produto: ['Botox', 'Dysport', 'Xeomin'], pontos: [[50, 24, 'toxina', 'Frontal (região central)', '6'], [38, 26, 'toxina', 'Frontal (lateral esquerda)', '4'], [62, 26, 'toxina', 'Frontal (lateral direita)', '4'], [50, 39, 'toxina', 'Glabela (prócero)', '6'], [44, 37, 'toxina', 'Glabela (corrugador E)', '6'], [56, 37, 'toxina', 'Glabela (corrugador D)', '6'], [24, 44, 'toxina', 'Periorbital esquerdo (pés de galinha)', '8'], [76, 44, 'toxina', 'Periorbital direito (pés de galinha)', '8']] },
  'Preenchimento labial': { unidade: 'mL', produto: ['Juvederm Volift', 'Restylane Kysse'], pontos: [[46, 67.5, 'labial', 'Lábio superior (arco do cupido E)', '0.3'], [54, 67.5, 'labial', 'Lábio superior (arco do cupido D)', '0.3'], [50, 71.5, 'labial', 'Lábio inferior (corpo central)', '0.4']] },
  'Preenchimento facial': { unidade: 'mL', produto: ['Juvederm Voluma', 'Rennova Ultra Deep'], pontos: [[30, 51, 'preenchimento', 'Malar esquerdo (ponto de luz)', '0.5'], [70, 51, 'preenchimento', 'Malar direito (ponto de luz)', '0.5'], [41, 63, 'preenchimento', 'Sulco nasolabial esquerdo', '0.5'], [59, 63, 'preenchimento', 'Sulco nasolabial direito', '0.5']] },
  'Bioestimulador de colágeno': { unidade: 'mL', produto: ['Sculptra', 'Radiesse'], pontos: [[18, 34, 'bioestimulador', 'Região temporal esquerda', '1'], [82, 34, 'bioestimulador', 'Região temporal direita', '1'], [26, 74, 'bioestimulador', 'Mandibular esquerdo', '1'], [74, 74, 'bioestimulador', 'Mandibular direito', '1']] },
  'Fios de PDO': { unidade: 'un', produto: ['I-Thread', 'Mint Lift'], pontos: [[28, 63, 'fios', 'Fio sustentação malar/jowl E', '3'], [72, 63, 'fios', 'Fio sustentação malar/jowl D', '3'], [26, 73, 'fios', 'Fio contorno mandibular E', '2'], [74, 73, 'fios', 'Fio contorno mandibular D', '2']] },
};
