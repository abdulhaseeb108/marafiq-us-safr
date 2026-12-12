import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import i18n from '../i18n';
import en from '../locales/en.json';
import ur from '../locales/ur.json';

function leafKeys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([key, child]) =>
    leafKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

const renderHome = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );

describe('home page', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders in English, left to right', () => {
    renderHome();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(en.home.title);
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('en');
  });

  it('runs hero, invitation, how it works, then the trip bar', () => {
    renderHome();
    const parts = [
      screen.getByRole('heading', { level: 1 }),
      screen.getByRole('heading', { name: en.home.ctaTitle }),
      screen.getByRole('heading', { name: en.home.howTitle }),
      screen.getByRole('form', { name: en.home.trip.label }),
      screen.getByRole('heading', { name: en.home.servicesTitle }),
    ];
    parts.slice(1).forEach((part, index) => {
      expect(parts[index]?.compareDocumentPosition(part)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  it('switches to Urdu with dir="rtl" and back again', async () => {
    const user = userEvent.setup();
    renderHome();

    const trigger = (label: string) =>
      screen.getByRole('button', { name: new RegExp(`^${label}:`) });
    await user.click(trigger(en.language.label));
    await user.click(screen.getByRole('menuitemradio', { name: /اردو/ }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(ur.home.title);
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ur');
    expect(trigger(ur.language.label)).toHaveTextContent('اردو');

    await user.click(trigger(ur.language.label));
    await user.click(screen.getByRole('menuitemradio', { name: /English/ }));
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('has the same translation keys in both languages', () => {
    const urKeys = leafKeys(ur).filter((key) => key !== '_review');
    expect(urKeys.sort()).toEqual(leafKeys(en).sort());
  });
});
