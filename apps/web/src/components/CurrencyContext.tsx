/**
 * PKR / SAR / USD display choice. PKR is the default. SAR and PKR only swap
 * which comes first; USD is an approximate amount shown ahead of both.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { CURRENCIES, type Currency } from '../lib/format';

const STORAGE_KEY = 'msf.currency';

interface CurrencyState {
  primary: Currency;
  setPrimary: (currency: Currency) => void;
}

const CurrencyContext = createContext<CurrencyState>({ primary: 'PKR', setPrimary: () => {} });

function stored(): Currency {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return CURRENCIES.find((currency) => currency === saved) ?? 'PKR';
  } catch {
    return 'PKR';
  }
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [primary, setState] = useState<Currency>(stored);
  const setPrimary = useCallback((currency: Currency) => {
    setState(currency);
    try {
      window.localStorage.setItem(STORAGE_KEY, currency);
    } catch {
      // the choice just will not persist
    }
  }, []);
  const value = useMemo(() => ({ primary, setPrimary }), [primary, setPrimary]);
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyState {
  return useContext(CurrencyContext);
}
