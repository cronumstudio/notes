/**
 * Settings: the suite's (web kit, /suite/settings.js) —profile, language and
 * theme, password and sign-in, the AI, your data, administration, about— with
 * a few words of what Notes is under About, one's own templates, Sharing
 * (everything one shares and everything shared with one: the kit's shared.js),
 * and under Your AI the standing instruction that makes an assistant use Notes
 * on its own (standing.js, drawn by the kit). Bring from other apps: Google Keep and Evernote
 * (import/page.js).
 */
import { STANDING, STANDING_MORE, SITE } from './standing.js';
import { place } from './place.js';
import { el, clear } from '../suite/dom.js';
import { t } from '../suite/i18n.js';
import { api, errorMessage } from '../suite/api.js';
import { icon } from '../suite/icons.js';
import { toast, deleteDialog } from '../suite/ui.js';
import { openSettings, summaryOf } from '../suite/settings.js';
import { sharedSection } from '../suite/shared.js';
import { applyUpdate } from '../suite/update.js';
import { state, notify } from './state.js';
import { templateDialog } from './dialogs.js';
import { importSection } from './import/page.js';

/** What a copy brings, or what an account has, in words, joined as every module joins them. */
export const dataSummary = (tables = {}) => summaryOf([
  t('settings.data.notebooks', { n: tables.notebooks || 0 }),
  t('settings.data.notes', { n: tables.notes || 0 }),
]);

/** What Notes is, and a few tips: keys the kit draws under About. */
export const ABOUT = {
  text: 'settings.about.what',
  tips: ['settings.about.tips.markdown', 'settings.about.tips.offline', 'settings.about.tips.ai', 'settings.about.tips.export'],
};

/**
 * The person's own templates: renamed, their text changed or deleted here; made
 * from a note (⋯ → Save as template). The built-in ones are not theirs to change.
 */
function templatesBlock(onTemplates) {
  const box = el('section', { class: 'kit-settings__block' });
  const paint = () => {
    clear(box);
    const own = state.templates.filter((template) => !template.builtin);
    box.append(el('p', { class: 'kit-hint', text: t('templates.howTo') }));
    if (!own.length) return;
    box.append(el('div', { class: 'kit-list' }, ...own.map((template) => el('div', { class: 'kit-list__row' },
      icon('copy'),
      el('span', { class: 'kit-list__text', text: template.name }),
      el('button', {
        type: 'button', class: 'kit-icon-btn', 'aria-label': t('templates.edit', { name: template.name }), title: t('templates.edit', { name: template.name }),
        onClick: async () => {
          if (await templateDialog(template)) {
            await onTemplates();
            paint();
          }
        },
      }, icon('edit')),
      el('button', {
        type: 'button', class: 'kit-icon-btn', 'aria-label': t('templates.delete', { name: template.name }), title: t('templates.delete', { name: template.name }),
        onClick: async () => {
          // A template has no trash (store.js deleteTemplate): asked first, naming it.
          if (!await deleteDialog(template.name, { detail: t('templates.deleteConfirm') })) return;
          try {
            await api.delete(`/api/note-templates/${template.id}`);
            toast(t('templates.deleted'));
            await onTemplates();
            paint();
          } catch (err) {
            toast(errorMessage(err), { error: true });
          }
        },
      }, icon('trash'))))));
  };
  paint();
  return box;
}

/** Where each kind of thing shared answers, under /api/ (as the share dialog). */
const SHARE_PATHS = { notebook: 'notebooks', group: 'notebook-groups', note: 'notes' };
const sharePath = (item) => `/api/${SHARE_PATHS[item.kind]}/${item.id}`;

/**
 * Settings › Sharing: what the person shares and what is shared with them,
 * groups, notebooks and notes (GET /api/sharing), changed there with the same
 * routes as the share dialog. `onChange` tells the app, whose sidebar shows
 * the same. Opening something closes Settings and goes to it.
 */
function sharingSection({ onChange }) {
  const changed = (work) => async (...args) => {
    await work(...args);
    onChange();
  };
  return sharedSection({
    load: async () => {
      const data = await api.get('/api/sharing');
      return { mine: data.mine || [], withMe: data.with_me || [] };
    },
    kinds: {
      group: { label: t('groups.label'), iconName: 'folder' },
      notebook: { label: t('kit.links.kinds.notebook'), iconName: 'book' },
      note: { label: t('kit.links.kinds.note'), iconName: 'notes' },
    },
    setPermission: changed((item, person, permission) => api.patch(`${sharePath(item)}/shares/${person.user.id}`, { permission })),
    remove: changed((item, person) => api.delete(`${sharePath(item)}/shares/${person.user.id}`)),
    leave: changed((item) => api.delete(`${sharePath(item)}/shares/${state.user.id}`)),
    accept: changed((item) => api.post(`${sharePath(item)}/accept`)),
    // A group has no list of its own: its notebooks are in the sidebar. A note opens where the person reaches it.
    open: (item, { close }) => {
      const go = (hash) => {
        close();
        place.hash = hash;
      };
      if (item.kind === 'notebook') go(`#/notebook/${item.id}`);
      else if (item.kind === 'note') go(item.owner ? `#/shared/n/${item.id}` : `#/notebook/${item.notebook_id}/n/${item.id}`);
      else go('#/all');
    },
  });
}

export function openNotesSettings({
  app, start = null, live = null, updates = null, applyTheme, setLanguage, onSignOut, onTemplates = async () => {}, onShared = () => {},
}) {
  return openSettings({
    app: { ...app, tagline: t('app.tagline') },
    user: state.user,
    config: state.config || {},
    live, updates, applyUpdate, applyTheme, setLanguage, onSignOut, start,
    onUser: (user) => {
      state.user = user;
      notify('user');
    },
    // Until Notes is taken off the page (main.js unmount): each Settings opened listened for good.
    watchUser: (repaint) => window.addEventListener('notes:user', () => repaint(state.user), { signal: place.signal }),
    describeData: dataSummary,
    // Said in Your data before erasing one's data or deleting the account (server/store.js handOverSharedNotebooks).
    shareNote: t('kit.data.shareNote', { things: t('settings.data.sharedThings') }),
    aboutExtra: ABOUT,
    // The instruction for an assistant, folded under Notes in Your AI with what to say to it
    // (the kit draws them), and the website About links to (standing.js).
    standing: STANDING,
    standingMore: STANDING_MORE,
    site: SITE,
    sections: [
      ...(state.templatesAllowed ? [{
        id: 'templates', iconName: 'copy', label: t('templates.title'),
        hint: () => t('templates.hint', { n: state.templates.filter((template) => !template.builtin).length }),
        render: () => templatesBlock(onTemplates),
      }] : []),
      sharingSection({ onChange: onShared }),
      {
        id: 'import', iconName: 'download', render: importSection,
        get label() { return t('settings.import.title'); }, hint: () => t('settings.import.hint'),
      },
    ],
  });
}
