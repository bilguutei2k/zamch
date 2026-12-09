# Замч — copy

All user-facing text is Mongolian (Cyrillic). It should read as if a careful
native speaker wrote it for other adults: plain, exact, calm. One register
throughout.

## Register

- Neutral and polite, not ceremonious. Prefer impersonal phrasing; when
  addressing the reader, use «та» forms and polite requests ending in «уу/үү»
  («шалгана уу», «сонгоно уу»).
- Buttons and controls: verb in the infinitive/nominal form, as Mongolian
  software does: «Хайх», «Солих», «Хуваалцах», «Холбоос хуулах»,
  «Дахин оролдох», «Энэ цагаар гарах».
- Headings: short noun phrases («Замын явц», «Хэзээ гарвал дээр вэ»,
  «Шатахуун», «Өндөр ба температур»).
- Messages: full sentences with a full stop. Say what happened, then what the
  person can do.
- Never: exclamation marks, «Уупс», jokes, mascots, marketing words
  («гайхалтай», «ухаалаг», «шилдэг», «хялбар шийдэл»), welcome text, English
  leftovers («OK», «Loading», «Error»), Russian loan phrasing where a Mongolian
  word is normal, machine-translated constructions.
- Numbers and units as people write them: «671 км», «9 цаг 40 мин»,
  «07:40», «−28°», «18 м/с», «2 см». Use the real minus sign (U+2212) for
  temperatures. 24-hour times. No thousands separator below 10 000. Avoid
  decimals; where unavoidable use a point («0.5 см»).
- Dates: «12-р сарын 7, Даваа»; relative where it helps: «Өнөөдөр»,
  «Маргааш», «Өчигдөр», then the weekday for the rest of the coming week,
  then the full date (one rule, `results/when.ts`; no «Нөгөөдөр»). Weekdays:
  Даваа, Мягмар, Лхагва, Пүрэв, Баасан, Бямба, Ням. A bare capitalised
  weekday only as a label on its own («Пүрэв 07:40», a day heading «Ням,
  12-р сарын 13»). Inside a sentence a weekday is lower case and takes
  «гараг» («пүрэв гараг 02:10», «пүрэв гарагийн 07:00 хүртэл», «Пүрэв
  гарагийн 02:10 цагт хүрнэ»), so «даваа» is never read as a mountain pass.
  The day comes before the time, in a sentence and in a label alike («Хүрэх:
  маргааш» over «09:30»); a moment in the past further than a week reads as
  a date without its weekday («12-р сарын 7-ны 08:29», `momentInline`).
- A time followed by a case ending is written with «цагт», «цагийн»
  («08:34 цагт татсан»), never with an ending on the digits, whose form
  would depend on how the minutes are read.
- Place subtitles: «Хужирт сум, Өвөрхангай аймаг»; inside the capital:
  «Баянзүрх дүүрэг, Улаанбаатар». An airport whose name does not end in
  «нисэх буудал» gets «Нисэх буудал» first; a protected area gets the
  category its official name ends with («Байгалийн цогцолборт газар»), else
  «Тусгай хамгаалалттай газар»; a sight gets no noun.
- A position takes the name of the settlement it lies in; a quarter or
  village only within about 1 km of its point. Near but not in a settlement:
  «X орчим». Two ends at the same point share one name; when two ends
  would share a name, the farther one takes its next name only if it lies in
  it, else «X орчим». Fuel stations follow the same rule: «38 ШТС,
  Улаанбаатар», «2 ШТС, Борнуур орчим», on the open road «Суурингаас
  гадуур».
- All times are Ulaanbaatar time. When the destination is in Баян-Өлгий,
  Ховд or Увс (UTC+7), say so once next to the arrival time
  («Ховдын цагаар 16:40»).

## Glossary (use these words, consistently)

