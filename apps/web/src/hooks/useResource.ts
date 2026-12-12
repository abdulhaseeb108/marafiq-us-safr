import type { Paged } from '@marafiq/shared';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { errorText, fieldErrors } from '../components/admin-ui';

/**
 * Loads a list from the API and runs changes against it. Every change reloads
 * from the server rather than patching local state, so what is on screen is
 * what the API actually stored. `context` picks wording for this screen's fields.
 */
export function useResource<T>(path: string, context?: string) {
  const { t } = useTranslation();
  const [items, setItems] = useState<T[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  /** What the last change achieved; set only after the server accepted it. */
  const [notice, setNotice] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const page = await api<Paged<T>>(path);
      setItems(page.items);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorText(err, t, 'load'));
    }
  }, [path, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Shows a problem the page found itself, or clears the message. */
  const setError = useCallback((message: string | null) => {
    setActionError(message);
    if (message !== null) setNotice(null);
  }, []);

  /**
   * Runs one request, then reloads. Returns true when it succeeded, so a form
   * can clear itself only if the change actually went through. `successKey` is
   * the wording to show then.
   */
  const run = useCallback(
    async (request: () => Promise<unknown>, successKey?: string): Promise<boolean> => {
      setBusy(true);
      setActionError(null);
      setNotice(null);
      setFormErrors({});
      try {
        await request();
        await reload();
        if (successKey) setNotice(t(successKey));
        return true;
      } catch (err) {
        setActionError(errorText(err, t, 'save'));
        setFormErrors(fieldErrors(err, t, context));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [reload, t, context],
  );

  return {
    items,
    error: actionError ?? loadError,
    /** True when there is nothing to show because loading failed. */
    loadFailed: items === null && loadError !== null,
    notice,
    formErrors,
    busy,
    reload,
    run,
    setError,
  };
}
