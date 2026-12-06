/**
 * #/tuhai — what Замч does and how, rendered from the real constants
 * (speed table, hazard thresholds) and the data build's meta.json.
 */

import { useEffect, useState } from 'preact/hooks';
import type { DataMeta, RoadClassName } from '../../contracts';
import { getMeta } from '../../app/services';
import { lastPlannerHash } from '../../app/router';
import { HAZARD_THRESHOLDS } from '../../forecast';
import { PAVED_PROFILE_PENALTY, SPEED_TABLE } from '../../routing/speeds';
import {
  formatInt,
  formatMB,
  formatSnow,
  formatTemp,
  formatWind,
  hazardName,
  NBSP,
} from '../../lib/format';
import { FUEL_HONESTY } from '../planner/results/Fuel';
import { FORECAST_HONESTY, TIMES_HONESTY } from '../planner/results/Results';
import { COVERAGE_LINE } from '../planner/results/Summary';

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

const T = HAZARD_THRESHOLDS;
const num = (n: number) => String(n);

export function AboutPage() {
  const [meta, setMeta] = useState<DataMeta | null>(null);
  const [metaFailed, setMetaFailed] = useState(false);
  useEffect(() => {
    getMeta()
      .then(setMeta)
      .catch(() => setMetaFailed(true));
  }, []);

  return (
    <article class="page about">
      <h1>Тухай</h1>
      <p class="about__lead">
        Замч Монгол орны аль ч хоёр газрын хооронд машинаар явах замыг олж, аяллыг цаг хугацаанд нь буулгадаг: хэдэн
        цагт хаана явж байх, тэр үед тэр газар ямар цаг агаартай байх, хэзээ харанхуй болох, шатахуун түгээх станц
        хаана байгаа, аль цагт гарвал дээр болохыг харуулна.
      </p>

      <section aria-labelledby="ab-route">
        <h2 id="ab-route">Зам тооцох арга</h2>
        <p>
          Замыг OpenStreetMap-ийн замын сүлжээн дээр таны утсан дотор тооцно. Замын сүлжээг
          {meta ? ` (${formatMB(meta.files.graph.bytes)})` : ''} нэг удаа татаж авсны дараа интернэтгүй үед ч зам олно.
        </p>
        <p>
          Явах хугацааг замын ангилал, хучилт бүрийн дундаж хурдаар тооцно. Энэ нь хурдны хязгаар биш, тухайн төрлийн
          замаар энгийн суудлын машин бүхэл бүтэн хэсгийг дунджаар ямар хурдтай туулдгийг илэрхийлнэ. Зогсолт,
          түгжрэлийг тооцохгүй.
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
                  <th scope="row">
                    {ROAD_NAMES[k]}
                    <span class="table__osm">highway={k}</span>
                  </th>
                  <td class="num">{SPEED_TABLE[k].paved}</td>
                  <td class="num">{SPEED_TABLE[k].unpaved}</td>
                  <td class="num">{SPEED_TABLE[k].unknown}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          «Хатуу хучилттай замаар» сонголт шороон замаар явах нэг цагийг хатуу хучилттай замын{' '}
          {num(PAVED_PROFILE_PENALTY.unpaved)} цагтай, хучилт нь тодорхойгүй замын нэг цагийг{' '}
          {num(PAVED_PROFILE_PENALTY.unknown)} цагтай адилтган үнэлдэг. Ингэснээр арай урт ч гэсэн хатуу хучилттай
          замыг сонгоно. Харуулах хугацаа нь энэ үнэлгээ биш, бодит явах хугацаа хэвээр.
        </p>
      </section>

      <section aria-labelledby="ab-wx">
        <h2 id="ab-wx">Цаг агаар</h2>
        <p>
          Замын дагуу ойролцоогоор 30{NBSP}км тутамд цэг сонгож, Open-Meteo-оос цаг тутмын урьдчилсан мэдээг нэг
          хүсэлтээр авна. Цэг бүрт хэдэн цагт хүрэхийг тооцоод, тэр цагийн температур, салхи, цас, үзэгдэх орчныг
          харуулна. Аюулыг доорх босгоор тодорхойлно.
        </p>
        <div class="table-wrap">
          <table class="table table--wide">
            <caption>Цаг агаарын босго</caption>
            <thead>
              <tr>
                <th scope="col">Үзэгдэл</th>
                <th scope="col">Анхааруулна</th>
                <th scope="col">Аюултай</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{hazardName('cold')}</th>
                <td>агаарын температур {formatTemp(T.cold.tempC)} ба түүнээс хүйтэн</td>
                <td>{formatTemp(T.cold.severeTempC)} ба түүнээс хүйтэн</td>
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
                <td>үзэгдэх орчин {formatInt(T.visibility.m)}{NBSP}м хүрэхгүй</td>
                <td>{formatInt(T.visibility.severeM)}{NBSP}м хүрэхгүй</td>
              </tr>
              <tr>
                <th scope="row">{hazardName('dark')}</th>
                <td colSpan={2}>
                  нар тэнгэрийн хаяанаас доош {num(-T.dark.sunAltitudeDeg)}° ба түүнээс илүү орсон үе: иргэний
                  бүрэнхий дууссанаас үүр цайх хүртэл
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Эдгээр нь Замчийн өөрийн, жолоочид зориулсан босго. Цаг агаарын загвар салхины ширүүсэлт, хөндийн хүйтнийг
          зөөлрүүлж тооцдог тул зарим босгыг албан ёсны сэрэмжлүүлгийнхээс доогуур тогтоосон.
        </p>
        <h3>Харанхуй</h3>
        <p>
          Нарны байрлалыг утсан дээрээ одон орны томьёогоор (NOAA) тооцдог тул интернэтгүй үед ч хэзээ харанхуй
          болохыг харуулна.
        </p>
        <h3>Хэзээ гарвал дээр вэ</h3>
        <p>
          Урьдчилсан мэдээний хугацаанд цаг тутамд гарвал замд юутай таарахыг тооцож, аюултай нөхцөлд, аюулын бусад
          нөхцөлд, харанхуйд явах хугацаагаар нь эрэмбэлнэ. Шөнө дунд гарах нь бага зэрэг сул үнэлгээ авна.
        </p>
      </section>

      <section aria-labelledby="ab-src">
        <h2 id="ab-src">Мэдээллийн эх сурвалж</h2>
        <dl class="about__sources">
          <dt>Зам, суурин газар, шатахуун түгээх станц, даваа</dt>
          <dd>
            OpenStreetMap
            {meta ? (
              <>
                . Мэдээллийн огноо: <span class="num">{meta.osmTimestamp.slice(0, 10)}</span>.{' '}
                <span class="num">{formatInt(meta.counts.roadKm)}</span>
                {NBSP}км зам, <span class="num">{formatInt(meta.counts.places)}</span> газрын нэр,{' '}
                <span class="num">{formatInt(meta.counts.fuel)}</span> шатахуун түгээх станц. Боловсруулсан:{' '}
                <span class="num">{meta.builtAt.slice(0, 10)}</span>.
              </>
            ) : metaFailed ? (
              '. Мэдээллийн огноог одоогоор ачаалж чадсангүй.'
            ) : (
              '.'
            )}
          </dd>
          <dt>Цаг агаарын урьдчилсан мэдээ</dt>
          <dd>
            <a href="https://open-meteo.com/" target="_blank" rel="noopener">
              Open-Meteo
            </a>
            , олон улсын цаг агаарын загваруудын тооцоо, цаг тутмаар, 4 хоногийн хугацаатай.
          </dd>
          <dt>Нар мандах, жаргах, бүрэнхий</dt>
          <dd>Утсан дээр тооцно.</dd>
          <dt>Газрын зураг</dt>
          <dd>
            <a href="https://openfreemap.org" target="_blank" rel="noopener">
              OpenFreeMap
            </a>{' '}
            (OpenMapTiles), Замчийн өөрийн загвараар. Газрын нэрсийг манай газрын нэрсийн жагсаалтаас бичдэг.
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
          <a href="https://www.tsag-agaar.gov.mn/" target="_blank" rel="noopener">
            tsag-agaar.gov.mn
          </a>{' '}
          сайтаас шалгана уу.
        </p>
      </section>

      <section aria-labelledby="ab-priv">
        <h2 id="ab-priv">Нууцлал</h2>
        <ul class="about__list">
          <li>Бүртгэл, нэвтрэлт байхгүй. Хэрэглээний статистик, зар сурталчилгааны мөрдөгч ашигладаггүй.</li>
          <li>
            Зам тооцоолол бүхэлдээ таны утсан дээр явагдана. Таны байршил утаснаас гарахгүй. Ганц үл хамаарах зүйл:
            урьдчилсан мэдээ авахын тулд замын дагуух цэгүүдийн координатыг, эхлэх цэгийг оролцуулан, Open-Meteo руу
            илгээнэ.
          </li>
          <li>
            Газрын зургийн хэсгүүдийг OpenFreeMap-аас татдаг тул тэд таны харж буй газрын хэсгийг мэдэх боломжтой.
          </li>
          <li>Сүүлд хайсан аяллуудыг зөвхөн энэ хөтөчид хадгална.</li>
          <li>
            Хуваалцах холбоос эхлэх, хүрэх цэгийг агуулна. «Миний байршил»-аас эхэлсэн бол холбоост таны байршил
            ойролцоогоор 10{NBSP}м нарийвчлалтай орно.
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
        <a href={lastPlannerHash()}>Зам төлөвлөх хуудас руу очих</a>
      </p>
    </article>
  );
}
