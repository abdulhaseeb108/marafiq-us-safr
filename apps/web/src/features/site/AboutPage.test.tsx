import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../app/App';
import i18n from '../../i18n';
import en from '../../locales/en.json';
import ur from '../../locales/ur.json';

const show = () =>
  render(
    <MemoryRouter initialEntries={['/about']}>
      <App />
    </MemoryRouter>,
  );

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => cleanup());

describe('about page', () => {
  it('is linked from the main navigation', () => {
    show();
    const nav = screen.getByRole('navigation', { name: en.site.mainNav });
    expect(within(nav).getByRole('link', { name: en.site.nav.about })).toHaveAttribute(
      'href',
      '/about',
    );
  });

  it('opens with the headline and its two actions', () => {
    show();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(en.about.title);
    const main = within(screen.getByRole('main'));
    expect(main.getAllByRole('link', { name: en.about.contact })[0]).toHaveAttribute(
      'href',
      '/contact',
    );
    expect(main.getAllByRole('link', { name: en.about.calculator })[0]).toHaveAttribute(
      'href',
      '/umrah',
    );
  });

  it('marks the unconfirmed story as something the client must replace', () => {
    show();
    expect(screen.getByText('[DEMO STORY: CLIENT TO REPLACE]')).toBeInTheDocument();
  });

  it('reads in Urdu, right to left', async () => {
    await i18n.changeLanguage('ur');
    show();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(ur.about.title);
    expect(document.documentElement.dir).toBe('rtl');
  });
});
