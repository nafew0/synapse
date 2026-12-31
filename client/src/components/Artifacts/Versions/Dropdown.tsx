import { useState } from 'react';
import { History } from 'lucide-react';
import { MenuButton } from '@ariakit/react';
import { DropdownPopup, TooltipAnchor, Button, useMediaQuery } from '@librechat/client';
import type { ComponentProps } from 'react';
import { useLocalize } from '~/hooks';

type DropdownProps = Pick<ComponentProps<typeof DropdownPopup>, 'items' | 'portalElement'>;

/** The history button in the panel's header, with a menu of versions. */
export default function Dropdown({ items, portalElement }: DropdownProps) {
  const localize = useLocalize();
  const [isOpen, setIsOpen] = useState(false);
  const isSmallScreen = useMediaQuery('(max-width: 768px)');

  return (
    <DropdownPopup
      menuId="version-dropdown-menu"
      portal
      portalElement={portalElement}
      focusLoop
      unmountOnHide
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      trigger={
        <TooltipAnchor
          description={localize('com_ui_change_version')}
          portalElement={portalElement}
          render={
            <Button
              size="icon"
              variant="ghost"
              asChild
              aria-label={localize('com_ui_change_version')}
            >
              <MenuButton>
                <History
                  size={18}
                  className="text-text-secondary"
                  aria-hidden="true"
                  focusable="false"
                />
              </MenuButton>
            </Button>
          }
        />
      }
      items={items}
      className={isSmallScreen ? '' : 'absolute inset-e-0 top-0 mt-2'}
    />
  );
}
