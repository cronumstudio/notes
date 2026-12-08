/**
 * What Cronum Work's /admin Usage tab shows of Notes (suite-core metrics.js, `createModule().metrics`):
 * what people made by day, and a few figures of the module over the period. Read only and
 * synchronous, with a fixed number of queries (grouped, never one per person) and nothing of
 * anyone's content: no titles, no text, only counts. `excluded` are user ids left out of
 * everything (test accounts and administrators), in SQL through `json_each`.
 */
import { db } from './platform.js';

/**
 * The words, in the five languages. They are the host's to show in the administrator's language, so
 * they live here and not in the catalogs (lines with other languages' letters say `i18n-exempt`).
 */
const WORDS = {
  made: { en: 'Notes created', es: 'Notas creadas', fr: 'Notes créées', de: 'Notizen erstellt', it: 'Note create' }, // i18n-exempt: the administrator's words, in the module (metrics contract)
  edited: {
    en: 'Notes edited', es: 'Notas editadas', fr: 'Notes modifiées', de: 'Notizen bearbeitet', it: 'Note modificate', // i18n-exempt: the administrator's words, in the module (metrics contract)
  },
  writers: {
    en: 'People who wrote', es: 'Personas que escribieron', fr: 'Personnes qui ont écrit', // i18n-exempt: the administrator's words, in the module (metrics contract)
    de: 'Personen, die geschrieben haben', it: 'Persone che hanno scritto',
  },
  public: {
    en: 'Notes with a public link', es: 'Notas con enlace público', fr: 'Notes avec un lien public', // i18n-exempt: the administrator's words, in the module (metrics contract)
    de: 'Notizen mit öffentlichem Link', it: 'Note con link pubblico', // i18n-exempt: the administrator's words, in the module (metrics contract)
  },
  shared: {
    en: 'Notebooks and notes shared', es: 'Libretas y notas compartidas', fr: 'Carnets et notes partagés', // i18n-exempt: the administrator's words, in the module (metrics contract)
    de: 'Notizbücher und Notizen geteilt', it: 'Taccuini e note condivisi', // i18n-exempt: the administrator's words, in the module (metrics contract)
  },
  files: {
    en: 'Notes with files added', es: 'Notas con archivos añadidos', fr: 'Notes avec des fichiers ajoutés', // i18n-exempt: the administrator's words, in the module (metrics contract)
    de: 'Notizen mit neuen Dateien', it: 'Note con file aggiunti',
  },
  period: {
    en: 'in the period', es: 'en el periodo', fr: 'sur la période', de: 'im Zeitraum', it: 'nel periodo', // i18n-exempt: the administrator's words, in the module (metrics contract)
  },
  now: {
    en: 'as of now', es: 'ahora', fr: 'à ce jour', de: 'aktuell', it: 'adesso', // i18n-exempt: the administrator's words, in the module (metrics contract)
  },
};

/**
 * @param {{ since: string, excluded?: number[], lang?: string }} options
 *   `since`: ISO date-time, the start of the first week shown. Every label goes out in all five
 *   languages: the host picks the administrator's.
 */
export function metrics({ since, excluded = [] }) {
  const skip = JSON.stringify(excluded);
  const out = 'NOT IN (SELECT value FROM json_each(?))';

  // Made: notes by who created them and the UTC day, those in the trash too (they were made).
  const rows = db.prepare(
    `SELECT created_by AS user_id, substr(created_at, 1, 10) AS day, COUNT(*) AS count
       FROM notes WHERE created_by IS NOT NULL AND created_at >= ? AND created_by ${out}
      GROUP BY created_by, day ORDER BY day, created_by`,
  ).all(since, skip).map((r) => ({ user_id: Number(r.user_id), day: r.day, count: Number(r.count) }));

  // The figures, in one query: the period's (edits, people, files) and the present state (links,
  // shares). A note edited is one saved again after it was made (`version` grows on every save).
  const f = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM notes WHERE version > 1 AND updated_at >= ? AND updated_by ${out}) AS edited,
       (SELECT COUNT(*) FROM (
          SELECT created_by AS u FROM notes WHERE created_at >= ? AND created_by ${out}
          UNION SELECT updated_by FROM notes WHERE updated_at >= ? AND updated_by ${out})) AS writers,
       (SELECT COUNT(*) FROM notes n JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE n.public_token IS NOT NULL AND n.deleted_at IS NULL AND nb.deleted_at IS NULL
           AND nb.owner_id ${out}) AS public_notes,
       (SELECT COUNT(DISTINCT s.notebook_id) FROM notebook_shares s JOIN notebooks nb ON nb.id = s.notebook_id
         WHERE s.accepted = 1 AND nb.deleted_at IS NULL AND nb.owner_id ${out})
       + (SELECT COUNT(DISTINCT s.note_id) FROM notes_note_shares s JOIN notes n ON n.id = s.note_id
         JOIN notebooks nb ON nb.id = n.notebook_id
         WHERE s.accepted = 1 AND n.deleted_at IS NULL AND nb.owner_id ${out}) AS shared,
       (SELECT COUNT(DISTINCT note_id) FROM note_files
         WHERE created_at >= ? AND deleted_at IS NULL AND user_id IS NOT NULL AND user_id ${out}) AS with_files`,
  ).get(since, skip, since, skip, since, skip, skip, skip, skip, since, skip);

  return {
    made: { label: WORDS.made, rows },
    figures: [
      { label: WORDS.edited, value: Number(f.edited), hint: WORDS.period },
      { label: WORDS.writers, value: Number(f.writers), hint: WORDS.period },
      { label: WORDS.public, value: Number(f.public_notes), hint: WORDS.now },
      { label: WORDS.shared, value: Number(f.shared), hint: WORDS.now },
      { label: WORDS.files, value: Number(f.with_files), hint: WORDS.period },
    ],
  };
}
