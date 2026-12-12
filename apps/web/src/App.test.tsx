import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import i18n from './i18n';
import en from './locales/en.json';
import ur from './locales/ur.json';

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

  it('keeps home page element ids unique', () => {
    renderHome();
    const ids = [...document.querySelectorAll('[id]')].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('switches to Urdu with dir="rtl" and back again', async () => {
    const user = userEvent.setup();
    renderHome();

    await user.click(screen.getByRole('button', { name: 'Language: English (EN)' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'اردو (UR)' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(ur.home.title);
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ur');
    const trigger = screen.getByRole('button', { name: `${ur.language.label}: اردو (UR)` });
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(screen.getByRole('menuitemradio', { name: 'اردو (UR)' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(screen.getByRole('menuitemradio', { name: 'English (EN)' }));
    expect(document.documentElement.dir).toBe('ltr');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('has the same translation keys in both languages', () => {
    const urKeys = leafKeys(ur).filter((key) => key !== '_review');
    expect(urKeys.sort()).toEqual(leafKeys(en).sort());
  });
});
