/**
 * #/tuhai — what Замч does and how, rendered from the real constants (speed
 * table and settlement caps, hazard thresholds, forecast sampling, departure
 * scoring) and the data build's meta.json.
 */

import { useEffect, useState } from 'preact/hooks';
import type { DataMeta, RoadClassName } from '../../contracts';
import { getMeta } from '../../app/services';
import { lastPlannerHash } from '../../app/router';
import {
  DEPARTURE_SCORE,
  ELEVATION_BATCH,
  ELEVATION_SPACING_M,
  HAZARD_THRESHOLDS,
  LONG_TRIP_S,
  SAMPLE_MAX_POINTS,
  SAMPLE_SPACING_M,
} from '../../forecast';
import { PAVED_PROFILE_PENALTY, SPEED_TABLE, URBAN_CAP_KMH } from '../../routing/speeds';
import {
  formatDuration,
  formatInt,
  formatIsoDate,
  formatMB,
  formatSnow,
  formatTemp,
  formatWind,
  hazardName,
  NBSP,
} from '../../lib/format';
import { dateGenitive } from '../planner/copy';
import { FUEL_HONESTY } from '../planner/results/Fuel';
import { FORECAST_HONESTY, TIMES_HONESTY } from '../planner/results/Results';
import { COVERAGE_LINE } from '../planner/results/Summary';
import './about.css';

const ROAD_NAMES: Record<RoadClassName, string> = {
  motorway: 'Хурдны зам',
  trunk: 'Улсын чанартай гол зам',
  primary: 'Үндсэн зам',
  secondary: 'Туслах зам',
  tertiary: 'Орон нутгийн зам',
  unclassified: 'Ангилалгүй зам',
  track: 'Хээрийн зам',
  residential: 'Суурин доторх гудамж',
  service: 'Үйлчилгээний зам',
  living_street: 'Явган зорчигчийн давуу эрхтэй гудамж',
  road: 'Ангилал тодорхойгүй зам',
};

/** The official forecaster. https://www.tsag-agaar.gov.mn fails TLS; the bare domain is valid. */
const NAMEM_URL = 'https://tsag-agaar.gov.mn/';

const T = HAZARD_THRESHOLDS;
const num = (n: number) => String(n);
const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

