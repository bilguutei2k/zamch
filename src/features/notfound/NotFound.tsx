import { lastPlannerHash } from '../../app/router';

export function NotFound() {
  return (
    <article class="page">
      <h1>Хуудас олдсонгүй</h1>
      <p>Энэ хаягаар хуудас байхгүй. Холбоос буруу бичигдсэн эсвэл хуучирсан байж болно.</p>
      <p>
        <a href={lastPlannerHash()}>Зам төлөвлөх хуудас руу очих</a>
      </p>
    </article>
  );
}
