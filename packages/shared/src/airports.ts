/**
 * Pakistani cities with an airport code, offered as departure cities. A city being
 * here does not mean that flights run from it now, or that we have a flight price:
 * prices come only from the flight estimates staff enter.
 *
 * `city` is what is saved, and what a flight estimate's origin city is matched
 * against (ignoring case). Urdu names need checking by a native speaker.
 */
export interface PakistanAirport {
  code: string;
  city: string;
  /** The name shown, where it differs from the saved city. */
  label?: string;
  labelUr: string;
}

export const PAKISTAN_AIRPORTS: readonly PakistanAirport[] = [
  { code: 'BHV', city: 'Bahawalpur', labelUr: 'بہاولپور' },
  { code: 'BNP', city: 'Bannu', labelUr: 'بنوں' },
  { code: 'CJL', city: 'Chitral', labelUr: 'چترال' },
  { code: 'DBA', city: 'Dalbandin', labelUr: 'دالبندین' },
  { code: 'DEA', city: 'Dera Ghazi Khan', labelUr: 'ڈیرہ غازی خان' },
  { code: 'DSK', city: 'Dera Ismail Khan', labelUr: 'ڈیرہ اسماعیل خان' },
  { code: 'LYP', city: 'Faisalabad', labelUr: 'فیصل آباد' },
  { code: 'GIL', city: 'Gilgit', labelUr: 'گلگت' },
  { code: 'GWD', city: 'Gwadar', labelUr: 'گوادر' },
  { code: 'HDD', city: 'Hyderabad', labelUr: 'حیدرآباد' },
  {
    code: 'ISB',
    city: 'Islamabad',
    label: 'Islamabad / Rawalpindi',
    labelUr: 'اسلام آباد / راولپنڈی',
  },
  { code: 'JIW', city: 'Jiwani', labelUr: 'جیوانی' },
  { code: 'KHI', city: 'Karachi', labelUr: 'کراچی' },
  { code: 'KDD', city: 'Khuzdar', labelUr: 'خضدار' },
  { code: 'LHE', city: 'Lahore', labelUr: 'لاہور' },
  { code: 'MJD', city: 'Mohenjo-daro', labelUr: 'موئن جو دڑو' },
  { code: 'MUX', city: 'Multan', labelUr: 'ملتان' },
  { code: 'MFG', city: 'Muzaffarabad', labelUr: 'مظفرآباد' },
  { code: 'WNS', city: 'Nawabshah', labelUr: 'نوابشاہ' },
  { code: 'ORW', city: 'Ormara', labelUr: 'اورماڑہ' },
  { code: 'PJG', city: 'Panjgur', labelUr: 'پنجگور' },
  { code: 'PAJ', city: 'Parachinar', labelUr: 'پاراچنار' },
  { code: 'PSI', city: 'Pasni', labelUr: 'پسنی' },
  { code: 'PEW', city: 'Peshawar', labelUr: 'پشاور' },
  { code: 'UET', city: 'Quetta', labelUr: 'کوئٹہ' },
  { code: 'RYK', city: 'Rahim Yar Khan', labelUr: 'رحیم یار خان' },
  { code: 'RAZ', city: 'Rawalakot', labelUr: 'راولاکوٹ' },
  { code: 'SDT', city: 'Saidu Sharif', label: 'Saidu Sharif / Swat', labelUr: 'سیدو شریف / سوات' },
  { code: 'SYW', city: 'Sehwan', labelUr: 'سیہون' },
  { code: 'SKT', city: 'Sialkot', labelUr: 'سیالکوٹ' },
  { code: 'KDU', city: 'Skardu', labelUr: 'سکردو' },
  { code: 'SUL', city: 'Sui', labelUr: 'سوئی' },
  { code: 'SKZ', city: 'Sukkur', labelUr: 'سکھر' },
  { code: 'TUK', city: 'Turbat', labelUr: 'تربت' },
  { code: 'PZH', city: 'Zhob', labelUr: 'ژوب' },
];

/** The listed airport for this city name (case and surrounding spaces ignored). */
export function findAirport(city: string): PakistanAirport | undefined {
  const wanted = city.trim().toLowerCase();
  return PAKISTAN_AIRPORTS.find((airport) => airport.city.toLowerCase() === wanted);
}

/** "Karachi (KHI)" for a listed city; any other name as given. */
export function cityWithCode(city: string): string {
  const airport = findAirport(city);
  return airport ? `${airport.city} (${airport.code})` : city;
}
