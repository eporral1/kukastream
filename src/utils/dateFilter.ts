/**
 * Date filtering and timezone formatting utilities.
 * Only data from October 2026 onwards is displayed throughout the application.
 */

// October 1, 2026 00:00:00 UTC
export const OCT_2026_TIMESTAMP = new Date('2026-10-01T00:00:00Z').getTime();

/**
 * Validates whether a given date string or timestamp is in or after October 2026.
 * Returns true if >= 2026-10-01, false otherwise.
 */
export function isOctober2026OrLater(dateStr?: string | null | Date): boolean {
  if (!dateStr) return false;

  if (dateStr instanceof Date) {
    return dateStr.getTime() >= OCT_2026_TIMESTAMP;
  }

  const str = String(dateStr).trim();
  if (!str) return false;

  // Direct regex match for YYYY-MM
  const match = str.match(/^(\d{4})[-/](\d{1,2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    if (year > 2026) return true;
    if (year < 2026) return false;
    return month >= 10;
  }

  // Parse ISO or standard string
  try {
    const normalized = str.includes('T') ? str : str.replace(' ', 'T');
    const parsed = new Date(normalized);
    if (!isNaN(parsed.getTime())) {
      return parsed.getTime() >= OCT_2026_TIMESTAMP;
    }
  } catch {
    // fallback below
  }

  return false;
}

/**
 * Formats a timestamp from the database into Argentine Time (HH:MM).
 *
 * Background: The scraper inserts Argentine local time (GMT-3) directly into PostgreSQL
 * without timezone information (e.g. "2026-10-30 11:40:00").
 * When serialized over JSON, node-postgres/Vercel serializes it with 'Z' ("2026-10-30T11:40:00.000Z").
 * If client-side JavaScript calls `new Date(...).getHours()` in an Argentine browser (GMT-3),
 * JavaScript subtracts 3 hours a second time (e.g. 11:40 -> 08:40), resulting in "3 horas menos".
 *
 * This function extracts the actual Argentine hour and minute stored in the database.
 */
export function formatArgentinaTime(dateStr?: string | null | Date | number): string {
  if (!dateStr) return '--:--';
  if (dateStr instanceof Date) {
    return `${dateStr.getHours().toString().padStart(2, '0')}:${dateStr.getMinutes().toString().padStart(2, '0')}`;
  }
  const str = String(dateStr).trim();

  // 1. Direct regex match on "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD HH:MM"
  const timeMatch = str.match(/(?:T|\s)(\d{1,2}):(\d{2})/);
  if (timeMatch) {
    return `${timeMatch[1].padStart(2, '0')}:${timeMatch[2].padStart(2, '0')}`;
  }

  // 2. Pure "HH:MM"
  if (/^\d{1,2}:\d{2}$/.test(str)) {
    const [h, m] = str.split(':');
    return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
  }

  // 3. Fallback date parse
  try {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
    }
  } catch {
    // fallback
  }

  return '--:--';
}

/**
 * Formats full date and time for display in Argentina (e.g., "30/10/2026 10:03 hs" or "10:03 hs")
 */
export function formatArgentinaDateTime(dateStr?: string | null): string {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  const time = formatArgentinaTime(str);
  const dateMatch = str.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);

  if (dateMatch && time !== '--:--') {
    const [, year, month, day] = dateMatch;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year} ${time} hs`;
  }

  if (time !== '--:--') {
    return `${time} hs`;
  }

  return str;
}

/**
 * Formats a DB timestamp into Argentine Time with seconds (HH:MM:SS).
 */
export function formatArgentinaTimeWithSeconds(dateStr?: string | null | Date | number): string {
  if (!dateStr) return '--:--:--';
  if (dateStr instanceof Date) {
    return `${dateStr.getHours().toString().padStart(2, '0')}:${dateStr.getMinutes().toString().padStart(2, '0')}:${dateStr.getSeconds().toString().padStart(2, '0')}`;
  }
  const str = String(dateStr).trim();

  const timeMatch = str.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (timeMatch) {
    const ss = timeMatch[3] !== undefined ? timeMatch[3] : '00';
    return `${timeMatch[1].padStart(2, '0')}:${timeMatch[2].padStart(2, '0')}:${ss.padStart(2, '0')}`;
  }

  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(str)) {
    const [h, m, s = '00'] = str.split(':');
    return `${h.padStart(2, '0')}:${m.padStart(2, '0')}:${s.padStart(2, '0')}`;
  }

  try {
    const d = new Date(str);
    if (!isNaN(d.getTime())) {
      return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}:${d.getUTCSeconds().toString().padStart(2, '0')}`;
    }
  } catch {
    // fallback
  }

  return '--:--:--';
}

