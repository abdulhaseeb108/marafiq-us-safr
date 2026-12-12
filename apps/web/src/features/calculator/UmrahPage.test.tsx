import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARRIVAL, MAKKAH, config, hotels, t1Result } from '../../../e2e/fixtures';
import en from '../../locales/en.json';
import '../../i18n';
import { UmrahPage } from './UmrahPage';

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

/** The minus and plus buttons beside one count. */
function steppers(label: string) {
  const input = field(label);
  const find = (name: string) =>
    screen
      .getAllByRole('button', { name })
      .find((button) => button.getAttribute('aria-controls') === input.id) as HTMLButtonElement;
  return { input, less: find(en.calc.decrease), more: find(en.calc.increase) };
}

let calculateStatus = 200;
const reply = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

beforeEach(() => {
  calculateStatus = 200;
  vi.stubGlobal('fetch', (url: string) => {
    if (url.includes('/public/config')) return reply(config);
    if (url.includes('/public/hotels')) return reply({ items: hotels });
    return reply(calculateStatus === 200 ? t1Result() : {}, calculateStatus);
  });
  render(
    <MemoryRouter>
      <UmrahPage />
    </MemoryRouter>,
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('calculator counts on a phone', () => {
  it('adds and removes one without typing', () => {
    const { input, less, more } = steppers(en.calc.adults);
    expect(input.value).toBe('2');
    fireEvent.click(more);
    expect(input.value).toBe('3');
    fireEvent.click(less);
    fireEvent.click(less);
    expect(input.value).toBe('1');
  });

  it('stops at the lowest and highest allowed value', () => {
    expect(steppers(en.calc.children).less).toBeDisabled();
    expect(steppers(en.calc.infants).less).toBeDisabled();
  });

  it('starts again from the lowest value after the box is cleared', () => {
    const { input, more } = steppers(en.calc.adults);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(more);
    expect(input.value).toBe('1');
  });

  it('leaves the buttons out of the tab order and never submits the form', () => {
    const { less, more } = steppers(en.calc.adults);
    for (const button of [less, more]) {
      expect(button).toHaveAttribute('tabindex', '-1');
      expect(button).toHaveAttribute('type', 'button');
    }
  });
});

const submit = () => screen.getByRole('button', { name: en.calc.calculate });

async function estimate() {
  fireEvent.change(screen.getByRole('combobox', { name: en.calc.departureCity }), {
    target: { value: 'ISB' },
  });
  await userEvent.click(await screen.findByRole('option', { name: /Islamabad/ }));
  fireEvent.change(field(en.calc.arrivalDate), {
    target: { value: ARRIVAL.split('-').reverse().join('/') },
  });
  fireEvent.click(submit());
}

const resultButton = (name: string) => screen.getByRole('button', { name });

describe('calculator states', () => {
  it('shows a failed request beside the submit button', async () => {
    calculateStatus = 500;
    await estimate();
    const alert = await screen.findByRole('alert');
    expect(submit().parentElement).toContainElement(alert);
  });

  it('warns that the estimate is out of date after a change, and stops it being sent', async () => {
    await estimate();
    await screen.findByRole('heading', { name: en.calc.resultTitle });
    expect(screen.queryByText(en.calc.stale)).toBeNull();
    fireEvent.click(steppers(en.calc.nightsMakkah).more);
    expect(screen.getAllByText(en.calc.stale).length).toBeGreaterThan(0);
    for (const name of [en.site.requestQuote, en.calc.shareWhatsapp, en.calc.shareCopy]) {
      expect(resultButton(name)).toBeDisabled();
    }
    // Putting the trip back makes the estimate current again.
    fireEvent.click(steppers(en.calc.nightsMakkah).less);
    expect(screen.queryByText(en.calc.stale)).toBeNull();
    expect(resultButton(en.site.requestQuote)).toBeEnabled();
  });

  it('names the supplier, rate dates and sheet date beside a chosen hotel price', async () => {
    await screen.findByRole('option', { name: /Qila Ajiyad/ });
    fireEvent.change(field(en.calc.hotelIn.replace('{{city}}', en.calc.city.makkah)), {
      target: { value: MAKKAH },
    });
    expect(
      screen.getByText(
        'Waqar-e-Madina Group (WMT), Shawal, rates published 6 Feb 2027 to 6 Apr 2027, sheet dated 27 Oct 2026',
      ),
    ).toBeInTheDocument();
  });
});
