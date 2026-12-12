/**
 * Pakistani cities with a civil airport that has an IATA code, offered wherever a
 * departure city is chosen (calculator, home search, staff flight estimates).
 * Source: Wikipedia, "List of airports in Pakistan" (civilian list), checked
 * 20 Nov 2026. Left out: military-only air bases, private gas-field airstrips,
 * airports with no IATA code, and airports still under construction.
 *
 * The city name is what is stored and matched (flight estimates match it without
 * regard to case), so existing records keep working; the code is for display and
 * search. A city not listed can still be typed as "Other city".
 *
 * Codes are the airports' IATA codes. Whether a city has flights to Saudi Arabia
 * changes over time; the calculator shows a flight estimate only where staff have
 * entered one, and otherwise says "Request a quote".
 */
export interface DepartureCity {
  name: string;
  code: string;
}

export const DEPARTURE_CITIES: readonly DepartureCity[] = [
  { name: 'Bahawalpur', code: 'BHV' },
  { name: 'Bannu', code: 'BNP' },
  { name: 'Chilas', code: 'CHB' },
  { name: 'Chitral', code: 'CJL' },
  { name: 'Dalbandin', code: 'DBA' },
  { name: 'Dera Ghazi Khan', code: 'DEA' },
  { name: 'Dera Ismail Khan', code: 'DSK' },
  { name: 'Faisalabad', code: 'LYP' },
  { name: 'Gilgit', code: 'GIL' },
  { name: 'Gujrat', code: 'GRT' },
  { name: 'Gwadar', code: 'GWD' },
  { name: 'Hyderabad', code: 'HDD' },
  { name: 'Islamabad', code: 'ISB' },
  { name: 'Jacobabad', code: 'JAG' },
  { name: 'Jiwani', code: 'JIW' },
  { name: 'Karachi', code: 'KHI' },
  { name: 'Khuzdar', code: 'KDD' },
  { name: 'Lahore', code: 'LHE' },
  { name: 'Mangla', code: 'XJM' },
  { name: 'Mansehra', code: 'HRA' },
  { name: 'Moenjodaro', code: 'MJD' },
  { name: 'Multan', code: 'MUX' },
  { name: 'Muzaffarabad', code: 'MFG' },
  { name: 'Nawabshah', code: 'WNS' },
  { name: 'Ormara', code: 'ORW' },
  { name: 'Panjgur', code: 'PJG' },
  { name: 'Parachinar', code: 'PAJ' },
  { name: 'Pasni', code: 'PSI' },
  { name: 'Peshawar', code: 'PEW' },
  { name: 'Quetta', code: 'UET' },
  { name: 'Rahim Yar Khan', code: 'RYK' },
  { name: 'Rawalakot', code: 'RAZ' },
  { name: 'Saidu Sharif (Swat)', code: 'SDT' },
  { name: 'Sehwan Sharif', code: 'SYW' },
  { name: 'Sialkot', code: 'SKT' },
  { name: 'Sibi', code: 'SBQ' },
  { name: 'Sindhri', code: 'MPD' },
  { name: 'Skardu', code: 'KDU' },
  { name: 'Sui', code: 'SUL' },
  { name: 'Sukkur', code: 'SKZ' },
  { name: 'Tarbela Dam', code: 'TLB' },
  { name: 'Turbat', code: 'TUK' },
  { name: 'Zhob', code: 'PZH' },
];

/** The listed city with this name (case and surrounding spaces ignored). */
export function findDepartureCity(name: string): DepartureCity | undefined {
  const wanted = name.trim().toLowerCase();
  return DEPARTURE_CITIES.find((city) => city.name.toLowerCase() === wanted);
}

/** "Karachi (KHI)" for a listed city; any other name as given. */
export function cityWithCode(name: string): string {
  const city = findDepartureCity(name);
  return city ? `${city.name} (${city.code})` : name;
}

/** Arrival airports for Umrah flights. */
export const ARRIVAL_AIRPORTS = [
  { code: 'JED', name: 'Jeddah' },
  { code: 'MED', name: 'Madinah' },
] as const;
