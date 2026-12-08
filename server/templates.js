/**
 * The templates that come with Notes and the dates they and the daily note
 * are written with. A built-in template is a text of the catalogs
 * (public/i18n, `template.<id>.name` and `.body`), so each language has its
 * own; a person's own ones are rows of `templates` (store.js). `{date}` in a
 * template's text becomes the day it is used, written out in the person's
 * language: the browser fills it with its own day, the MCP with the day where
 * the person is (prefs.tz, which their browser reports; suite-core time.js).
 */

/** Built in, in the order they are offered: what fits the suite (minutes → Tasks, a brief → Projects). */
export const BUILT_IN = ['meeting', 'brief', 'retro', 'journal'];

/** The built-in templates in a language: `t` is that language's translator. */
export const builtInTemplates = (t) => BUILT_IN.map((id) => ({
  id, builtin: true, name: t(`template.${id}.name`), body: t(`template.${id}.body`),
}));

/** A day as YYYY-MM-DD that the calendar has (no 30 February). */
export const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/** A YYYY-MM-DD day written out in a language: "Friday, 9 October 2026". */
export function longDate(day, lang) {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
}

/** A template's text for a day: `{date}` written out. */
export const fillTemplate = (body, day, lang) => String(body).replaceAll('{date}', longDate(day, lang));

/**
 * A template's text for a day, with `title` as its first line, if given (create_from_template).
 * When that line carried the day ({date}), the day goes on the line below the title: replaced with
 * it, the minutes asked for as «Week 43» lost their date.
 */
export function titledTemplate(body, day, lang, title) {
  const filled = fillTemplate(body, day, lang);
  if (!title) return filled;
  const heading = `# ${String(title).replace(/\s+/g, ' ').trim()}`;
  const lines = filled.split('\n');
  // The day written out has no line break: the template's lines are the filled text's.
  const first = lines.findIndex((line) => line.trim());
  if (first < 0) return [heading, ...lines].join('\n');
  const date = longDate(day, lang);
  const dated = String(body).split('\n')[first].includes('{date}') && !heading.includes(date);
  const next = lines[first + 1];
  lines.splice(first, 1, heading, ...(dated ? ['', date, ...(next?.trim() ? [''] : [])] : []));
  return lines.join('\n');
}
