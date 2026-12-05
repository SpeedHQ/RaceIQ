import type { LocaleCode } from "@raceiq/shared/platform/i18n/locales";
import type { CornerCue } from "./compare-corner-cues";

type Templates = [earlier: string, later: string, tighter: string, wider: string, entry: string, apex: string, exit: string];
const templates: Record<LocaleCode, Templates> = {
  en: ["Try braking # m earlier than your current marker.", "Try braking # m later than your current marker.", "Try a line # m tighter at @.", "Try a line # m wider at @.", "corner entry", "the geometric apex", "corner exit"],
  de: ["Bremse versuchsweise # m früher.", "Bremse versuchsweise # m später.", "Teste @ eine um # m engere Linie.", "Teste @ eine um # m weitere Linie.", "am Kurveneingang", "am geometrischen Scheitelpunkt", "am Kurvenausgang"],
  fr: ["Essaie de freiner # m plus tôt.", "Essaie de freiner # m plus tard.", "Essaie une ligne # m plus serrée @.", "Essaie une ligne # m plus large @.", "en entrée", "au point de corde géométrique", "en sortie"],
  es: ["Prueba a frenar # m antes.", "Prueba a frenar # m después.", "Prueba una trazada # m más cerrada @.", "Prueba una trazada # m más abierta @.", "en la entrada", "en el ápice geométrico", "en la salida"],
  it: ["Prova a frenare # m prima.", "Prova a frenare # m dopo.", "Prova una linea più stretta di # m @.", "Prova una linea più larga di # m @.", "in ingresso", "al punto di corda geometrico", "in uscita"],
  nl: ["Probeer # m eerder te remmen.", "Probeer # m later te remmen.", "Probeer @ een # m krappere lijn.", "Probeer @ een # m ruimere lijn.", "bij het insturen", "op de geometrische apex", "bij het uitkomen"],
  fi: ["Kokeile jarruttaa # m aiemmin.", "Kokeile jarruttaa # m myöhemmin.", "Kokeile # m sisempää linjaa @.", "Kokeile # m ulompaa linjaa @.", "mutkan alussa", "geometrisessa lakipisteessä", "mutkan ulostulossa"],
  pl: ["Spróbuj hamować # m wcześniej.", "Spróbuj hamować # m później.", "Spróbuj linii ciaśniejszej o # m @.", "Spróbuj linii szerszej o # m @.", "na wejściu", "w geometrycznym szczycie zakrętu", "na wyjściu"],
  "pt-BR": ["Experimente frear # m antes.", "Experimente frear # m depois.", "Experimente uma linha # m mais fechada @.", "Experimente uma linha # m mais aberta @.", "na entrada", "no ápice geométrico", "na saída"],
  "pt-PT": ["Experimente travar # m antes.", "Experimente travar # m depois.", "Experimente uma trajetória # m mais fechada @.", "Experimente uma trajetória # m mais aberta @.", "na entrada", "no ápice geométrico", "na saída"],
  ru: ["Попробуйте тормозить на # м раньше.", "Попробуйте тормозить на # м позже.", "Попробуйте траекторию на # м уже @.", "Попробуйте траекторию на # м шире @.", "на входе", "в геометрическом апексе", "на выходе"],
  uk: ["Спробуйте гальмувати на # м раніше.", "Спробуйте гальмувати на # м пізніше.", "Спробуйте траєкторію на # м вужче @.", "Спробуйте траєкторію на # м ширше @.", "на вході", "у геометричному апексі", "на виході"],
  ja: ["ブレーキを # m 手前で試す。", "ブレーキを # m 遅らせて試す。", "@で # m 内側のラインを試す。", "@で # m 外側のラインを試す。", "進入", "幾何学的なエイペックス", "出口"],
  ko: ["제동을 # m 앞당겨 보세요.", "제동을 # m 늦춰 보세요.", "@에서 # m 안쪽 라인을 시험하세요.", "@에서 # m 바깥쪽 라인을 시험하세요.", "코너 진입", "기하학적 정점", "코너 탈출"],
  "zh-CN": ["试着提前 # 米刹车。", "试着推迟 # 米刹车。", "试着在@向内收 # 米。", "试着在@向外放 # 米。", "入弯处", "几何弯心", "出弯处"],
  hi: ["# मीटर पहले ब्रेक लगाने की कोशिश करें।", "# मीटर बाद में ब्रेक लगाने की कोशिश करें।", "@ पर # मीटर अंदर की लाइन आज़माएँ।", "@ पर # मीटर बाहर की लाइन आज़माएँ।", "मोड़ की शुरुआत", "ज्यामितीय शीर्ष", "मोड़ का निकास"],
};
export function cornerInstruction(name: string, cue: CornerCue, language: string) {
  const t = Object.hasOwn(templates, language) ? templates[language as LocaleCode] : templates.en;
  const template = t[(cue.kind === "brake" ? 0 : 2) + Number(cue.changeM > 0)];
  return `${name}: ${template.replace("#", String(Math.abs(cue.changeM))).replace("@", t[cue.phase === "entry" ? 4 : cue.phase === "apex" ? 5 : 6])}`;
}
