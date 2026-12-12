import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import en from '../../locales/en.json';
import ur from '../../locales/ur.json';
import { choose } from '../../test/select';
import { TripBar } from './TripBar';

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{`${pathname}${search}`}</p>;
}

const show = () =>
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<TripBar />} />
        <Route path="/umrah" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => cleanup());

describe('home page trip bar', () => {
  it('opens the calculator with the chosen trip', async () => {
    const user = userEvent.setup();
    show();
    await choose(user, screen.getByLabelText(en.calc.departureCity), 'Multan (MUX)');
    await user.type(screen.getByLabelText(en.home.trip.departureDate), '2027-02-10');
    await user.type(screen.getByLabelText(en.home.trip.returnDate), '2027-02-19');
    await user.clear(screen.getByLabelText(en.calc.adults));
    await user.type(screen.getByLabelText(en.calc.adults), '3');
    await user.click(screen.getByRole('button', { name: en.home.trip.submit }));

    expect(screen.getByTestId('where')).toHaveTextContent(
      '/umrah?city=Multan&arrival=2027-02-10&return=2027-02-19&adults=3',
    );
  });

  it('asks only for city, dates and adults', () => {
    show();
    expect(screen.queryByLabelText(en.calc.order)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.calc.nightsMakkah)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.calc.nightsMadinah)).not.toBeInTheDocument();
  });

  it('leaves adults empty, asking how many', () => {
    show();
    const adults = screen.getByLabelText(en.calc.adults);
    expect(adults).toHaveValue(null);
    expect(adults).toHaveAttribute('placeholder', en.home.trip.howMany);
  });

  it('stays in the page until it is reached, then moves with the scrolling', () => {
    // Where the bar's place in the page ends, measured from the top of a 768px window.
    let bottom = 2000;
    const measure = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(() => ({ bottom, height: 80 }) as DOMRect);
    show();
    const bar = screen.getByRole('form', { name: en.home.trip.label });
    expect(bar.parentElement).not.toHaveClass('lg:fixed');

    bottom = 300;
    fireEvent.scroll(window);
    expect(bar.parentElement).toHaveClass('lg:fixed');

    bottom = 2000;
    fireEvent.scroll(window);
    expect(bar.parentElement).not.toHaveClass('lg:fixed');
    measure.mockRestore();
  });

  it('says it gives an estimate, in both languages', async () => {
    show();
    expect(screen.getByText(en.home.trip.note)).toBeInTheDocument();
    await i18n.changeLanguage('ur');
    expect(await screen.findByText(ur.home.trip.note)).toBeInTheDocument();
  });
});