| Concept | Use | Notes |
| --- | --- | --- |
| app name | Замч | |
| from / to | Хаанаас / Хаашаа | field labels |
| my location | Миний байршил | in shared text and the page title: «Улаанбаатар (миний байршил)», a quarter when the other end is in the same city |
| near a place | X орчим | «Хужирт орчим»: a position near, not in, a settlement |
| departure / arrival | Гарах / Хүрэх | «Гарах цаг», «Хүрэх цаг» |
| route | зам, маршрут | «зам» in running text |
| driving time | замд явах хугацаа | short: «замд 9 цаг 40 мин» |
| distance | зай | «671 км» alone is usually enough |
| paved road | хатуу хучилттай зам | short label: «хатуу хучилт» |
| unpaved road | шороон зам | |
| unknown surface | хучилт тодорхойгүй | |
| fastest | Хамгийн хурдан | profile option |
| prefer paved | Хатуу хучилттай замаар | profile option |
| fuel station | шатахуун түгээх станц | short: «ШТС» after the first full mention on a screen |
| longest stretch without fuel | ШТС-гүй хамгийн урт хэсэг | |
| forecast | цаг агаарын урьдчилсан мэдээ | short: «урьдчилсан мэдээ» |
| blizzard | цасан шуурга | |
| strong wind | хүчтэй салхи | |
| snowfall | цас орно | |
| extreme cold | их хүйтэн (−30°, анхаарах); хэт хүйтэн (−38°, аюултай) | «хэт хүйтэн» is the dangerous tier only, as in ЦУОШГ bulletins |
| darkness | харанхуй | «харанхуйд явах хугацаа» |
| departure rating | тохиромжтой / дунд зэрэг / тохиромжгүй | absolute levels; «шөнө гарна» for a start 23:00–05:00 |
| the best departures | хамгийн тохиромжтой хувилбар | «Ойрын өдрүүдэд гарахад хамгийн тохиромжтой 2 хувилбар:»; an entry is «N-р хувилбар»; never «3 цаг» (reads as three hours); the next caption «Бусдаасаа дээр нь:» / «Бусдаасаа дээр N хувилбар:», not «Харьцангуй» |
| equal departures | аль цагт нь гарсан ч адилхан | «Аль цагт нь гарсан ч адилхан: анхаарах нөхцөл таарахгүй, …» |
| weather condition tiers | цаг агаарын анхаарах нөхцөл; цаг агаарын аюултай нөхцөл | one name per tier, never «онцгой»: «Урьдчилсан мэдээгээр замд цаг агаарын анхаарах нөхцөл таарахгүй.»; partial coverage «Урьдчилсан мэдээ хамрах …-т цаг агаарын анхаарах нөхцөл таарахгүй.»; a departure line «Анхаарах нөхцөл таарахгүй, …» |
| a condition starts / ends | (timeline rows) | «Салхи ширүүснэ» / «Салхи намдана», «Цас орж эхэлнэ» / «Цас орохоо болино», «Үзэгдэх орчин муудна» / «Үзэгдэх орчин сайжирна», «Харанхуй болно» / «Үүр цайна»; never «… муу эхэлнэ», «Цас дуусна» |
| the planner page | аялал төлөвлөх хуудас | wordmark label «Замч, аялал төлөвлөх хуудас»; links «Аялал төлөвлөх хуудас руу буцах» |
| rate limit | хэт олон хүсэлт ирсэн | «Урьдчилсан мэдээний үйлчилгээнд хэт олон хүсэлт ирсэн тул түр хариу өгөхгүй байна.»; daily: «…маргааш хүртэл хариу өгөхгүй.» with no retry button; never «хүсэлтийн хязгаарт хүрсэн» |
| poor visibility | үзэгдэх орчин муу | |
| pass | даваа | |
| sunrise / sunset | нар мандах / нар жаргах | |
| elevation | далайн түвшнээс дээш өндөр | short: «өндөр» |
| offline | интернэт холболтгүй | |
| airport | нисэх буудал | subtitle noun, only when the name lacks it |
| protected area | тусгай хамгаалалттай газар | or its own category: «байгалийн цогцолборт газар», «дархан цаазат газар», «дурсгалт газар», «байгалийн нөөц газар» |
| road network (download) | замын сүлжээ | |

## Honesty lines (keep the substance; wording may be improved)

- Fuel: «Зөвхөн OpenStreetMap дээр бүртгэгдсэн станцуудыг харуулна. Бодит
  байдал дээр илүү олон эсвэл цөөн байж болно.»
- Forecast: «Урьдчилсан мэдээ нь загварын тооцоо. Цаг уур, орчны шинжилгээний
  газрын албан ёсны сэрэмжлүүлгийг орлохгүй.»
- Times: «Замд явах хугацааг замын ангилал, хучилтаас хамааруулан ойролцоогоор
  тооцсон. Цас, мөстөлт, замын эвдрэл хугацааг уртасгана.»
- Coverage: «Урьдчилсан мэдээ 4 хоногийн дотор л гардаг. Түүнээс хойших хэсэгт
  цаг агаарыг харуулахгүй.»
