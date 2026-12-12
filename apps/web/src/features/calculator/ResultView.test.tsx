import type { CalculationResult } from '@marafiq/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import i18n from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t1Result } from '../../../e2e/fixtures';
import en from '../../locales/en.json';
import ur from '../../locales/ur.json';
import '../../i18n';
import { ResultView } from './ResultView';

function withFlight(): CalculationResult {
  const result = t1Result();
  result.lineItems.push({
    kind: 'flight',
    originCity: 'Islamabad',
    destination: 'JED',
    adults: 4,
    lowPerAdultMinorPKR: 15_000_000,
    highPerAdultMinorPKR: 19_000_000,
    lowMinorPKR: 60_000_000,
    highMinorPKR: 76_000_000,
    validTo: '2027-01-31',
    estimateId: '64b7f0c2a1b2c3d4e5f600c1',
    source: 'Staff estimate',
    label: 'Flight estimate',
  });
  result.totals.range = {
    groupLowMinorPKR: 84_240_000,
    groupHighMinorPKR: 100_240_000,
    perPersonLowMinorPKR: 21_060_000,
    perPersonHighMinorPKR: 25_060_000,
  };
  return result;
}

const show = (result: CalculationResult) =>
  render(
    <MemoryRouter>
      <ResultView result={result} />
    </MemoryRouter>,
  ).container;

/** Page text without the invisible direction isolates used in Urdu. */
const plain = (node: HTMLElement) => (node.textContent ?? '').replace(/[\u2066-\u2069]/g, '');

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('en');
});

describe('ResultView', () => {
  it('shows the pack dates beside every supplier price', () => {
    const text = plain(show(t1Result()));
    const source =
      'Waqar-e-Madina Group (WMT), Ramadan Pack 01, pack dates 6 Feb 2027 to 26 Feb 2027, sheet dated 27 Oct 2026';
    expect(text.split(source)).toHaveLength(4); // two hotels and the visa
  });

  it('says when the sheet issue date is not stated', () => {
    const result = t1Result();
    for (const line of result.lineItems) {
      if (line.kind !== 'flight') line.source = { ...line.source, issueDate: null };
    }
    const text = plain(show(result));
    expect(text).toContain('sheet issue date not stated');
    expect(text).not.toContain('sheet dated');
  });

  it.each(['en', 'ur'])('words price ranges low first (%s)', async (language) => {
    await i18n.changeLanguage(language);
    const text = plain(show(withFlight()));
    const joiner = language === 'ur' ? ' سے ' : ' to ';
    expect(text).toContain(`PKR 842,400${joiner}PKR 1,002,400`);
    expect(text).toContain(`PKR 210,600${joiner}PKR 250,600`);
    expect(text).toContain(`PKR 600,000${joiner}PKR 760,000`);
    expect(text).not.toContain('–');
  });

  it('has one primary button, the quote request, ahead of the share buttons', () => {
    show(t1Result());
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]).toHaveTextContent(en.site.requestQuote);
    expect(buttons.filter((b) => /\bbg-accent(?![\w/-])/.test(b.className))).toEqual([buttons[0]]);
  });

  it.each([
    ['en', en],
    ['ur', ur],
  ])('says so when copying fails (%s)', async (language, text) => {
    await i18n.changeLanguage(language);
    vi.stubGlobal('navigator', {
      clipboard: { writeText: () => Promise.reject(new Error('denied')) },
    });
    show(t1Result());
    fireEvent.click(screen.getByRole('button', { name: text.calc.shareCopy }));
    expect(await screen.findByText(text.calc.shareCopyFailed)).toBeInTheDocument();
  });
});
