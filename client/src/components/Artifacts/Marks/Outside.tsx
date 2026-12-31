import { useId } from 'react';
import { Alert } from '@librechat/client';
import type { FileVersionChangeKind } from 'librechat-data-provider';
import type { OutsideChanges } from '~/utils/versions';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const CHANGE_KEYS: Record<FileVersionChangeKind, TranslationKeys> = {
  value: 'com_ui_mark_changed_value',
  formula: 'com_ui_mark_changed_formula',
  look: 'com_ui_mark_changed_look',
  merge: 'com_ui_mark_changed_merge',
  size: 'com_ui_mark_changed_size',
  sheet: 'com_ui_mark_changed_sheet',
  setting: 'com_ui_mark_changed_setting',
  object: 'com_ui_mark_changed_object',
  text: 'com_ui_mark_changed_text',
  added: 'com_ui_mark_changed_added',
  removed: 'com_ui_mark_changed_removed',
  picture: 'com_ui_mark_changed_picture',
};

/** Changes no comment asked for. */
export default function Outside({ listed, more }: OutsideChanges) {
  const localize = useLocalize();
  const headingId = useId();

  if (listed.length === 0 && more === 0) {
    return null;
  }

  if (listed[0]?.what === 'picture') {
    return (
      <Alert variant="warning" role="note">
        {localize(CHANGE_KEYS.picture)}
      </Alert>
    );
  }

  return (
    <Alert variant="warning" role="region" aria-labelledby={headingId}>
      <h3 id={headingId} className="font-medium">
        {localize('com_ui_mark_also_changed')}
      </h3>
      <ul className="text-text-primary mt-1 flex flex-col gap-1">
        {listed.map(({ what, label }, index) => (
          <li key={`${index}-${label}`}>
            {localize(CHANGE_KEYS[what])}
            <span className="text-text-secondary block text-xs break-words">{label}</span>
          </li>
        ))}
        {more > 0 && <li>{localize('com_ui_mark_also_changed_more', { 0: more })}</li>}
      </ul>
    </Alert>
  );
}
