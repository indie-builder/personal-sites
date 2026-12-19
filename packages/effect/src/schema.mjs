import { Schema } from "effect";

function isHttpUrl(value) {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
}

export const UrlString = Schema.String.pipe(
  Schema.check(Schema.makeFilter(isHttpUrl, { message: "Invalid HTTP(S) URL" })),
);

function validDate(value) {
  const date = value.slice(0, 10);
  return (
    Number.isFinite(Date.parse(value)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
  );
}
export const UtcDateTimeString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)),
  Schema.check(Schema.makeFilter(validDate)),
);
export const DateTimeString = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/u)),
  Schema.check(Schema.makeFilter(validDate)),
);
