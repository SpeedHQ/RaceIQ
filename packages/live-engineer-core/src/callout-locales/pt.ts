import { capitalize, fillPart, gapLine, joinWords, present, sectorClearLine, spokenLapTime, uncapitalize } from "./shared";
import type { CalloutLocale } from "./types";

const ONES = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "catorze", "quinze", "dezasseis", "dezassete", "dezoito", "dezanove"] as const;
const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"] as const;
const HUNDREDS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"] as const;
const DIGITS = ONES.slice(0, 10);

function words(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 999) return "";
  if (value < 20) return ONES[value]!;
  if (value < 100) return value % 10 ? `${TENS[Math.floor(value / 10)]} e ${ONES[value % 10]}` : TENS[value / 10]!;
  if (value === 100) return "cem";
  const remainder = value % 100;
  return `${HUNDREDS[Math.floor(value / 100)]}${remainder ? ` e ${words(remainder)}` : ""}`;
}
const feminine = (spoken: string): string => spoken.replace(/\bum$/, "uma").replace(/\bdois\b/g, "duas").replace(/entos\b/g, "entas");
const minutes = (count: number): string => count === 1 ? "um minuto" : `${words(count)} minutos`;
const seconds = (count: number): string => count === 1 ? "um segundo" : `${words(count)} segundos`;
const lapWords = { words, minutes, digits: DIGITS, point: "vírgula", flat: "certos" };
const rhythm = (scope: "class" | "overall"): string => `ritmo ${scope === "class" ? "da classe" : "geral"}`;

const COUNT_WORDS = ["zero", "uma", "duas", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "catorze", "quinze", "dezasseis", "dezassete", "dezoito", "dezanove", "vinte"];
const word = (count: number): string => COUNT_WORDS[count] ?? String(count);

