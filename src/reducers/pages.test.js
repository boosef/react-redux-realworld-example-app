import { describe, it, expect } from 'vitest';
import home from './home';
import profile from './profile';
import settings from './settings';
import {
  ASYNC_START,
  FOLLOW_USER,
  HOME_PAGE_LOADED,
  HOME_PAGE_UNLOADED,
  PROFILE_PAGE_LOADED,
  PROFILE_PAGE_UNLOADED,
  SETTINGS_PAGE_UNLOADED,
  SETTINGS_SAVED,
  UNFOLLOW_USER
} from '../constants/actionTypes';

describe('home reducer', () => {
  it('starts empty', () => {
    expect(home(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('stores the popular tags on HOME_PAGE_LOADED', () => {
    expect(home({}, { type: HOME_PAGE_LOADED, payload: [{ tags: ['a', 'b'] }, { articles: [] }] }))
      .toEqual({ tags: ['a', 'b'] });
  });

  // Baseline §7 defect 6.
  it('throws when HOME_PAGE_LOADED carries an error (baseline §7 defect 6)', () => {
    expect(() => home({}, { type: HOME_PAGE_LOADED, error: true, payload: { errors: {} } })).toThrow(TypeError);
  });

  it('resets on HOME_PAGE_UNLOADED', () => {
    expect(home({ tags: [] }, { type: HOME_PAGE_UNLOADED })).toEqual({});
  });
});

describe('profile reducer', () => {
  const jake = { username: 'jake', following: false };

  it('starts empty', () => {
    expect(profile(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('becomes the loaded profile on PROFILE_PAGE_LOADED', () => {
    expect(profile({ username: 'old' }, { type: PROFILE_PAGE_LOADED, payload: [{ profile: jake }, { articles: [] }] }))
      .toEqual(jake);
  });

  // Baseline §7 defect 6.
  it('throws when PROFILE_PAGE_LOADED carries an error (baseline §7 defect 6)', () => {
    expect(() => profile({}, { type: PROFILE_PAGE_LOADED, error: true, payload: { errors: {} } })).toThrow(TypeError);
  });

  it.each([FOLLOW_USER, UNFOLLOW_USER])('becomes the returned profile on %s', type => {
    expect(profile(jake, { type, payload: { profile: { ...jake, following: true } } }))
      .toEqual({ ...jake, following: true });
  });

  it('resets on PROFILE_PAGE_UNLOADED', () => {
    expect(profile(jake, { type: PROFILE_PAGE_UNLOADED })).toEqual({});
  });
});

describe('settings reducer', () => {
  it('starts empty', () => {
    expect(settings(undefined, { type: '@@INIT' })).toEqual({});
  });

  it('clears progress and errors when saving succeeds', () => {
    expect(settings({ inProgress: true, errors: {} }, { type: SETTINGS_SAVED, payload: { user: {} } }))
      .toEqual({ inProgress: false, errors: null });
  });

  it('keeps the server errors when saving fails', () => {
    const errors = { email: ['is invalid'] };
    expect(settings({ inProgress: true }, { type: SETTINGS_SAVED, error: true, payload: { errors } }))
      .toEqual({ inProgress: false, errors });
  });

  // Unlike the auth and editor reducers, this one does not check the
  // request type: any request starting marks settings in progress.
  it('marks itself in progress when any request starts', () => {
    expect(settings({}, { type: ASYNC_START, subtype: 'HOME_PAGE_LOADED' })).toEqual({ inProgress: true });
  });

  it('resets on SETTINGS_PAGE_UNLOADED', () => {
    expect(settings({ errors: {} }, { type: SETTINGS_PAGE_UNLOADED })).toEqual({});
  });
});
