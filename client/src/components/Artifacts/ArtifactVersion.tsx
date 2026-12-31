import { Check } from 'lucide-react';
import { useLocalize } from '~/hooks';
import { Dropdown } from './Versions';

interface ArtifactVersionProps {
  currentIndex: number;
  totalVersions: number;
  portalElement?: HTMLElement | null;
  onVersionChange: (index: number) => void;
}

export default function ArtifactVersion({
  currentIndex,
  totalVersions,
  portalElement,
  onVersionChange,
}: ArtifactVersionProps) {
  const localize = useLocalize();

  if (totalVersions <= 1) {
    return null;
  }

  const items = Array.from({ length: totalVersions }, (_, index) => ({
    label: localize('com_ui_version_var', { 0: String(index + 1) }),
    onClick: () => onVersionChange(index),
    icon:
      index === currentIndex ? (
        <Check size={16} className="text-text-primary" aria-hidden="true" />
      ) : undefined,
  }));

  return <Dropdown items={items} portalElement={portalElement} />;
}
