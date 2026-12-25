import { expect, test } from 'vitest';
import file from '../config/profiles.json';
import { applyProfile, CONFIG, type Profile } from '../src/core/profileFiles';

const profiles = Object.entries(file as unknown as Record<string, Profile>);

// Una clave que sobra falla solo en el aparato que usa ese perfil, al abrir: nadie lo ve al desarrollar.
test.each(profiles)('el perfil %s solo cambia claves que existen', (_name, profile) => {
  expect(() => applyProfile(structuredClone(CONFIG), profile)).not.toThrow();
});

test('todos los perfiles juntos, en su orden', () => {
  const config = structuredClone(CONFIG);
  for (const [, profile] of profiles) applyProfile(config, profile);
});

test('una clave que no existe se nombra', () => {
  const apply = (profile: Omit<Profile, 'when'>) => () => applyProfile(structuredClone(CONFIG), { when: 'light', ...profile });
  expect(apply({ overrides: { player: { hats: 1 } } })).toThrow('"player.hats", que no existe en config/game.json');
  expect(apply({ overrides: {}, files: { people: { hats: 1 } } })).toThrow('"hats", que no existe en config/people.json');
  expect(apply({ overrides: {}, files: { hats: {} } })).toThrow('no hay config/hats.json');
});
