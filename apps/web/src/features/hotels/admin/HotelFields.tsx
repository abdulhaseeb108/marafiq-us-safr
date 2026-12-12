import type { City, Transport } from '@marafiq/shared';
import { useTranslation } from 'react-i18next';
import { Field, Select } from '../../../components/admin-ui';
import type { HotelFormValues } from './hotel-admin';

const CITIES: City[] = ['makkah', 'madinah'];
const TRANSPORTS: Transport[] = ['walking', 'shuttle', 'unknown'];

/** The details of one hotel, for adding it and for changing it. */
export function HotelFields({
  prefix,
  value,
  errors,
  onChange,
}: {
  /** Keeps the field ids apart when more than one form is open. */
  prefix: string;
  value: HotelFormValues;
  errors: Record<string, string>;
  onChange: (value: HotelFormValues) => void;
}) {
  const { t } = useTranslation();
  const set = (part: Partial<HotelFormValues>) => onChange({ ...value, ...part });
  return (
    <>
      <Select
        id={`${prefix}-city`}
        label={t('admin.hotels.city')}
        value={value.city}
        onChange={(e) => set({ city: e.target.value as City })}
      >
        {CITIES.map((city) => (
          <option key={city} value={city}>
            {t(`admin.hotels.cities.${city}`)}
          </option>
        ))}
      </Select>
      <Field
        id={`${prefix}-name`}
        label={t('admin.hotels.name')}
        required
        value={value.canonicalName}
        error={errors.canonicalName}
        onChange={(e) => set({ canonicalName: e.target.value })}
      />
      <Field
        id={`${prefix}-distance`}
        type="number"
        min={0}
        label={t('admin.hotels.distanceMeters')}
        value={value.distanceMeters}
        error={errors.distanceMeters}
        onChange={(e) => set({ distanceMeters: e.target.value })}
      />
      <Field
        id={`${prefix}-stars`}
        type="number"
        min={1}
        max={5}
        label={t('admin.hotels.starRating')}
        value={value.starRating}
        error={errors.starRating}
        onChange={(e) => set({ starRating: e.target.value })}
      />
      <Field
        id={`${prefix}-note`}
        label={t('admin.hotels.distanceNote')}
        value={value.distanceNote}
        error={errors.distanceNote}
        onChange={(e) => set({ distanceNote: e.target.value })}
      />
      <Select
        id={`${prefix}-transport`}
        label={t('admin.hotels.transport')}
        value={value.transport}
        onChange={(e) => set({ transport: e.target.value as Transport })}
      >
        {TRANSPORTS.map((transport) => (
          <option key={transport} value={transport}>
            {t(`admin.hotels.transports.${transport}`)}
          </option>
        ))}
      </Select>
    </>
  );
}
