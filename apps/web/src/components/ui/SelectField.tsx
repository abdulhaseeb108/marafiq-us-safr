/**
 * The public site's drop-down, built on Base UI Select (base-ui.com/react/handbook):
 * unstyled parts, styled here with our tokens and their data attributes.
 */
import { Select } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { directionOf } from '../../i18n';

export interface SelectOption {
  value: string;
  label: string;
  /** Set when an option is written in another language than the page. */
  lang?: 'en' | 'ur';
}

export function SelectField(props: {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  /** Links a visible <label>. Give this or ariaLabel. */
  id?: string;
  ariaLabel?: string;
  lang?: string;
  className: string;
}) {
  const { i18n } = useTranslation();
  const direction = directionOf(i18n.language);
  return (
    <Select.Root
      items={props.options}
      value={props.value}
      onValueChange={(value) => {
        if (typeof value === 'string') props.onChange(value);
      }}
    >
      <Select.Trigger
        id={props.id}
        aria-label={props.ariaLabel}
        lang={props.lang}
        className={`flex cursor-pointer items-center justify-between gap-2 text-start ${props.className}`}
      >
        <Select.Value className="min-w-0 truncate" />
        <Select.Icon>
          <ChevronDown className="size-4.5" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        {/* Portals render outside the page, so the theme and direction are set again. */}
        <Select.Positioner sideOffset={6} alignItemWithTrigger={false} className="z-30">
          <Select.Popup
            dir={direction}
            className="public-theme select-popup max-h-[min(20rem,var(--available-height))] min-w-[var(--anchor-width)] overflow-y-auto rounded-[14px] border border-field p-1 shadow-xl"
          >
            <Select.List>
              {props.options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  lang={option.lang}
                  dir={option.lang ? directionOf(option.lang) : undefined}
                  className="flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-[10px] px-3 outline-none data-highlighted:bg-paper-3 data-selected:font-semibold data-selected:text-accent-text"
                >
                  <Select.ItemText>{option.label}</Select.ItemText>
                  <Select.ItemIndicator aria-hidden="true">
                    <Check className="size-4.5" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
