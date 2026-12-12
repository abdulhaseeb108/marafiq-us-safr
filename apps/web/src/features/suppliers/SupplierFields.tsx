import type { SupplierType, SupplierView } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { Field, Select, Textarea } from '../../components/admin-ui';

export const SUPPLIER_TYPES: SupplierType[] = [
  'hotel_operator',
  'transport',
  'flight_partner',
  'other',
];

export const EMPTY_SUPPLIER = {
  name: '',
  type: 'hotel_operator' as SupplierType,
  contactName: '',
  phone: '',
  email: '',
  notes: '',
};
export type SupplierForm = typeof EMPTY_SUPPLIER;

export const formOf = (supplier: SupplierView): SupplierForm => ({
  name: supplier.name,
  type: supplier.type,
  contactName: supplier.contactName ?? '',
  phone: supplier.phone ?? '',
  email: supplier.email ?? '',
  notes: supplier.notes ?? '',
});

/** A supplier's details, for adding one and for changing one. */
export function SupplierFields({
  prefix,
  value,
  errors,
  onChange,
}: {
  /** Keeps the field ids apart when both forms are open. */
  prefix: string;
  value: SupplierForm;
  errors: Record<string, string>;
  onChange: (value: SupplierForm) => void;
}) {
  const { t } = useTranslation();
  const set = (part: Partial<SupplierForm>) => onChange({ ...value, ...part });
  return (
    <>
      <Field
        id={`${prefix}-name`}
        label={t('admin.suppliers.name')}
        required
        value={value.name}
        error={errors.name}
        onChange={(e) => set({ name: e.target.value })}
      />
      <Select
        id={`${prefix}-type`}
        label={t('admin.suppliers.type')}
        value={value.type}
        onChange={(e) => set({ type: e.target.value as SupplierType })}
      >
        {SUPPLIER_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`admin.suppliers.types.${type}`)}
          </option>
        ))}
      </Select>
      <Field
        id={`${prefix}-contact`}
        label={t('admin.suppliers.contactName')}
        value={value.contactName}
        error={errors.contactName}
        onChange={(e) => set({ contactName: e.target.value })}
      />
      <Field
        id={`${prefix}-phone`}
        dir="ltr"
        label={t('admin.suppliers.phone')}
        value={value.phone}
        error={errors.phone}
        onChange={(e) => set({ phone: e.target.value })}
      />
      <Field
        id={`${prefix}-email`}
        type="email"
        dir="ltr"
        label={t('admin.suppliers.email')}
        value={value.email}
        error={errors.email}
        onChange={(e) => set({ email: e.target.value })}
      />
      <Textarea
        id={`${prefix}-notes`}
        label={t('admin.suppliers.notes')}
        value={value.notes}
        error={errors.notes}
        onChange={(e) => set({ notes: e.target.value })}
      />
    </>
  );
}
