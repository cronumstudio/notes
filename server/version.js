/**
 * Application version.
 *
 * It lives here and not in package.json because `server/` is one of the
 * folders the container reads mounted from the project: otherwise the app
 * would announce forever the version of the day the image was built.
 *
 * When bumping it, bump package.json too — a test checks that both match, so
 * it can't be forgotten silently.
 */
export const APP_VERSION = '0.138.5';
