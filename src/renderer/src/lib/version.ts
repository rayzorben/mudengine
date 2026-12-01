/**
 * The build this window runs, as a version with its commit, from the same
 * `package.json` and stamp main reports (`appVersion`). Fixed for the life of
 * the window.
 */
import { t } from './i18n';
import { version } from '../../../../package.json';
import { BUILD, versionWithCommit } from '@shared/build';

export const FULL_VERSION = versionWithCommit(version, BUILD, t);
