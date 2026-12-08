/**
 * The device's copy of Notes brought up to date while Notes isn't on screen: Cronum Work's shell
 * imports this file alone (its fresh.js), with who is signed in and the notices that came, instead
 * of the whole app's main.js. Nothing drawn (state.js refreshCopy).
 */
export { refreshCopy as refreshDevice } from './state.js';
