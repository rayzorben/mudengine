/**
 * The world database the realm's characters walk, under its picker (todo 80):
 * its own family and version, and a warning when the server's lines name
 * another family. Read off an open session (`useRealmWorld`), so a realm with
 * none open says when it will be shown.
 */
import { t } from '../lib/i18n';
import { familiesDisagree, REALM_FAMILY_LABEL } from '@shared/realm';
import type { RealmWorldRead } from '../hooks/useRealmWorld';

export default function RealmWorldNote({ world, problem }: RealmWorldRead): React.JSX.Element {
  if (problem !== null) return <p className="settings-warn">{problem}</p>;
  if (world === null) return <p className="settings-note">{t('settings.realms.worldUnread')}</p>;
  const family =
    world.family === null ? t('settings.realms.worldNoFamily') : REALM_FAMILY_LABEL[world.family];
  const version = world.build?.data ?? world.build?.custom ?? null;
  return (
    <>
      <p className="settings-note">
        {version === null
          ? t('settings.realms.worldReadNoVersion', { family })
          : t('settings.realms.worldRead', { family, version })}
      </p>
      {familiesDisagree({ data: world.family, server: world.server }) && world.server !== null && (
        <p className="settings-warn">
          {t('session.realm.familyDisagrees', {
            server: REALM_FAMILY_LABEL[world.server],
            data: family,
            source: world.source
          })}
        </p>
      )}
    </>
  );
}