/**
 * Formats full date and time with seconds for display in Argentina (e.g., "30/10/2026 10:03:15 hs")
 */
export function formatArgentinaDateTimeWithSeconds(dateStr?: string | null): string {
  if (!dateStr) return '';
  const str = String(dateStr).trim();
  const time = formatArgentinaTimeWithSeconds(str);
  const dateMatch = str.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);

  if (dateMatch && time !== '--:--:--') {
    const [, year, month, day] = dateMatch;
    return `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year} ${time} hs`;
  }

  if (time !== '--:--:--') {
    return `${time} hs`;
  }

  return str;
}

/**
 * Converts a UTC timestamp from the database (such as `live.actual_start` from YouTube API)
 * into GMT-3 (Argentina local time) with seconds: "DD/MM/YYYY HH:MM:SS hs".
 */
export function formatUtcToGmt3DateTimeWithSeconds(dateStr?: string | null | Date): string {
  if (!dateStr) return '';
  let utcMs: number | null = null;

  if (dateStr instanceof Date) {
    utcMs = isNaN(dateStr.getTime()) ? null : dateStr.getTime();
  } else {
    const str = String(dateStr).trim();
    if (!str) return '';
    const match = str.match(
      /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
    );
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10);
      const day = parseInt(match[3], 10);
      const hour = match[4] !== undefined ? parseInt(match[4], 10) : 0;
      const minute = match[5] !== undefined ? parseInt(match[5], 10) : 0;
      const second = match[6] !== undefined ? parseInt(match[6], 10) : 0;
      utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    } else {
      const parsed = new Date(str).getTime();
      if (!isNaN(parsed)) utcMs = parsed;
    }
  }

  if (utcMs === null) return String(dateStr);

  // Subtract 3 hours for GMT-3
  const gmt3Date = new Date(utcMs - 3 * 3600 * 1000);
  const dd = String(gmt3Date.getUTCDate()).padStart(2, '0');
  const mm = String(gmt3Date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = gmt3Date.getUTCFullYear();
  const hh = String(gmt3Date.getUTCHours()).padStart(2, '0');
  const min = String(gmt3Date.getUTCMinutes()).padStart(2, '0');
  const ss = String(gmt3Date.getUTCSeconds()).padStart(2, '0');

  return `${dd}/${mm}/${yyyy} ${hh}:${min}:${ss} hs`;
}

/**
 * Converts a UTC timestamp from the database into Argentina local time (GMT-3)
 * using IANA timeZone 'America/Argentina/Buenos_Aires' via Intl.DateTimeFormat
 * so any daylight saving time (DST) rules are automatically respected.
 * Output format: "DD/MM/YYYY HH:MM hs".
 */
export function formatUtcToArgentinaDateTime(dateStr?: string | null | Date): string {
  if (!dateStr) return '';
  let utcMs: number | null = null;

  if (dateStr instanceof Date) {
    utcMs = isNaN(dateStr.getTime()) ? null : dateStr.getTime();
  } else {
    const str = String(dateStr).trim();
    if (!str) return '';
    const match = str.match(
      /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
    );
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10);
      const day = parseInt(match[3], 10);
      const hour = match[4] !== undefined ? parseInt(match[4], 10) : 0;
      const minute = match[5] !== undefined ? parseInt(match[5], 10) : 0;
      const second = match[6] !== undefined ? parseInt(match[6], 10) : 0;
      utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    } else {
      const parsed = new Date(str).getTime();
      if (!isNaN(parsed)) utcMs = parsed;
    }
  }

  if (utcMs === null) return String(dateStr);

  try {
    const formatter = new Intl.DateTimeFormat('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(new Date(utcMs));
    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = part.value;
      }
    }
    const dd = (map.day || '01').padStart(2, '0');
    const mm = (map.month || '01').padStart(2, '0');
    const yyyy = map.year || '2026';
    const hh = (map.hour === '24' ? '00' : map.hour || '00').padStart(2, '0');
    const min = (map.minute || '00').padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min} hs`;
  } catch {
    const gmt3Date = new Date(utcMs - 3 * 3600 * 1000);
    const dd = String(gmt3Date.getUTCDate()).padStart(2, '0');
    const mm = String(gmt3Date.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = gmt3Date.getUTCFullYear();
    const hh = String(gmt3Date.getUTCHours()).padStart(2, '0');
    const min = String(gmt3Date.getUTCMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min} hs`;
  }
}

