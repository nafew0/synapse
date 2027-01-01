import { useMemo, useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { EModelEndpoint } from 'librechat-data-provider';
import { Plus, PenLine, Upload, Sparkles } from 'lucide-react';
import { DropdownPopup, TooltipAnchor } from '@librechat/client';
import type { TSkillDraft } from 'librechat-data-provider';
import type { MenuItemProps } from '@librechat/client';
import { CreateSkillDialog, UploadSkillDialog, GenerateSkillDialog } from '../dialogs';
import { useGetEndpointsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function CreateSkillMenu() {
  const localize = useLocalize();
  const { data: endpointsConfig } = useGetEndpointsQuery();
  const [isOpen, setIsOpen] = useState(false);
  const [writeOpen, setWriteOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [draft, setDraft] = useState<{ key: number; value: TSkillDraft } | null>(null);

  const createLabel = localize('com_ui_create_skill');
  const canGenerate = endpointsConfig?.[EModelEndpoint.agents]?.skillBuilder === true;

  const items: MenuItemProps[] = useMemo(
    () => [
      ...(canGenerate
        ? [
            {
              label: localize('com_ui_skill_generate'),
              onClick: () => setGenerateOpen(true),
              icon: <Sparkles className="icon-md" aria-hidden="true" />,
            },
          ]
        : []),
      {
        label: localize('com_ui_skill_write_instructions'),
        onClick: () => setWriteOpen(true),
        icon: <PenLine className="icon-md" aria-hidden="true" />,
      },
      {
        label: localize('com_ui_skill_upload'),
        onClick: () => setUploadOpen(true),
        icon: <Upload className="icon-md" aria-hidden="true" />,
      },
    ],
    [localize, canGenerate],
  );

  return (
    <>
      <DropdownPopup
        gutter={2}
        menuId="create-skill-menu"
        isOpen={isOpen}
        setIsOpen={setIsOpen}
        unmountOnHide={true}
        trigger={
          <TooltipAnchor
            description={createLabel}
            side="bottom"
            render={
              <Ariakit.MenuButton
                aria-label={createLabel}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border-light bg-transparent text-text-primary transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-text-primary"
              >
                <Plus className="size-4" aria-hidden="true" />
              </Ariakit.MenuButton>
            }
          />
        }
        items={items}
      />
      <CreateSkillDialog isOpen={writeOpen} setIsOpen={setWriteOpen} />
      <UploadSkillDialog isOpen={uploadOpen} setIsOpen={setUploadOpen} />
      {canGenerate && (
        <GenerateSkillDialog
          isOpen={generateOpen}
          setIsOpen={setGenerateOpen}
          onAccept={(value) => setDraft((prev) => ({ key: (prev?.key ?? 0) + 1, value }))}
        />
      )}
      {draft && (
        <CreateSkillDialog
          key={draft.key}
          isOpen={true}
          setIsOpen={(open) => !open && setDraft(null)}
          defaultName={draft.value.name}
          defaultDescription={draft.value.description}
          defaultBody={draft.value.body}
        />
      )}
    </>
  );
}
