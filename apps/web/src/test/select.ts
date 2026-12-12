import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** Picks from a Base UI select the way a person does: open it, then choose. */
export async function choose(user: UserEvent, trigger: HTMLElement, option: string) {
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: option }));
}