export const pt: CalloutLocale = {
  integerWords: words,
  digitWords: DIGITS,
  scopeTitle: { class: "Classe", overall: "Geral" },
  delta: {
    underTenth: "menos de uma décima",
    oneTenth: "uma décima",
    half: "meio segundo",
    tenths: (count) => `${feminine(ONES[count]!)} décimas`,
    oneSecond: "um segundo",
    seconds: (whole, fraction) => fraction ? `${words(whole)} vírgula ${DIGITS[fraction]} segundos` : `${words(whole)} segundos`,
    fallback: (seconds) => `${seconds} segundos`,
  },
  laps: { lessThanOne: "menos de uma volta", about: (count) => count === 1 ? "cerca de uma volta" : `cerca de ${feminine(words(count))} voltas` },
  gapTime: (m, s) => s === 0 ? minutes(m) : `${minutes(m)} ${seconds(s)}`,
  lapTime: {
    spoken: (m, s, t) => spokenLapTime(lapWords, m, s, t),
    variants: (spoken) => [`Tempo de volta, ${spoken}.`, `A tua volta foi ${spoken}.`, `Essa foi ${spoken}.`],
  },
  pace: {
    fastest: {
      class: ["O mais rápido da classe.", "És o mais rápido da classe.", "O melhor da classe."],
      overall: ["O mais rápido no geral.", "És o mais rápido no geral.", "O melhor no geral."],
    },
    setting: ["Estás a impor o ritmo da corrida.", "Estás a marcar o ritmo.", "O ritmo da corrida é teu."],
    within: (delta, scope) => [`Estás a ${delta} do ${rhythm(scope)}.`, `${capitalize(delta)} do ${rhythm(scope)}.`, `Vais a ${delta} do ${rhythm(scope)}.`],
    off: (delta, scope) => [`A tua volta ficou a ${delta} do ${rhythm(scope)}.`, `${capitalize(delta)} do ${rhythm(scope)} nessa volta.`, `Essa volta ficou ${delta} mais lenta que o ${rhythm(scope)}.`],
    outlier: (delta, scope) => [`Essa volta ficou ${delta} mais lenta que o ${rhythm(scope)}.`, `A tua volta ficou a ${delta} do ${rhythm(scope)}.`, `${capitalize(delta)} do ${rhythm(scope)} nessa volta.`],
  },
  opponentLap: {
    same: ["Mesmo ritmo que o adversário na última volta.", "Igualaste o adversário na última volta."],
    opponentFaster: (spoken) => [`O adversário foi ${spoken} mais rápido na última volta.`, `O adversário foi ${spoken} mais veloz na última volta.`, `Ele foi ${spoken} mais rápido na última volta.`],
    youFaster: (spoken) => [`Foste ${spoken} mais rápido na última volta.`, `Foste ${spoken} mais veloz na última volta.`, `Tiraste-lhe ${spoken} na última volta.`],
  },
  radioCheck: "Teste de rádio.",
  greeting: ["Olá, sou o teu engenheiro. Vou estar no rádio contigo. Vamos correr.", "O rádio está ativo, estou contigo. Vamos ter uma boa corrida."],
  engineerQuestion: {
    checking: ["A verificar.", "Deixa-me ver.", "Aguarda, estou a verificar."],
    failures: {
      "no-live-session": "Neste momento não tenho dados em direto.",
      "missing-provider": "Primeiro preciso de um modelo de IA. Escolhe um nas definições.",
      "provider-failed": "Desculpa, não consegui obter uma resposta. Pergunta-me outra vez.",
      timeout: "Demorou demasiado. Pergunta-me outra vez.",
      cancelled: "Ok, esquece.",
      "session-changed": "A sessão mudou. Pergunta-me outra vez.",
    },
  },
  previewLines: {
    "tires-cold": "Os pneus estão frios.",
    "tires-optimal": "Os pneus estão no ponto ideal.",
    "pit-this-lap": "Box esta volta.",
    "pit-pit-pit": "Box, box, box.",
  },
  spotter: {
    clear: "Livre.",
    "car-left": "Carro à esquerda.",
    "car-right": "Carro à direita.",
    "still-there": "Ainda lá.",
    "three-wide-left": "Três lado a lado, esquerda.",
    "three-wide-right": "Três lado a lado, direita.",
    "clear-left": "Esquerda livre.",
    "clear-right": "Direita livre.",
  },
  compose: { joiners: [" ", ", e ", "; "], lowercaseStart: /^\p{Lu}\p{Ll}+/u },
  position: (value) => `P ${words(value)}`,
  encouragement: {
    personalBest: ["Melhor marca pessoal!", "Nova melhor volta, grande condução!", "Brilhante, a mais rápida até agora!"],
    fasterPrefix: ["Boa, é mais rápida.", "Boa, volta mais rápida.", "Continua a apertar, é mais rápida."],
    fasterSuffix: ["É mais rápida.", "Bom trabalho, continua a apertar.", "Melhor, continua assim."],
  },
  fixed: {
    "pre-lights": ["Prepara-te para a partida.", "Procedimento de partida, mantém o foco.", "Quase na hora. Prepara-te."],
    "green-flag": ["Bandeira verde.", "Estamos em verde.", "Verde, verde, verde."],
    "lap-completed": ["Volta concluída.", "Volta completa.", "Essa foi a volta."],
    "lap-invalidated": ["Volta invalidada.", "Essa volta não conta.", "Volta anulada."],
    "track-cut": ["Limites de pista. Mantém a condução limpa.", "Cortaste a pista aí. Mantém as voltas limpas.", "Isso foi fora de pista. Fica dentro das linhas."],
    "opponent-lap-completed": ["Um adversário completou uma volta.", "Um adversário acabou de cruzar a meta."],
    "multiclass-traffic": ["Tráfego multiclasse à frente.", "Tráfego à frente, outra classe.", "Atenção, tráfego multiclasse à frente."],
    "heavy-traffic-ahead": ["Tráfego intenso à frente.", "Tráfego aumentando à frente.", "Atenção, tráfego intenso à frente."],
    "penalty-issued": ["Penalização aplicada.", "Recebeste uma penalização.", "Temos uma penalização."],
    "strategy-pending": ["Vamos acompanhar o carro e preparar uma estratégia.", "Conduz depressa, aviso-te quando tivermos uma estratégia.", "Foca-te na condução, aviso-te se a estratégia mudar."],
    "flag-change": ["Bandeira alterada.", "Mudança de bandeira."],
    "pit-this-lap": ["Box esta volta.", "Entra nas boxes esta volta."],
    "pit-pit-pit": ["Box, box, box."],
    "tyres-cold": ["Os pneus estão frios.", "Os pneus ainda estão frios.", "Pneus frios, mete-lhes temperatura."],
    "tyres-hot": ["Os pneus estão quentes.", "Os pneus estão a aquecer demasiado.", "Atenção, os pneus estão quentes."],
    "tyres-cooking": ["Os pneus estão a sobreaquecer.", "Os pneus estão a cozinhar.", "Estás a sobreaquecer os pneus."],
    "water-temperature-hot": ["A temperatura da água está alta.", "Temperatura da água alta.", "Vigia a temperatura da água, está alta."],
    "water-temperature-clear": ["A temperatura da água está boa.", "A temperatura da água voltou ao normal."],
    "rain-changed": ["As condições de chuva mudaram.", "A chuva está a mudar.", "A chuva mudou."],
    "session-ended": ["Sessão terminada.", "Essa foi a sessão.", "A sessão acabou."],
    "race-finished-p1": [
      "Boa! P um, ganhaste!",
      "É a vitória! P um, condução brilhante!",
      "Sim! P um! Que corrida!",
      "Vencedor! P um, absolutamente enorme.",
      "Conseguiste, P um! Faz uma vénia.",
      "Bandeira axadrezada e a vitória é tua. P um!",
      "Vitória na corrida! Trabalho fantástico lá fora.",
      "P um, P um! Condução perfeita.",
    ],
    "race-finished-p2": [
      "P dois, grande condução. Segundo lugar.",
      "Bandeira axadrezada, P dois. Grande resultado.",
      "P dois na meta. Bom trabalho.",
      "Segundo lugar, P dois. Bons pontos hoje.",
      "P dois, tão perto. Grande esforço.",
      "É P dois. Boa corrida, bem conduzida.",
      "P dois, no pódio. Bom trabalho.",
    ],
    "race-finished-p3": [
      "P três, é pódio! Muito bem.",
      "Pódio! P três na bandeira.",
      "P três, no pódio. Bom trabalho.",
      "Terceiro lugar, P três. Boa luta.",
      "P três, ficamos com esse pódio.",
      "É P três, um pódio. Excelente trabalho.",
      "P três na meta. Champanhe para ti.",
    ],
    "driver-changed": ["Um adversário trocou de piloto.", "Troca de piloto num adversário."],
    "push-now": ["Últimas voltas. O combustível está bom. Ataca agora.", "Combustível bom. Ataca agora.", "Combustível ok, é hora de atacar."],
    "drs-open": ["O DRS está aberto.", "DRS aberto."],
    "drs-closed": ["O DRS está fechado.", "DRS fechado."],
  },
  positionChange: {
    unknown: ["Posição alterada.", "Mudança de posição."],
    current: (position) => [`${position}.`, `Agora és ${position}.`, `Agora ${position}.`],
    gainedOne: (position) => [`Boa ultrapassagem, ${position}. Agora tenta abrir distância.`, `Boa ultrapassagem, sobes para ${position}. Agora constrói vantagem.`, `Grande manobra, ${position}. Agora afasta-te dele.`, `Boa ultrapassagem, ${position}. Continua a apertar.`, `Boa manobra, sobes para ${position}. Continua a apertar.`],
    gainedMany: (position, count) => [`${capitalize(feminine(count))} posições ganhas, ${position}. Grande trabalho, agora abre distância.`, `Sobes ${count}, ${position}. Boa condução, agora foge.`, `${position}, sobes ${count}. Brilhante, agora tenta abrir distância.`],
    lost: (position, places, count) => [places === 1 ? `Perdeste uma posição, ${position}.` : `Perdeste ${feminine(count)} posições, ${position}.`, `Desces para ${position}.`, `${position}, desces ${count}.`],
  },
  finalLap: (counted) => present("Última volta.", "Última volta, leva-o para casa.", counted ? `Última volta, volta ${counted.lap} de ${counted.total}.` : "Esta é a última volta."),
  raceTime: (count) => {
    const phrase = minutes(count);
    return [`${capitalize(phrase)} para o fim.`, `Ainda ${phrase}.`, `${capitalize(phrase)} pela frente.`];
  },
  fuel: {
    low: { generic: ["O combustível está baixo.", "O combustível está a baixar.", "Combustível baixo, atenção."], withLaps: (laps) => [`Combustível baixo, dá para ${laps}.`, `O combustível está a baixar, dá para ${laps}.`] },
    critical: { generic: ["O combustível está crítico.", "Combustível crítico.", "O combustível está crítico."], withLaps: (laps) => [`Combustível crítico, dá para ${laps}.`, `O combustível está crítico, dá para ${laps}.`] },
    save: ["Poupa combustível ou não acabamos a corrida.", "Precisas de poupar combustível para chegar ao fim.", "Estamos um pouco curtos de combustível. Alivia e deixa rolar."],
    box: (shortfall) => shortfall
      ? [`Falta-nos combustível para ${shortfall}. Box nesta volta.`, `O combustível não chega, falta-nos para ${shortfall}. Box para reabastecer.`]
      : ["O combustível não chega até ao fim. Box nesta volta.", "Não temos combustível para acabar. Box para reabastecer."],
    toFinish: (spare) => present(spare ? `Tens combustível suficiente para acabar, com ${spare} de margem.` : undefined, "Já tens combustível suficiente para acabar a este consumo.", "O combustível chega até ao fim."),
  },
  tires: {
    wheels: { frontLeft: "dianteiro esquerdo", frontRight: "dianteiro direito", rearLeft: "traseiro esquerdo", rearRight: "traseiro direito" },
    cliff: {
      one: (wheel) => [`O pneu ${wheel} está no limite. Box nesta volta.`, `O pneu ${wheel} está gasto. Box para pneus.`],
      many: ["Os teus pneus estão no limite. Box nesta volta.", "Os pneus estão gastos. Box para pneus."],
    },
    dead: {
      one: (wheel) => [`O pneu ${wheel} está morto. Box agora.`, `O pneu ${wheel} está acabado. Box, box.`],
      many: ["Os pneus estão mortos. Box agora.", "Os teus pneus estão acabados. Box, box."],
    },
  },
  plan: {
    leads: {
      "replacement-plan-created": ["Novo plano criado.", "Construímos um novo plano.", "Nova estratégia pronta."],
      "plan-switched": ["Novo plano definido.", "Mudamos para o novo plano.", "O novo plano está ativo."],
      "auto-plan-ready": ["Já temos uma estratégia.", "A estratégia está pronta.", "Definimos uma estratégia."],
    },
    summary: (stops, nextStopLap) => {
      if (stops === 0) return "Sem mais paragens, aguenta até ao fim.";
      const count = stops === 1 ? "Uma paragem" : `${capitalize(feminine(words(stops)))} paragens`;
      return `${count}${nextStopLap !== undefined ? `, entra nas boxes na volta ${words(nextStopLap)}` : ""}.`;
    },
  },
  raceFinished: {
    generic: ["Bandeira axadrezada, é o fim da corrida.", "Aí está a bandeira, corrida terminada.", "Corrida terminada, leva-o para casa.", "Bandeira axadrezada, bom esforço lá fora."],
    withPosition: (position) => [`Bandeira axadrezada. Terminas em ${position}.`, `Aí está a bandeira, ${position}.`, `Corrida terminada, és ${position}. Bom esforço.`, `${position} na meta. Para a próxima voltamos a tentar.`, `Bandeira axadrezada, ${position}. Leva-o para casa.`],
  },
  gapRate: {
    gaining: (rate, gap) => gap ? `Estás a ganhar ${rate} ao carro da frente, diferença de ${gap}.` : `Estás a ganhar ${rate} ao carro da frente.`,
    losing: (rate, gap) => gap ? `Estás a perder ${rate} para o carro da frente, diferença de ${gap}.` : `Estás a perder ${rate} para o carro da frente.`,
  },
  gapRepeat: (gap) => `Agora ${gap} de diferença.`,
  gapNamed: {
    closingAhead: "Estás a aproximar-te de {name}, diferença de {gap}.",
    growingAhead: "{name} à frente está a fugir, diferença de {gap}.",
    closingBehind: "{name} atrás está a aproximar-se, diferença de {gap}.",
    growingBehind: "Estás a fugir, {gap} para {name}.",
    gaining: "Estás a ganhar {rate} a {name}, diferença de {gap}.",
    losing: "Estás a perder {rate} para {name}, diferença de {gap}.",
    nowAhead: "{name} à frente, {gap}.",
    nowBehind: "{name} atrás, {gap}.",
    carNumbered: "carro {number}",
  },
  gaps: {
    "gap-ahead-closing": gapLine("Estás a aproximar-te do carro da frente, a {gap}.", "Estás a reduzir a distância para o carro da frente.", "Estás a aproximar-te do carro da frente."),
    "gap-ahead-growing": gapLine("O carro da frente está a fugir, a {gap}.", "O carro da frente está a fugir.", "O carro da frente está a afastar-se."),
    "gap-behind-closing": gapLine("O carro de trás está a aproximar-se, a {gap}.", "O carro de trás está a aproximar-se.", "Carro de trás a chegar."),
    "gap-behind-growing": gapLine("Estás a afastar-te, {gap} para o carro de trás.", "Estás a afastar-te do carro de trás.", "O carro de trás está a perder terreno."),
    "gap-behind-still-closing": gapLine("Ele continua a aproximar-se, a {gap}.", "Ele continua a aproximar-se.", "Ele continua a recuperar."),
    "gap-behind-still-closing-explicit": gapLine("O carro de trás continua a aproximar-se, a {gap}.", "O carro de trás continua a aproximar-se.", "O carro de trás continua a aproximar-se."),
    "gap-ahead-still-closing": gapLine("Continuas a apanhá-lo, a {gap}.", "Continuas a apanhá-lo.", "Continuas a encurtar."),
    "gap-ahead-still-closing-explicit": gapLine("Continuas a aproximar-te do carro da frente, a {gap}.", "Continuas a aproximar-te do carro da frente.", "Continuas a aproximar-te do carro da frente."),
    "gap-behind-still-growing": gapLine("Continuas a afastar-te dele, a {gap}.", "Continuas a afastar-te dele.", "Continuas a deixá-lo para trás."),
    "gap-behind-still-growing-explicit": gapLine("Continuas a afastar-te do carro de trás, a {gap}.", "Continuas a afastar-te do carro de trás.", "Continuas a afastar-te do carro de trás."),
    "gap-ahead-still-growing": gapLine("Ele continua a fugir, a {gap}.", "Ele continua a fugir.", "Ele continua a abrir distância."),
    "gap-ahead-still-growing-explicit": gapLine("O carro da frente continua a fugir, a {gap}.", "O carro da frente continua a fugir.", "O carro da frente continua a fugir."),
    "gap-ahead-reversed-growing": gapLine("Agora estás a perdê-lo, a {gap}.", "Agora estás a perdê-lo.", "Agora ele está a fugir de ti."),
    "gap-ahead-reversed-growing-explicit": gapLine("O carro da frente voltou a fugir, a {gap}.", "O carro da frente voltou a fugir.", "O carro da frente voltou a fugir."),
    "gap-ahead-reversed-closing": gapLine("Estás a apanhá-lo outra vez, a {gap}.", "Estás a apanhá-lo outra vez.", "Estás a recuperar terreno sobre ele."),
    "gap-ahead-reversed-closing-explicit": gapLine("Estás a apanhar outra vez o carro da frente, a {gap}.", "Estás a apanhar outra vez o carro da frente.", "Estás a apanhar outra vez o carro da frente."),
    "gap-behind-reversed-growing": gapLine("Agora estás a afastar-te dele, a {gap}.", "Agora estás a afastar-te dele.", "Agora estás a deixá-lo para trás."),
    "gap-behind-reversed-growing-explicit": gapLine("Agora estás a afastar-te do carro de trás, a {gap}.", "Agora estás a afastar-te do carro de trás.", "Agora estás a afastar-te do carro de trás."),
    "gap-behind-reversed-closing": gapLine("Ele está a voltar para cima de ti, a {gap}.", "Ele está a voltar para cima de ti.", "Ele está a aproximar-se outra vez."),
    "gap-behind-reversed-closing-explicit": gapLine("O carro de trás está a voltar para cima de ti, a {gap}.", "O carro de trás está a voltar para cima de ti.", "O carro de trás está a voltar para cima de ti."),
  },
  nextCarGap: (gap) => `A diferença para o carro da frente é de ${gap}.`,
  battleAhead: (threeCars, gap) => {
    const lead = threeCars ? "Os três carros da frente estão a lutar" : "Os dois carros da frente estão a lutar entre si";
    return present(gap ? `${lead}, a ${gap} de ti. Vai buscá-los.` : undefined, `${lead}. Vai buscá-los.`);
  },
  lapPaceNeighbour: (side, faster, delta, estimated) =>
    [`O carro ${side === "ahead" ? "da frente" : "de trás"} foi ${estimated ? "cerca de " : ""}${delta} ${faster ? "mais rápido" : "mais lento"} nessa volta.`],
  paceUpdate: (faster, delta) => faster
    ? [`Está ${delta} mais rápido que na volta anterior.`, `Isso é ${delta} mais rápido que a volta anterior.`, `Está ${delta} à frente da volta anterior.`]
    : [`Está ${delta} mais lento que na volta anterior.`, `Isso é ${delta} abaixo do ritmo da volta anterior.`, `Está ${delta} atrás da volta anterior.`],
  multiclassBehind: ["Tráfego multiclasse atrás.", "Tráfego atrás, de outra classe.", "Atenção, tráfego multiclasse atrás."],
  multiclassFasterBehind: ["Classe mais rápida atrás.", "Carro mais rápido chegando por trás, de outra classe.", "Atenção, classe mais rápida se aproximando por trás."],
  incidentLimit: (remaining, one) => one
    ? ["Um ponto de incidente até ao limite.", "Cuidado, resta-te um ponto de incidente."]
    : [`${capitalize(remaining)} pontos de incidente até ao limite.`, `Cuidado, restam-te ${remaining} pontos de incidente.`],
  standingsPenalty: {
    player: { time: (amount) => [`Apanhaste uma penalização de tempo: ${amount}. Tenta fazer uma condução limpa.`], driveThrough: ["Tens uma penalização de passagem pelas boxes. Tenta fazer uma condução limpa."], generic: ["Tens uma penalização. Tenta fazer uma condução limpa."] },
    ahead: { time: (amount) => [`Penalização de tempo para o carro da frente: ${amount}.`], driveThrough: ["O carro da frente tem um drive-through."], generic: ["O carro da frente tem uma penalização."] },
    behind: { time: (amount) => [`Penalização de tempo para o carro de trás: ${amount}.`], driveThrough: ["O carro de trás tem um drive-through."], generic: ["O carro de trás tem uma penalização."] },
  },
  paceLineup: {
    single: (row) => [`Alinha na fila ${row}.`],
    left: (row) => [`Alinha na fila ${row}, faixa da esquerda.`, `Fila ${row}, à esquerda.`],
    right: (row) => [`Alinha na fila ${row}, faixa da direita.`, `Fila ${row}, à direita.`],
  },
  gapRisk: {
    medium: "Risco laranja.",
    high: "Risco vermelho.",
  },
  riskyDriver: {
    named: (name, ahead, level) => level === "high"
      ? [`Risco vermelho, ${name} ${ahead ? "à frente" : "atrás"}.`]
      : [`Risco laranja, ${name} ${ahead ? "à frente" : "atrás"}.`],
    numbered: (number, ahead, level) => level === "high"
      ? [`Risco vermelho, carro ${number} ${ahead ? "à frente" : "atrás"}.`]
      : [`Risco laranja, carro ${number} ${ahead ? "à frente" : "atrás"}.`],
    unnamed: {
      medium: { ahead: "Risco laranja à frente.", behind: "Risco laranja atrás." },
      high: { ahead: "Risco vermelho à frente.", behind: "Risco vermelho atrás." },
    },
  },
  hazards: {
    caution: { ahead: "Cuidado à frente", left: "Cuidado à esquerda", centre: "Cuidado ao meio", right: "Cuidado à direita" },
    metres: { 50: "cinquenta metros", 100: "cem metros", 200: "duzentos metros", 300: "trezentos metros", 400: "quatrocentos metros", 500: "quinhentos metros" },
    blocked: "Pista bloqueada à frente. Abranda.",
    gap: { left: "Carro parado à frente. Espaço à esquerda.", centre: "Carro parado à frente. Espaço no meio.", right: "Carro parado à frente. Espaço à direita." },
    manyGap: { left: "Carros parados à frente. Espaço à esquerda.", centre: "Carros parados à frente. Espaço no meio.", right: "Carros parados à frente. Espaço à direita." },
  },
  incident: {
    crash: "Incidente à frente.",
    pileup: "Incidente múltiplo à frente.",
    trackBlocked: "Pista bloqueada.",
    offTrack: "Carros fora de pista.",
    gap: { left: "Espaço à esquerda.", centre: "Espaço no meio.", right: "Espaço à direita." },
  },
  flags: {
    black: ["Bandeira preta. Bandeira preta."],
    blue: ["Bandeira azul."],
    green: ["Bandeira verde.", "Estamos em verde."],
    yellow: ["Bandeira amarela."],
    red: ["Bandeira vermelha."],
    white: ["Bandeira branca."],
    checkered: ["Bandeira axadrezada."],
    penalty: ["Bandeira de penalização exibida.", "Bandeira de penalização."],
    black_white: ["Bandeira preta e branca. É um aviso, conduz limpo.", "Bandeira preta e branca, foste avisado. Atenção aos limites da pista.", "Bandeira de aviso, preta e branca. Limpa a tua condução."],
    red_yellow_stripes: ["Pista escorregadia à frente, bandeira vermelha e amarela.", "Bandeira vermelha e amarela, a superfície está escorregadia.", "Atenção, superfície escorregadia à frente."],
    slow_down: ["Penalização de slow down. Devolve o tempo.", "Abranda, tens uma penalização para cumprir."],
    debris: ["Detritos na pista.", "Bandeira de detritos, atenção à pista."],
    mechanical: ["Bandeira mecânica. Entra nas boxes esta volta para reparar."],
    none: ["Bandeiras retiradas.", "A pista está livre de bandeiras.", "Já não há bandeiras."],
  },
  flagSectorLine: (line, sectors) => sectors.length === 1
    ? `${line} no setor ${sectors[0]}.`
    : `${line} nos setores ${joinWords(sectors, "e")}.`,
  flagSectorClearLine: (cleared, remaining) => sectorClearLine({
    one: "Setor {cleared} livre.",
    many: "Setores {cleared} livres.",
    oneOne: "Setor {cleared} livre, setor {remaining} ainda em amarelo.",
    oneMany: "Setor {cleared} livre, setores {remaining} ainda em amarelo.",
    manyOne: "Setores {cleared} livres, setor {remaining} ainda em amarelo.",
    manyMany: "Setores {cleared} livres, setores {remaining} ainda em amarelo.",
  }, cleared, remaining, "e"),
  flagFollowUp: (line) => `Agora ${uncapitalize(line)}`,
  damage: {
    bodyworkParts: { "front-bodywork": "a frente", "rear-bodywork": "a traseira", "left-bodywork": "o lado esquerdo", "right-bodywork": "o lado direito", bodywork: "a carroçaria" },
    grouped: {
      1: (parts) => `Danos ligeiros: ${joinWords(parts, "e")}. Continua.`,
      2: (parts) => `Danos graves: ${joinWords(parts, "e")}.`,
      3: (parts) => `Danos críticos: ${joinWords(parts, "e")}. Vem à box para reparar.`,
    },
    allOver: { 1: "Danos ligeiros no carro todo. Continua.", 2: "Danos graves no carro todo.", 3: "Danos críticos no carro todo." },
    groupedCritical: (parts) => `Danos críticos: ${joinWords(parts, "e")}.`,
    critical: fillPart(["Danos graves: {part}.", "Isto está mau: {part}. Vai com calma.", "Grande dano: {part}. Traz o carro para casa."]),
    heavyStop: fillPart(["{Part} está em muito mau estado. Entra nas boxes para reparar.", "{Part} está num estado crítico. Temos de entrar nas boxes.", "{Part} tem um dano grave. Entra nas boxes para reparar."]),
    parts: {
      "left side of the front wing": "a parte esquerda da asa dianteira",
      "right side of the front wing": "a parte direita da asa dianteira",
      "rear wing": "a asa traseira",
      floor: "o fundo plano",
      diffuser: "o difusor",
      sidepod: "o sidepod",
      engine: "o motor",
      gearbox: "a caixa de velocidades",
      "front-left tyre": "o pneu dianteiro esquerdo",
      "front-left brake": "o travão dianteiro esquerdo",
      "front-right tyre": "o pneu dianteiro direito",
      "front-right brake": "o travão dianteiro direito",
      "rear-left tyre": "o pneu traseiro esquerdo",
      "rear-left brake": "o travão traseiro esquerdo",
      "rear-right tyre": "o pneu traseiro direito",
      "rear-right brake": "o travão traseiro direito",
      "front-left suspension": "a suspensão dianteira esquerda",
      "front-right suspension": "a suspensão dianteira direita",
      "rear-left suspension": "a suspensão traseira esquerda",
      "rear-right suspension": "a suspensão traseira direita",
      aero: "a aerodinâmica",
    },
    stage: {
      1: fillPart(["{Part} levou uma pequena pancada, podemos continuar.", "{Part} tem um dano ligeiro, nada de grave.", "{Part} sofreu um toque leve. Nada de preocupante.", "{Part} tem algum dano, continua."]),
      2: fillPart(["{Part} tem muito mau aspeto.", "{Part} levou uma pancada forte.", "{Part} está em mau estado, vai com cuidado.", "{Part} não tem bom aspeto, estamos a perder desempenho."]),
      3: fillPart(["{Part} está em muito mau estado. Entra nas boxes para reparar.", "{Part} está num estado crítico. Temos de entrar nas boxes.", "{Part} não aguenta assim. Box, box.", "{Part} tem um dano grave. Entra nas boxes para reparar."]),
    },
    lines: {
      "drs-fault": ["Temos uma avaria no DRS.", "Avaria de DRS detetada."],
      "ers-fault": ["Temos uma avaria no ERS.", "Avaria de ERS detetada."],
      "engine-blown": ["O motor rebentou.", "Avaria de motor, explodiu."],
      "engine-seized": ["O motor gripou.", "Motor gripado, estaciona o carro em segurança."],
      "front-bodywork": ["Algumas mossas à frente, podemos continuar.", "Dano ligeiro à frente, nada de grave."],
      "rear-bodywork": ["Algumas mossas atrás, podemos continuar.", "Dano ligeiro atrás, nada de grave."],
      "left-bodywork": ["Algumas mossas à esquerda, podemos continuar.", "Dano ligeiro à esquerda, nada de grave."],
      "right-bodywork": ["Algumas mossas à direita, podemos continuar.", "Dano ligeiro à direita, nada de grave."],
      bodywork: ["Algumas mossas no carro, podemos continuar.", "Dano ligeiro no carro, nada de grave."],
      "coolant-warning": ["A temperatura do líquido de refrigeração está alta, vigia-a.", "O líquido de refrigeração está a aquecer."],
      "fuel-pressure-warning": ["Temos baixa pressão de combustível.", "Aviso: pressão de combustível baixa."],
      "oil-pressure-warning": ["Temos baixa pressão de óleo.", "Aviso: pressão do óleo baixa."],
      "engine-stalled": ["Deixaste o motor ir abaixo.", "Motor parado, tenta voltar a ligá-lo."],
      "oil-temperature-warning": ["A temperatura do óleo está alta, vigia-a.", "O óleo está a aquecer."],
      "required-repairs": ["Tens reparações obrigatórias para cumprir.", "Reparações obrigatórias pendentes."],
      "optional-repairs": ["Temos danos, mas não há reparações obrigatórias.", "O carro está danificado, mas as reparações são opcionais."],
      "front-left-tyre-flat": ["O pneu dianteiro esquerdo está furado. Box nesta volta.", "Furo dianteiro esquerdo. Box nesta volta."],
      "front-left-wheel-detached": ["A roda dianteira esquerda soltou-se. Box nesta volta.", "Roda dianteira esquerda perdida. Box nesta volta."],
      "front-right-tyre-flat": ["O pneu dianteiro direito está furado. Box nesta volta.", "Furo dianteiro direito. Box nesta volta."],
      "front-right-wheel-detached": ["A roda dianteira direita soltou-se. Box nesta volta.", "Roda dianteira direita perdida. Box nesta volta."],
      "rear-left-tyre-flat": ["O pneu traseiro esquerdo está furado. Box nesta volta.", "Furo traseiro esquerdo. Box nesta volta."],
      "rear-left-wheel-detached": ["A roda traseira esquerda soltou-se. Box nesta volta.", "Roda traseira esquerda perdida. Box nesta volta."],
      "rear-right-tyre-flat": ["O pneu traseiro direito está furado. Box nesta volta.", "Furo traseiro direito. Box nesta volta."],
      "rear-right-wheel-detached": ["A roda traseira direita soltou-se. Box nesta volta.", "Roda traseira direita perdida. Box nesta volta."],
    },
  },
  experiment: {
    version: (label) => {
      const number = /^v(\d+)$/i.exec(label)?.[1];
      return number === undefined ? `${label}.` : `Versão ${number}.`;
    },
    cleanLaps: (count) => `${capitalize(word(count))} voltas limpas.`,
    rejected: {
      "track-limits": "Essa não conta. Limites de pista.",
      "car-reset": "Essa não conta. O carro foi reposto.",
      "incomplete": "Essa não conta. Volta incompleta.",
      "game-invalid": "Essa não conta. O jogo invalidou-a.",
      "pit-lap": "Essa não conta. Volta das boxes.",
      "session-type": "Essa não conta. Tipo de sessão errado.",
      "unknown": "Essa volta não conta.",
    },
    targetReached: (count) => `Já vão ${word(count)}. Vem às boxes quando quiseres.`,
    setupFound: "Setup encontrado.",
    lapCounted: (count, target) => `Volta válida. ${capitalize(word(count))} de ${word(target)}.`,
  },
};
