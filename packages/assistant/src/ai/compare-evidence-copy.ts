import type { LocaleCode } from "@raceiq/shared/platform/i18n/locales";

type Copy = [fullThrottleDistance: string, brakeOn: string, brakeRelease: string, minimumSpeed: string, meanSteering: string, benchmark: string, faster: string, timingUnavailable: string, noChange: string];
const copy: Record<LocaleCode, Copy> = {
  en: ["Distance at full throttle", "First braking point", "Last braking point", "Minimum speed", "Mean absolute steering", "Test the reference value next lap", "is faster", "Missing segment times cannot locate a gain.", "No change selected."],
  de: ["Vollgasanteil der Strecke", "Erster Bremspunkt", "Letzter Bremspunkt", "Mindestgeschwindigkeit", "Mittlerer absoluter Lenkeinschlag", "Referenzwert in der nächsten Runde testen", "ist schneller", "Fehlende Abschnittszeiten erlauben keine Zuordnung des Zeitgewinns.", "Keine Änderung ausgewählt."],
  fr: ["Distance à plein régime", "Premier point de freinage", "Dernier point de freinage", "Vitesse minimale", "Braquage absolu moyen", "Tester la valeur de référence au prochain tour", "est plus rapide", "Les temps de segment manquants ne permettent pas de situer un gain.", "Aucun changement retenu."],
  it: ["Distanza a pieno gas", "Primo punto di frenata", "Ultimo punto di frenata", "Velocità minima", "Sterzo assoluto medio", "Prova il valore di riferimento nel prossimo giro", "è più veloce", "Senza i tempi di segmento non si può localizzare il guadagno.", "Nessuna modifica selezionata."],
  es: ["Distancia a fondo", "Primer punto de frenado", "Último punto de frenado", "Velocidad mínima", "Giro absoluto medio", "Prueba el valor de referencia en la siguiente vuelta", "es más rápida", "Los tiempos de tramo ausentes no permiten localizar una ganancia.", "Sin cambio seleccionado."],
  nl: ["Afstand met vol gas", "Eerste rempunt", "Laatste rempunt", "Minimumsnelheid", "Gemiddelde absolute stuuruitslag", "Test de referentiewaarde in de volgende ronde", "is sneller", "Ontbrekende segmenttijden tonen niet waar tijd is gewonnen.", "Geen wijziging gekozen."],
  fi: ["Matka täydellä kaasulla", "Ensimmäinen jarrutuskohta", "Viimeinen jarrutuskohta", "Vähimmäisnopeus", "Ohjauksen itseisarvon keskiarvo", "Kokeile vertailuarvoa seuraavalla kierroksella", "on nopeampi", "Puuttuvista osuusajoista ei voi paikantaa aikaetua.", "Ei valittua muutosta."],
  pl: ["Dystans na pełnym gazie", "Pierwszy punkt hamowania", "Ostatni punkt hamowania", "Prędkość minimalna", "Średni bezwzględny skręt", "Sprawdź wartość odniesienia na następnym okrążeniu", "jest szybsze", "Bez czasów odcinków nie można wskazać miejsca zysku.", "Nie wybrano zmiany."],
  "pt-BR": ["Distância em aceleração plena", "Primeiro ponto de frenagem", "Último ponto de frenagem", "Velocidade mínima", "Esterçamento absoluto médio", "Teste o valor de referência na próxima volta", "é mais rápida", "Sem os tempos dos trechos não é possível localizar o ganho.", "Nenhuma mudança selecionada."],
  "pt-PT": ["Distância a fundo", "Primeiro ponto de travagem", "Último ponto de travagem", "Velocidade mínima", "Ângulo de direção absoluto médio", "Teste o valor de referência na próxima volta", "é mais rápida", "Sem os tempos dos troços não é possível localizar o ganho.", "Nenhuma alteração selecionada."],
  ru: ["Дистанция на полном газу", "Начало торможения", "Последняя точка торможения", "Минимальная скорость", "Средний модуль поворота руля", "Проверьте ориентир на следующем круге", "быстрее", "Без времени участков нельзя определить место выигрыша.", "Изменение не выбрано."],
  uk: ["Дистанція на повному газі", "Початок гальмування", "Остання точка гальмування", "Мінімальна швидкість", "Середній модуль повороту керма", "Перевірте орієнтир на наступному колі", "швидше", "Без часу ділянок не можна визначити місце виграшу.", "Зміну не вибрано."],
  ja: ["全開走行の距離割合", "最初の制動地点", "最後の制動地点", "最低速度", "平均絶対操舵量", "次の周で基準値を試す", "の方が速い", "区間タイムがない箇所ではタイム差の発生地点を特定できません。", "変更なし。"],
  ko: ["전개 가속 거리 비율", "첫 제동 지점", "마지막 제동 지점", "최저 속도", "평균 절대 조향량", "다음 랩에서 기준값 시험", "쪽이 더 빠름", "구간 시간이 없으면 시간을 번 지점을 알 수 없습니다.", "선택한 변경 없음."],
  "zh-CN": ["全油门距离占比", "首次制动位置", "最后制动位置", "最低速度", "平均绝对转向量", "下一圈测试参考值", "更快", "缺少分段用时，无法确定在哪一段获得时间优势。", "未选调整。"],
  hi: ["पूरे थ्रॉटल पर दूरी का हिस्सा", "ब्रेक लगाने का पहला बिंदु", "ब्रेक लगाने का अंतिम बिंदु", "न्यूनतम गति", "औसत निरपेक्ष स्टीयरिंग", "अगले लैप में संदर्भ मान आज़माएँ", "तेज़ है", "खंड के समय के बिना बढ़त का स्थान तय नहीं किया जा सकता।", "कोई बदलाव नहीं चुना गया।"],
};
export function compareCopy(language: string): Copy {
  return Object.hasOwn(copy, language) ? copy[language as LocaleCode] : copy.en;
}
