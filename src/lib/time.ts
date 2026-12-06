/**
 * Time handling. Mongolia has had no daylight saving time since 2017, so
 * fixed offsets are exact. All times in the app are shown in Ulaanbaatar time
 * unless a place is explicitly in the western zone.
 */

export const MINUTE = 60;
export const HOUR = 3600;
export const DAY = 86400;

/** Asia/Ulaanbaatar, UTC+8. */
export const UB_OFFSET_S = 8 * HOUR;
/** Asia/Hovd, UTC+7. tzdata: Bayan-Ölgii, Khovd, Uvs. */
export const HOVD_OFFSET_S = 7 * HOUR;
export const HOVD_AIMAGS: readonly string[] = ['Баян-Өлгий', 'Ховд', 'Увс'];

export function offsetForAimag(aimag: string | undefined): number {
  return aimag && HOVD_AIMAGS.includes(aimag) ? HOVD_OFFSET_S : UB_OFFSET_S;
}

export interface LocalParts {
  year: number;
  /** 1..12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
}

/** Calendar parts of a unix time at a fixed UTC offset (default Ulaanbaatar). */
export function localParts(unixS: number, offsetS: number = UB_OFFSET_S): LocalParts {
  const d = new Date((unixS + offsetS) * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}

/** Unix time for a wall-clock time at a fixed offset (default Ulaanbaatar). */
export function fromLocal(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  offsetS: number = UB_OFFSET_S,
): number {
  return Date.UTC(year, month - 1, day, hour, minute) / 1000 - offsetS;
}

/** Start of the local day containing unixS. */
export function startOfLocalDay(unixS: number, offsetS: number = UB_OFFSET_S): number {
  return Math.floor((unixS + offsetS) / DAY) * DAY - offsetS;
}

/** The next whole hour strictly after unixS. */
export function nextWholeHour(unixS: number): number {
  return Math.floor(unixS / HOUR) * HOUR + HOUR;
}

export function nowS(): number {
  return Math.floor(Date.now() / 1000);
}
