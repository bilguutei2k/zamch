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
  person can do. A message followed by the «Дахин оролдох» button never
  ends with «Дахин оролдоно уу.»: the button says it («Замын сүлжээг татаж
  чадсангүй.» + «Дахин оролдох»). Only an announcement for screen readers,
  or a message with no button after it (the location timeout, a route asked
  for before the road network has loaded, the daily rate limit), keeps the
  sentence.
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
  a date without its weekday («12-р сарын 7-ны 08:29», `momentInline`),
  and one in another year says the year («2020 оны 9-р сарын 13-ны
  20:27»).
- A time followed by a case ending is written with «цагт», «цагийн»
  («08:34 цагт татсан», «шөнө 23:00 цагаас хойш, 05:00 цагаас өмнө»),
  never with an ending on the digits, whose form would depend on how the
  minutes are read.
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
| my location | Миний байршил | in shared text and the page title: «Улаанбаатар (миний байршил)», a quarter when the other end is in the same city; in the recent trips list the place's name alone |
| near a place | X орчим | «Хужирт орчим»: a position near, not in, a settlement |
| departure / arrival | Гарах / Хүрэх | «Гарах цаг», «Хүрэх цаг» |
| route | зам, маршрут | «зам» in running text |
| driving time | замд явах хугацаа | short: «замд 9 цаг 40 мин» |
| distance | зай | «671 км» alone is usually enough |
| paved road | хатуу хучилттай зам | short label: «хатуу хучилт»; the trip bar «· хатуу хучилттай замаар»; values in the strip are adjectives: «хатуу хучилттай», «шороон», «тодорхойгүй» |
| unpaved road | шороон зам | |
| unknown surface | хучилт тодорхойгүй | |
| fastest | Хамгийн хурдан | profile option |
| prefer paved | Хатуу хучилттай замаар | profile option |
| fuel station | шатахуун түгээх станц | short: «ШТС» after the first full mention on a screen |
| longest stretch without fuel | ШТС-гүй хамгийн урт хэсэг | «ШТС-гүй хамгийн урт хэсэг: 572–666 км.» under its figure |
| forecast | цаг агаарын урьдчилсан мэдээ | short: «урьдчилсан мэдээ» |
| blizzard | цасан шуурга | |
| strong wind | хүчтэй салхи | |
| snowfall | цас орно | |
| extreme cold | их хүйтэн (−30°, анхаарах); хэт хүйтэн (−38°, аюултай) | «хэт хүйтэн» is the dangerous tier only, as in ЦУОШГ bulletins |
| feels like | мэдрэгдэх нь | «мэдрэгдэх нь −25°», never the clipped «мэдрэгдэх −25°» |
| darkness | харанхуй | «харанхуйд явах хугацаа» |
| departure rating | тохиромжтой / дунд зэрэг / тохиромжгүй | absolute levels; «шөнө гарна» for a start from 23:00 to 04:59, said in the rule as «шөнө 23:00 цагаас хойш, 05:00 цагаас өмнө гарах» |
| the best departures | хамгийн тохиромжтой хувилбар | «Ойрын өдрүүдэд гарахад хамгийн тохиромжтой 2 хувилбар:»; with no good hour «Ойрын өдрүүдэд тохиромжтой цаг байхгүй. Хамгийн боломжийн нь:» / «… Хамгийн боломжийн 2 хувилбар:»; an entry is «N-р хувилбар»; never «3 цаг» (reads as three hours), not «Харьцангуй». Days in an entry are bare labels: «Баасан, Бямба 07:00»; a long entry «Өнөөдөр 14:00–16:00 болон өөр 5 хугацаа» |
| equal departures | эдгээрийн алинд нь гарсан ч адилхан | the same for hours and days: «Эдгээрийн алинд нь гарсан ч адилхан: цаг агаарын хувьд анхаарах зүйлгүй, …», or «Эдгээрийн алинд нь гарсан ч адилхан тохиромжтой.» when nothing else is shared; never «Аль цагт нь» for days |
| weather event tiers | цаг агаарын анхаарах үзэгдэл; цаг агаарын аюултай үзэгдэл | ЦУОШГ's «үзэгдэл» with «тохиолдох»; one name per tier, never «онцгой». The all-clear is «анхаарах зүйл»: «Урьдчилсан мэдээгээр замд цаг агаарын хувьд анхаарах зүйл байхгүй.»; partial coverage «Урьдчилсан мэдээ хамрах …-т цаг агаарын хувьд анхаарах зүйл байхгүй.»; more events «Мөн замд … тохиолдоно.»; a departure reason «Аюултай үзэгдэлтэй үед 40 мин, их хүйтэнд 2 цаг, …» or «цаг агаарын хувьд анхаарах зүйлгүй»; the strip «Замд харанхуй болохгүй, цаг агаарын хувьд анхаарах зүйл байхгүй.»; the rule «Замд цаг агаарын аюултай үзэгдэл тохиолдвол тохиромжгүй. Анхаарах үзэгдэл тохиолдох, … бол дунд зэрэг.». Never «нөхцөл таарахгүй»: it is the fixed phrase for "conditions are unsuitable" and reads the wrong way round |
| along the route | замын дагуух | «Замын дагуух агаарын температур», «Замын дагуух даваанууд»; never the calque «замд таарах» |
| an event starts / ends | (timeline rows) | «Салхи ширүүснэ» / «Салхи эрс ширүүснэ» (severe) / «Салхи намдана», «Цас орж эхэлнэ» / «Цас орохоо болино», «Их хүйтэн эхэлнэ» / «Хүйтэн суларна», «Үзэгдэх орчин муудна» / «Үзэгдэх орчин эрс муудна» / «Үзэгдэх орчин сайжирна», «Харанхуй болно» / «Үүр цайна»; a peak on an edge row «Салхи ширүүснэ, 24 м/с хүртэл»; never «маш хүчтэй ширүүснэ», «… муу эхэлнэ», «… дуусна», nor «үе үе» on an edge row (each piece has its own rows) |
| a long trip | зогсолтгүй явахаар тооцсон | under the summary's numbers: «Зогсолтгүй явахаар тооцсон. Ийм урт замд хоноглох тул үүнээс хожуу хүрнэ.» |
| the planner page | аялал төлөвлөх хуудас | wordmark label «Замч, аялал төлөвлөх хуудас»; links «Аялал төлөвлөх хуудас руу буцах» |
| about page | Замчийн тухай | header link and tab title; never the bare «Тухай» |
| rate limit | хэт олон хүсэлт ирсэн | «Урьдчилсан мэдээний үйлчилгээнд хэт олон хүсэлт ирсэн тул түр хариу өгөхгүй байна.»; daily: «…маргааш хүртэл хариу өгөхгүй.» with no retry button; never «хүсэлтийн хязгаарт хүрсэн» |
| poor visibility | үзэгдэх орчин муу | |
| pass | даваа | |
| sunrise / sunset | нар мандах / нар жаргах | |
| elevation | далайн түвшнээс дээш өндөр | short: «өндөр» |
| offline | интернэт холболтгүй | |
| airport | нисэх буудал | subtitle noun, only when the name lacks it |
| protected area | тусгай хамгаалалттай газар | or its own category: «байгалийн цогцолборт газар», «дархан цаазат газар», «дурсгалт газар», «байгалийн нөөц газар» |
| road network (download) | замын сүлжээ | progress with one decimal on both sides: «1.0 / 1.9 МБ» |

## Honesty lines (keep the substance; wording may be improved)

- Fuel: «Зөвхөн OpenStreetMap дээр бүртгэгдсэн станцуудыг харуулна. Бодит
  байдал дээр илүү олон эсвэл цөөн байж болно.»
- Forecast: «Урьдчилсан мэдээ нь загварын тооцоо. Цаг уур, орчны шинжилгээний
  газрын албан ёсны сэрэмжлүүлгийг орлохгүй.»
- Times: «Замд явах хугацааг замын ангилал, хучилтаас хамааруулан ойролцоогоор
  тооцсон. Цас, мөстөлт, замын эвдрэл хугацааг уртасгана.»
- Coverage: «Урьдчилсан мэдээ 4 хоногийн дотор л гардаг. Түүнээс хойших хэсэгт
  цаг агаарыг харуулахгүй.»
