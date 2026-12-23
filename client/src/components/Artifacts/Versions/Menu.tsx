import { Check } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import type { TFileVersion } from 'librechat-data-provider';
import type { FileVersions } from '~/hooks/Artifacts/useFileVersions';
import { getMessageTimestamp } from '~/utils/messages';
import { useLocalize } from '~/hooks';
import Dropdown from './Dropdown';
import store from '~/store';

const toTime = (createdAt: TFileVersion['createdAt'], lang: string): string | undefined => {
  const value = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  return getMessageTimestamp(value, lang)?.absolute;
};

interface MenuProps {
  versions: FileVersions;
  portalElement?: HTMLElement | null;
}

/** The versions of the open file, newest first. */
export default function Menu({ versions, portalElement }: MenuProps) {
  const localize = useLocalize();
  const lang = useRecoilValue(store.lang);
  const { viewed, currentNumber, view } = versions;
  const shownNumber = viewed?.version ?? currentNumber;

  const items = versions.versions.map(({ version, createdAt, restoredFrom }) => ({
    label: [
      localize('com_ui_version_var', { 0: version }),
      version === currentNumber && localize('com_ui_file_version_current'),
      restoredFrom != null && localize('com_ui_file_version_restored_from', { 0: restoredFrom }),
      toTime(createdAt, lang),
    ]
      .filter(Boolean)
      .join(' · '),
    onClick: () => view(version),
    icon:
      version === shownNumber ? (
        <Check size={16} className="text-text-primary" aria-hidden="true" />
      ) : undefined,
  }));

  return <Dropdown items={items} portalElement={portalElement} />;
}