export function AboutPage() {
  const [meta, setMeta] = useState<DataMeta | null>(null);
  const [metaFailed, setMetaFailed] = useState(false);
  useEffect(() => {
    getMeta()
      .then(setMeta)
      .catch(() => setMetaFailed(true));
  }, []);

  const osmDate = meta ? formatIsoDate(meta.osmTimestamp) : null;
  const builtDate = meta ? formatIsoDate(meta.builtAt) : null;

  return (
    <article class="page about">
      <h1>Замчийн тухай</h1>
      <p class="about__lead">
        Замч Монголын аль ч хоёр газрын хооронд машинаар явах замыг олоод, хэдэн цагт хаана явж байхыг тооцоолно.
        Тэр үед тэнд ямар цаг агаар байх, хэзээ харанхуй болох, шатахуун түгээх станц хаана байгаа, хэдэн цагт
        гарвал дээр болохыг харуулна.
      </p>

      <section aria-labelledby="ab-route">
        <h2 id="ab-route">Зам тооцоолох арга</h2>
        <p>
          Замыг OpenStreetMap-ийн замын сүлжээгээр таны төхөөрөмж дээр тооцоолно. Замын сүлжээг
          {meta ? ` (${formatMB(meta.files.graph.bytes)})` : ''} нэг удаа татсаны дараа интернэтгүй үед ч зам олно.
          Замын мэдээлэл долоо хоног бүр шинэчлэгддэг тул долоо хоногт нэг удаа шинийг нь татна.
        </p>
        <p>
          Явах хугацааг замын ангилал, хучилт бүрийн дундаж хурдаар тооцоолно. Эдгээр хурд хэмжилтээс гаргасан тоо ч
          биш, хурдны хязгаар ч биш: суудлын энгийн машин тухайн төрлийн замаар урт зайд дунджаар ийм хурдтай явна
          гэж Замч тооцсон ойролцоо хурд. Замд зогсох хугацааг оруулаагүй.
        </p>
        <div class="table-wrap">
          <table class="table">
            <caption>Дундаж хурд, км/ц</caption>
            <thead>
              <tr>
                <th scope="col">Замын ангилал</th>
                <th scope="col" class="num">
                  Хатуу хучилт
                </th>
                <th scope="col" class="num">
                  Шороон
                </th>
                <th scope="col" class="num">
                  Тодорхойгүй
                </th>
              </tr>
            </thead>
            <tbody>
              {(Object.keys(SPEED_TABLE) as RoadClassName[]).map((k) => (
                <tr key={k}>
                  <th scope="row">{ROAD_NAMES[k]}</th>
                  <td class="num">{SPEED_TABLE[k].paved}</td>
                  <td class="num">{SPEED_TABLE[k].unpaved}</td>
                  <td class="num">{SPEED_TABLE[k].unknown}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Суурин газрын барилгажсан хэсэгт аль ч замын дундаж хурдыг{' '}
          <span class="num">
            {URBAN_CAP_KMH.builtUp}
            {NBSP}км/ц
          </span>
          -аас, Улаанбаатар хотод{' '}
          <span class="num">
            {URBAN_CAP_KMH.capital}
            {NBSP}км/ц
          </span>
          -аас илүүгээр тооцоолохгүй: хотын гол замын түгжрэл, гэрлэн дохио, суурин дундуур өнгөрөх замд явган хүн,
          мал, уулзвар, хурд сааруулагч байдгийг харгалзсан. Замын ангилал, хучилт, барилгажсан хэсгийн хил
          хязгаарыг OpenStreetMap-ээс авсан.
        </p>
        <p>
          OpenStreetMap-д хучилт нь тэмдэглэгдээгүй улсын чанартай гол замын хэсэг{' '}
          <span class="num">40{NBSP}км</span>, үндсэн замын хэсэг <span class="num">25{NBSP}км</span> хүртэл урт
          бөгөөд хоёр үзүүрээрээ ижил дугаартай (дугааргүй бол ижил нэртэй) хатуу хучилттай замд залгаж байвал
          түүнийг хатуу хучилттай гэж тооцно.
        </p>
        <p>
          «Хатуу хучилттай замаар» сонголт шороон замаар явах нэг цагийг хатуу хучилттай замын{' '}
          {num(PAVED_PROFILE_PENALTY.unpaved)} цагтай, хучилт нь тодорхойгүй замын нэг цагийг{' '}
          {num(PAVED_PROFILE_PENALTY.unknown)} цагтай адилтган үнэлдэг. Ингэснээр арай урт ч гэсэн хатуу хучилттай
          замыг сонгоно. Харин дэлгэцэнд харуулах хугацаа нь энэ үнэлгээ биш, дээрх хурдаар тооцоолсон явах хугацаа.
        </p>
      </section>

      <section aria-labelledby="ab-wx">
        <h2 id="ab-wx">Цаг агаар</h2>
        <p>
          Замын дагуу ойролцоогоор {formatInt(SAMPLE_SPACING_M / 1000)}
          {NBSP}км тутамд, хамгийн ихдээ {SAMPLE_MAX_POINTS} цэг сонгож, Open-Meteo-гоос цаг тутмын урьдчилсан
          мэдээг нэг хүсэлтээр авна. Цэг бүрт хэдэн цагт хүрэхийг тооцоолоод, тэр цагийн температур, салхи, цас,
          үзэгдэх орчныг харуулна. Анхаарах болон аюултай үзэгдлийг доорх босгоор тодорхойлно.
        </p>
        <div class="table-wrap">
          <table class="table table--wide">
            <caption>Цаг агаарын босго</caption>
            <thead>
              <tr>
                <th scope="col">Үзэгдэл</th>
                <th scope="col">Анхаарах</th>
                <th scope="col">Аюултай</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{hazardName('cold')}</th>
                <td>агаарын температур {formatTemp(T.cold.tempC)} буюу түүнээс хүйтэн</td>
                <td>{formatTemp(T.cold.severeTempC)} буюу түүнээс хүйтэн</td>
              </tr>
              <tr>
                <th scope="row">{hazardName('wind')}</th>
                <td>салхи ширүүсэхдээ {formatWind(T.wind.gustMs)} буюу түүнээс их</td>
                <td>{formatWind(T.wind.severeGustMs)} буюу түүнээс их</td>
              </tr>
              <tr>
                <th scope="row">{hazardName('snow')}</th>
                <td>цагт {formatSnow(T.snow.cmPerHour)} буюу түүнээс их цас</td>
                <td>цагт {formatSnow(T.snow.severeCmPerHour)} буюу түүнээс их</td>
              </tr>
              <tr>
                <th scope="row">{hazardName('blizzard')}</th>
                <td>
                  цас орж байхад (цагт {formatSnow(T.blizzard.fallingSnowCmPerHour)} буюу түүнээс их) салхи
                  ширүүсэхдээ {formatWind(T.blizzard.gustMs)} хүрэх, эсвэл газар{' '}
                  {formatSnow(T.blizzard.lyingSnowM * 100)} буюу түүнээс зузаан цастай үед салхи ширүүсэхдээ{' '}
                  {formatWind(T.blizzard.lyingSnowGustMs)} хүрэх
                </td>
                <td>
                  салхи ширүүсэхдээ {formatWind(T.blizzard.severeGustMs)} хүрэх, эсвэл их цас дагалдах
                </td>
              </tr>
              <tr>
                <th scope="row">{hazardName('visibility')}</th>
                <td>
                  үзэгдэх орчин {formatInt(T.visibility.m)}
                  {NBSP}м хүрэхгүй
                </td>
                <td>
                  {formatInt(T.visibility.severeM)}
                  {NBSP}м хүрэхгүй
                </td>
              </tr>
              <tr>
                <th scope="row">{hazardName('dark')}</th>
                <td colSpan={2}>
                  нар тэнгэрийн хаяанаас доош {num(-T.dark.sunAltitudeDeg)}° буюу түүнээс илүү орсон үе: иргэний
                  бүрэнхий дууссанаас үүр цайх хүртэл
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Эдгээр нь Замчийн өөрийн, жолоочид зориулсан босго. Цаг агаарын загвар салхины ширүүсэлт, хөндийн хүйтнийг
          зөөлрүүлж тооцоолдог тул зарим босгыг албан ёсны сэрэмжлүүлгийнхээс доогуур тогтоосон.
        </p>
        <h3>Харанхуй</h3>
        <p>
          Нарны байрлалыг таны төхөөрөмж дээр одон орны томьёогоор тооцоолдог тул интернэтгүй үед ч хэзээ харанхуй
          болохыг харуулна.
        </p>
        <h3>Өндөр ба температур</h3>
        <p>
          Замын дагуух газрын өндрийг Open-Meteo-гийн өндрийн загвараас ойролцоогоор{' '}
          <span class="num">
            {formatInt(ELEVATION_SPACING_M / 1000)}
            {NBSP}км
          </span>{' '}
          тутамд, даваа бүрийн өндрийг тухайн давааны цэгээр авна. Нэг замд{' '}
          <span class="num">{ELEVATION_BATCH}</span> хүртэл цэг авдаг тул урт замд цэг хоорондын зай үүнээс их
          байна. Температурыг урьдчилсан мэдээний цэг бүрт тэр цэгт хүрэх цагийнхаар авна. Хоёр цэгийн хооронд
          температур зайн дагуу жигд өөрчлөгдөнө гэж үзэж зурна. Хамгийн хүйтэн, хамгийн дулаан температурыг
          урьдчилсан мэдээний цэг дээр нь, газрын нэртэй нь заана.
        </p>
        <h3>Хэзээ гарвал дээр вэ?</h3>
        <p>
          Урьдчилсан мэдээ хамрах хугацааны цаг бүрээр гарвал замд юу тохиолдохыг тооцоолоод, гарах цаг бүрийг
          гурван шатлалаар үнэлнэ. Замд цаг агаарын аюултай үзэгдэл тохиолдвол «тохиромжгүй». Анхаарах үзэгдэл
          тохиолдох, шөнө <span class="num">{pad2(DEPARTURE_SCORE.nightFromHour)}:00</span> цагаас хойш,{' '}
          <span class="num">{pad2(DEPARTURE_SCORE.nightToHour)}:00</span> цагаас өмнө гарах, эсвэл зогсолтгүй{' '}
          {num(LONG_TRIP_S / 3600)}
          {NBSP}цаг хүртэл явах замын талаас илүүг
          харанхуйд явах бол «дунд зэрэг». Эдгээрийн аль нь ч үгүй бол «тохиромжтой».
        </p>
        <p>
          Гарах цагуудыг эхлээд энэ үнэлгээгээр эрэмбэлнэ. Үнэлгээ ижил бол аюултай үзэгдэлтэй үед бага явах нь,
          дараа нь анхаарах үзэгдэлтэй үед бага явах нь, эцэст нь харанхуйд бага явах нь түрүүлнэ. Сүүлийн алхамд шөнө
          гарахыг харанхуйд {formatDuration(DEPARTURE_SCORE.nightDarkS)} илүү явсантай адил тооцно. Эдгээр бүх
          алхамд адил гарах цагуудыг жагсаалтад нэг хувилбар болгон харуулна.
        </p>
        <p>
          Зогсолтгүй {num(LONG_TRIP_S / 3600)}
          {NBSP}цагаас удаан явах замд харанхуйг үнэлгээ, эрэмбэд тооцохгүй: ийм
          замд хаа нэгтээ амарч хоноглох тул аль хэсгийг харанхуйд явахыг урьдчилж хэлэх боломжгүй. Харин цаг
          агаар, шөнө гарах эсэхийг тооцно.
        </p>
      </section>

      <section aria-labelledby="ab-src">
        <h2 id="ab-src">Мэдээллийн эх сурвалж</h2>
        <dl class="about__sources">
          <dt>Зам, суурин газар, шатахуун түгээх станц, даваа</dt>
          <dd>
            {/* «OpenStreetMap, 2026 оны 12-р сарын 6-ны байдлаар: 179 687 км зам, …»: no full stop before a number. */}
            OpenStreetMap
            {meta ? (
              <>
                {osmDate ? `, ${dateGenitive(osmDate)} байдлаар: ` : ': '}
                <span class="num">{formatInt(meta.counts.roadKm)}</span>
                {NBSP}км зам, <span class="num">{formatInt(meta.counts.places)}</span> газрын нэр,{' '}
                <span class="num">{formatInt(meta.counts.fuel)}</span> шатахуун түгээх станц.
                {builtDate && ` Боловсруулсан: ${builtDate}.`}
              </>
            ) : metaFailed ? (
              '. Мэдээллийн огноог одоогоор татаж чадсангүй.'
            ) : (
              '.'
            )}
          </dd>
          <dt>Цаг агаарын урьдчилсан мэдээ</dt>
          <dd>
            <a href="https://open-meteo.com/" target="_blank" rel="noopener">
              Open-Meteo
            </a>
            , олон улсын цаг агаарын загваруудын цаг тутмын тооцоо, ойрын <span class="num">4–5</span> хоногоор.
          </dd>
          <dt>Газрын өндөр</dt>
          <dd>
            <a href="https://open-meteo.com/en/docs/elevation-api" target="_blank" rel="noopener">
              Open-Meteo
            </a>
            -гийн өндрийн үйлчилгээ, Copernicus DEM GLO-90 загвар.
          </dd>
          <dt>Нар мандах, жаргах, бүрэнхий</dt>
          <dd>Төхөөрөмж дээр тооцоолно.</dd>
          <dt>Газрын зураг</dt>
          <dd>
            <a href="https://openfreemap.org" target="_blank" rel="noopener">
              OpenFreeMap
            </a>{' '}
            (OpenMapTiles), Замчийн өөрийн загвараар. Газрын нэрийг Замчийн өөрийн жагсаалтаас авч бичдэг.
          </dd>
        </dl>
      </section>

      <section aria-labelledby="ab-lim">
        <h2 id="ab-lim">Хязгаарлалт</h2>
        <ul class="about__list">
          <li>{TIMES_HONESTY}</li>
          <li>{FORECAST_HONESTY}</li>
          <li>{COVERAGE_LINE}</li>
          <li>{FUEL_HONESTY}</li>
          <li>
            Замын бодит байдал (цас, мөс, үер, засвар, хаалт), гарам, гүүрний нөхцөл OpenStreetMap-д байдаггүй тул
            тооцоонд орохгүй.
          </li>
        </ul>
        <p class="about__official">
          Аялахын өмнө Цаг уур, орчны шинжилгээний газрын албан ёсны урьдчилсан мэдээ, сэрэмжлүүлгийг{' '}
          <a href={NAMEM_URL} target="_blank" rel="noopener">
            tsag-agaar.gov.mn
          </a>{' '}
          сайтаас шалгана уу.
        </p>
      </section>

      <section aria-labelledby="ab-priv">
        <h2 id="ab-priv">Нууцлал</h2>
        <ul class="about__list">
          <li>
            Бүртгэл, нэвтрэлт байхгүй. Хэрэглээний статистик цуглуулдаггүй, зар сурталчилгааны зорилгоор хянадаггүй.
          </li>
          <li>
            Зам тооцоолол бүхэлдээ таны төхөөрөмж дээр явагдана. Таны байршил хоёр тохиолдолд төхөөрөмжөөс гардаг:
            урьдчилсан мэдээ, газрын өндрийг авахын тулд замын дагуух цэгүүдийн, тэр дундаа гарах, хүрэх цэгийн
            координатыг Open-Meteo руу илгээнэ; газрын зургийн хэсгүүдийг OpenFreeMap-ээс татдаг тул OpenFreeMap таны газрын зураг дээр харж буй
            хэсгийг мэдэх боломжтой.
          </li>
          <li>Сүүлд хайсан аяллыг зөвхөн энэ хөтөч дээр хадгална.</li>
          <li>
            Хуваалцах холбоосонд гарах, хүрэх цэг багтана. Аль нэг талбарт «Миний байршил» сонгосон бол холбоост
            таны байршил ойролцоогоор 10{NBSP}м нарийвчлалтай орно.
          </li>
        </ul>
      </section>

      <section aria-labelledby="ab-lic">
        <h2 id="ab-lic">Лиценз</h2>
        <ul class="about__list">
          <li>
            Газрын мэдээлэл ©{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
              OpenStreetMap-ийн оролцогчид
            </a>
            , Open Database License (ODbL) 1.0.
          </li>
          <li>
            Цаг агаарын мэдээлэл:{' '}
            <a href="https://open-meteo.com/" target="_blank" rel="noopener">
              Open-Meteo.com
            </a>
            ,{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">
              CC BY 4.0
            </a>
            .
          </li>
          <li>
            Газрын зургийн хэсгүүд:{' '}
            <a href="https://openfreemap.org" target="_blank" rel="noopener">
              OpenFreeMap
            </a>
            ,{' '}
            <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">
              © OpenMapTiles
            </a>
            .
          </li>
          <li>Газрын зураг харуулагч: MapLibre GL JS, BSD-3-Clause.</li>
          <li>Үсгийн хэлбэр: IBM Plex Sans, SIL Open Font License 1.1.</li>
        </ul>
      </section>

      <p class="about__back">
        <a href={lastPlannerHash()}>Аялал төлөвлөх хуудас руу буцах</a>
      </p>
    </article>
  );
}
