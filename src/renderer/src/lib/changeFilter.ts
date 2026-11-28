import {
  changeConcerns,
  type CharacterChangeDomain,
  type CharactersChangedEvent,
} from '@shared/ipc';

/**
 * Which background changes a page reloads for: `true` for any, a list of the
 * kinds of data it shows (see CharacterChangeDomain), or a predicate when it
 * also cares *whose* data changed.
 */
export type CharacterChangeFilter =
  | boolean
  | readonly CharacterChangeDomain[]
  | ((event: CharactersChangedEvent) => boolean);

/** Whether `filter` wants a reload for `event`. Pure. */
export function wantsReload(filter: CharacterChangeFilter, event: CharactersChangedEvent): boolean {
  if (typeof filter === 'boolean') return filter;
  if (typeof filter === 'function') return filter(event);
  return changeConcerns(event, filter);
}
