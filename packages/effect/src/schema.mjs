import { Schema } from "effect";

function isHttpUrl(value) {
  if (value.startsWith("https://") || value.startsWith("http://")) {
    return URL.canParse(value);
  }
  const parsed = URL.parse(value);
  return parsed !== null && (parsed.protocol === "http:" || parsed.protocol === "https:");
}

export const UrlString = Schema.String.pipe(
  Schema.check(Schema.makeFilter(isHttpUrl, { message: "Invalid HTTP(S) URL" })),
);

const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function twoDigits(value, index) {
  return (value.charCodeAt(index) - 48) * 10 + (value.charCodeAt(index + 1) - 48);
}

// Runs after isPattern has matched YYYY-MM-DDTHH:MM:SS(.frac)?(Z|[+-]HH:?MM).
function validDate(value) {
  const year = twoDigits(value, 0) * 100 + twoDigits(value, 2);
  const month = twoDigits(value, 5);
  if (month < 1 || month > 12) return false;
  const day = twoDigits(value, 8);
  const maxDay = month === 2 && ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0) ? 29 : DAYS_IN_MONTH[month];
  if (day < 1 || day > maxDay) return false;

  const hour = twoDigits(value, 11);
  const minute = twoDigits(value, 14);
  const second = twoDigits(value, 17);
  if (minute > 59 || second > 59 || hour > 24) return false;
  if (hour === 24) {
    if (minute !== 0 || second !== 0) return false;
    if (value.charCodeAt(19) === 46) {
      for (let i = 20; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 48 || code > 57) break;
        if (code !== 48) return false;
      }
    }
  }

  if (value.charCodeAt(value.length - 1) !== 90) {
    const tzMin = twoDigits(value, value.length - 2);
    const hasColon = value.charCodeAt(value.length - 3) === 58;
    const tzHour = twoDigits(value, value.length - (hasColon ? 5 : 4));
    if (tzHour > 23 || tzMin > 59) return false;
  }
  return true;
}
export const UtcDateTimeString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)),
  Schema.check(Schema.makeFilter(validDate)),
);
export const DateTimeString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/u)),
  Schema.check(Schema.makeFilter(validDate)),
);
